# =============================================================================
# r/scrna/run_scrna_cytotrace.R - Step 7: single-dataset CytoTRACE analysis
# =============================================================================

.deg_root <- Sys.getenv("DEG_R_ROOT", unset = "")
if (!nzchar(.deg_root)) {
  .deg_args <- commandArgs(trailingOnly = FALSE)
  .deg_file <- sub("^--file=", "", grep("^--file=", .deg_args, value = TRUE))
  .deg_root <- dirname(dirname(normalizePath(.deg_file, mustWork = FALSE)))
}
source(file.path(.deg_root, "common", "loader.R"))

.scrna_param <- function(ctx, name, default) {
  value <- deg_param(ctx, name, default)
  if (is.null(value) || length(value) == 0) default else value
}

.scrna_save <- function(plot, file, width, height, label) {
  deg_save_ggplot(plot, file, width, height, label)
}

.scrna_group_summary <- function(score, group) {
  keep <- !is.na(group) & nzchar(as.character(group)) & is.finite(score)
  if (!any(keep)) return(list())
  df <- data.frame(group = as.character(group[keep]), score = score[keep])
  groups <- unique(df$group)
  unname(lapply(groups, function(g) {
    x <- df$score[df$group == g]
    list(group = g, cells = as.integer(length(x)), median = median(x), mean = mean(x))
  }))
}

deg_main("scrna/run_scrna_cytotrace.R", function(ctx) {
  deg_ensure_pkgs(c("Seurat", "Matrix", "CytoTRACE", "ggplot2", "data.table", "jsonlite"))
  startedAt <- Sys.time()

  objectFile <- as.character(.scrna_param(ctx, "objectFile", "obj_step6.rds"))
  objectPath <- if (grepl("^(/|[A-Za-z]:)", objectFile)) objectFile else file.path(ctx$runDir, objectFile)
  if (!file.exists(objectPath)) {
    deg_stop("E_DATA_MISSING", paste0("object not found: ", basename(objectPath)), status = 12L)
  }

  emit_progress("read", 5, "loading Seurat object")
  obj <- readRDS(objectPath)
  if (!inherits(obj, "Seurat")) {
    deg_stop("E_DATA_INVALID", "input is not a Seurat object", status = 13L)
  }
  if (!"RNA" %in% names(obj@assays)) {
    deg_stop("E_DATA_INVALID", "the object has no RNA assay", status = 13L)
  }
  if ("clusters" %in% colnames(obj@meta.data)) {
    groupColumn <- "clusters"
  } else if ("seurat_clusters" %in% colnames(obj@meta.data)) {
    groupColumn <- "seurat_clusters"
  } else {
    deg_stop("E_DATA_INVALID", "the object has no clusters column", status = 13L)
  }

  emit_progress("prepare", 12, "reading RNA raw counts")
  assay <- obj[["RNA"]]
  countLayers <- grep("^counts($|\\.)", SeuratObject::Layers(assay), value = TRUE)
  if (length(countLayers) == 0L) {
    deg_stop("E_DATA_INVALID", "RNA assay has no raw counts layer; CytoTRACE requires gene counts", status = 13L)
  }
  if (length(countLayers) > 1L) {
    obj <- SeuratObject::JoinLayers(obj, assay = "RNA", layers = countLayers, new = "counts")
    assay <- obj[["RNA"]]
  }
  counts <- SeuratObject::LayerData(assay, layer = "counts")
  if (nrow(counts) < 2L || ncol(counts) < 3L) {
    deg_stop("E_DATA_EMPTY", "CytoTRACE needs at least 2 genes and 3 cells", status = 14L)
  }
  totalCells <- ncol(counts)
  clusterSamplePercent <- suppressWarnings(as.numeric(.scrna_param(ctx, "clusterSamplePercent", 10)))
  if (length(clusterSamplePercent) != 1L || !is.finite(clusterSamplePercent) ||
      clusterSamplePercent < 1 || clusterSamplePercent > 100) {
    deg_stop("E_VALIDATION", "clusterSamplePercent must be between 1 and 100", status = 11L)
  }
  clusters <- as.character(obj@meta.data[[groupColumn]])
  names(clusters) <- rownames(obj@meta.data)
  clusters <- clusters[colnames(counts)]
  if (anyNA(clusters)) {
    deg_stop("E_DATA_INVALID", "some cells have no cluster assignment", status = 13L)
  }
  set.seed(1)
  sampledCells <- unlist(lapply(split(names(clusters), clusters), function(cells) {
    keep <- min(length(cells), max(min(3L, length(cells)), ceiling(length(cells) * clusterSamplePercent / 100)))
    if (keep >= length(cells)) cells else sample(cells, keep)
  }), use.names = FALSE)
  counts <- counts[, sampledCells, drop = FALSE]
  sub <- subset(obj, cells = sampledCells)
  dataLayers <- grep("^data", SeuratObject::Layers(sub[["RNA"]]), value = TRUE)
  if (length(dataLayers) > 1L) sub <- SeuratObject::JoinLayers(sub, assay = "RNA")
  subCounts <- counts
  detectedIn <- Matrix::rowSums(subCounts > 0)
  minDetected <- min(10L, ncol(subCounts))
  subCounts <- subCounts[detectedIn >= minDetected, , drop = FALSE]
  if (nrow(subCounts) < 2L) {
    deg_stop("E_DATA_EMPTY", "Fewer than 2 genes are detected in enough sampled cells; increase the sampling percentage.", status = 14L)
  }
  nFeatures <- min(3000L, nrow(subCounts) - 1L)
  sub <- Seurat::FindVariableFeatures(sub, assay = "RNA", selection.method = "vst",
                                     nfeatures = nFeatures, verbose = FALSE)
  hvg <- intersect(Seurat::VariableFeatures(sub, assay = "RNA"), rownames(subCounts))
  if (length(hvg) < 2L) {
    deg_stop("E_DATA_EMPTY", "Fewer than 2 variable genes remain after filtering; check the RNA data layer.", status = 14L)
  }
  subCounts <- subCounts[hvg, , drop = FALSE]
  denseBytes <- as.double(nrow(subCounts)) * as.double(ncol(subCounts)) * 8
  if (!is.finite(denseBytes) || denseBytes > 2 * 1024^3) {
    denseGiB <- if (is.finite(denseBytes)) round(denseBytes / 1024^3, 1) else Inf
    deg_stop("E_DATA_INVALID", paste0("The filtered CytoTRACE input still needs about ", denseGiB, " GiB for the dense matrix, above the 2 GiB safety limit. Lower the per-cluster sampling percentage."), status = 13L)
  }
  emit_log("info", sprintf("filtered to %d genes (detected in >=%d sampled cells; %d HVG), dense estimate %.2f GiB", nrow(subCounts), minDetected, length(hvg), denseBytes / 1024^3))
  counts <- as.matrix(subCounts)
  nCells <- ncol(counts)
  actualSamplePercent <- round(nCells / totalCells * 100, 2)
  emit_log("info", sprintf("stratified cluster sampling: %d/%d cells (%.2f%%), requested %.2f%%", nCells, totalCells, actualSamplePercent, clusterSamplePercent))

  enableFast <- isTRUE(.scrna_param(ctx, "enableFast", TRUE))
  subsampleSize <- suppressWarnings(as.integer(.scrna_param(ctx, "subsampleSize", 1000L)))
  if (is.na(subsampleSize) || subsampleSize < 1000L || subsampleSize > 5000L) {
    deg_stop("E_VALIDATION", "subsampleSize must be between 1000 and 5000", status = 11L)
  }
  nCells <- ncol(counts)
  if (nCells <= 3000L || subsampleSize >= nCells) enableFast <- FALSE
  ncores <- if (.Platform$OS.type == "windows") 1L else {
    max(1L, min(4L, parallel::detectCores(logical = FALSE) - 1L))
  }
  emit_log("info", sprintf("CytoTRACE v%s: %d genes x %d cells; assay=RNA/counts; fast=%s; ncores=%d",
                            as.character(utils::packageVersion("CytoTRACE")), nrow(counts), nCells,
                            enableFast, ncores))

  # CytoTRACE 0.3.1 uses mclapply internally; Windows requires mc.cores = 1.
  emit_progress("analysis", 20, "running CytoTRACE")
  set.seed(1)
  tAnalysis <- Sys.time()
  result <- tryCatch(
    CytoTRACE::CytoTRACE(counts, enableFast = enableFast, ncores = ncores,
                         subsamplesize = subsampleSize),
    error = function(e) {
      deg_stop("E_R_GENERIC", paste0("CytoTRACE failed: ", conditionMessage(e)), status = 1L)
    }
  )
  if (is.null(result$CytoTRACE) || length(result$CytoTRACE) != nCells ||
      !any(is.finite(result$CytoTRACE))) {
    deg_stop("E_RESULT_INVALID", "CytoTRACE returned no finite cell scores", status = 13L)
  }
  scoreSeconds <- as.numeric(difftime(Sys.time(), tAnalysis, units = "secs"))

  emit_progress("write", 78, "writing per-cell scores and summaries")
  cells <- colnames(counts)
  meta <- sub@meta.data[cells, , drop = FALSE]
  if (sum(is.finite(result$CytoTRACE)) < 2L) {
    deg_stop("E_RESULT_INVALID", "CytoTRACE produced fewer than 2 finite cell scores", status = 13L)
  }
  score <- as.numeric(result$CytoTRACE[cells])
  scoreRank <- as.numeric(result$CytoTRACErank[cells])
  gcs <- as.numeric(result$GCS[cells])
  geneCounts <- as.numeric(result$Counts[cells])
  output <- data.frame(
    cell = cells,
    sample = if ("orig.ident" %in% names(meta)) as.character(meta$orig.ident) else "",
    cluster = as.character(meta[[groupColumn]]),
    celltype = if ("celltype" %in% names(meta)) as.character(meta$celltype) else "",
    CytoTRACE = score,
    CytoTRACErank = scoreRank,
    GCS = gcs,
    detectedGenes = geneCounts,
    stringsAsFactors = FALSE
  )
  data.table::fwrite(output, file.path(ctx$runDir, "cytotrace_scores.csv"))
  emit_artifact("table", "cytotrace_scores.csv", rows = nrow(output), schema = "ScrnaCytoTraceCell[]")

  plotData <- output
  plotData$group <- factor(plotData$cluster, levels = unique(plotData$cluster))
  p1 <- ggplot2::ggplot(plotData, ggplot2::aes(x = group, y = CytoTRACE, fill = group)) +
    ggplot2::geom_violin(scale = "width", trim = TRUE, colour = NA) +
    ggplot2::geom_boxplot(width = 0.12, outlier.shape = NA, alpha = 0.65, colour = "grey25") +
    ggplot2::labs(x = "Cluster", y = "CytoTRACE score", title = "CytoTRACE differentiation potential by cluster") +
    ggplot2::theme_bw(base_size = 10) +
    ggplot2::theme(legend.position = "none", panel.grid.minor = ggplot2::element_blank(),
                   axis.text.x = ggplot2::element_text(angle = 45, hjust = 1))
  plots <- list()
  geneScores <- result$cytoGenes
  geneScores <- geneScores[is.finite(geneScores)]
  geneScores <- sort(geneScores, decreasing = TRUE)
  if (length(geneScores) >= 2L) {
    nShow <- min(15L, floor(length(geneScores) / 2L))
    geneDf <- data.frame(gene = c(names(tail(geneScores, nShow)), names(head(geneScores, nShow))),
                        correlation = c(tail(geneScores, nShow), head(geneScores, nShow)))
    geneDf$gene <- factor(geneDf$gene, levels = geneDf$gene[order(geneDf$correlation)])
    data.table::fwrite(geneDf, file.path(ctx$runDir, "cytotrace_gene_correlations.csv"))
    pGenes <- ggplot2::ggplot(geneDf, ggplot2::aes(x = gene, y = correlation, fill = correlation > 0)) +
      ggplot2::geom_col(show.legend = FALSE) + ggplot2::coord_flip() +
      ggplot2::scale_fill_manual(values = c("#3977A8", "#D06A4D")) +
      ggplot2::labs(x = NULL, y = "Correlation with CytoTRACE", title = "Genes associated with CytoTRACE") +
      ggplot2::theme_bw(base_size = 10) + ggplot2::theme(panel.grid.minor = ggplot2::element_blank())
    if (.scrna_save(pGenes, file.path(ctx$runDir, "p03_cytotrace_genes.png"), 8, 7, "cytotrace_genes")) {
      plots[[length(plots) + 1L]] <- list(id = "cytotrace_genes", file = "p03_cytotrace_genes.png",
                                          caption = "与 CytoTRACE 分数正/负相关性最高的基因")
    }
  }
  if (.scrna_save(p1, file.path(ctx$runDir, "p01_cytotrace_cluster.png"),
                  max(8, min(18, 5 + 0.35 * length(unique(plotData$group)))), 5.5, "cytotrace_cluster")) {
    plots[[length(plots) + 1L]] <- list(id = "cytotrace_cluster", file = "p01_cytotrace_cluster.png",
                                        caption = "各 cluster 的 CytoTRACE 分数分布（小提琴 + 中位数）")
  }

  reductions <- names(sub@reductions)
  reduction <- if ("umap.harmony" %in% reductions) "umap.harmony" else if ("umap" %in% reductions) "umap" else ""
  if (nzchar(reduction)) {
    emb <- as.data.frame(Seurat::Embeddings(sub, reduction = reduction)[cells, 1:2, drop = FALSE])
    names(emb) <- c("x", "y")
    emb$score <- score
    p2 <- ggplot2::ggplot(emb, ggplot2::aes(x = x, y = y, colour = score)) +
      ggplot2::geom_point(size = 0.25, alpha = 0.85) +
      ggplot2::scale_colour_viridis_c(option = "C", name = "CytoTRACE") +
      ggplot2::coord_equal() +
      ggplot2::labs(x = "UMAP_1", y = "UMAP_2", title = "CytoTRACE score on UMAP") +
      ggplot2::theme_bw(base_size = 10) +
      ggplot2::theme(panel.grid = ggplot2::element_blank())
    if (.scrna_save(p2, file.path(ctx$runDir, "p02_cytotrace_umap.png"), 8, 6, "cytotrace_umap")) {
      plots[[length(plots) + 1L]] <- list(id = "cytotrace_umap", file = "p02_cytotrace_umap.png",
                                          caption = "UMAP 按 CytoTRACE 分数连续着色")
    }
  } else {
    emit_log("warn", "object has no UMAP reduction; score table and cluster plot are still available")
  }

  for (pl in plots) emit_artifact("plot", pl$file)
  if (file.exists(file.path(ctx$runDir, "cytotrace_gene_correlations.csv"))) {
    emit_artifact("table", "cytotrace_gene_correlations.csv", rows = length(geneScores), schema = "ScrnaCytoTRACEGene[]")
  }
  summaryScore <- result$CytoTRACE
  summaryScore <- summaryScore[is.finite(summaryScore)]
  byCluster <- .scrna_group_summary(score, output$cluster)
  names(byCluster) <- NULL
  byCluster <- lapply(byCluster, function(x) list(cluster = x$group, cells = x$cells,
                                                   median = x$median, mean = x$mean))
  byCelltype <- .scrna_group_summary(score, output$celltype)
  byCelltype <- lapply(byCelltype, function(x) list(celltype = x$group, cells = x$cells,
                                                     median = x$median, mean = x$mean))
  durationMs <- as.integer(as.numeric(difftime(Sys.time(), startedAt, units = "secs")) * 1000)
  emit_progress("write", 100, "done")
  emit_result(list(
    nCells = as.integer(nCells), nGenes = as.integer(nrow(counts)),
    nClusters = as.integer(length(unique(output$cluster))),
    nSamples = as.integer(length(unique(output$sample[nzchar(output$sample)]))),
    enableFast = enableFast, subsampleSize = as.integer(subsampleSize),
    totalCells = as.integer(totalCells), clusterSamplePercent = actualSamplePercent,
    scoreSeconds = round(scoreSeconds, 1),
    scoreSummary = list(min = min(summaryScore), median = median(summaryScore),
                       mean = mean(summaryScore), max = max(summaryScore)),
    perCluster = unname(byCluster), perCelltype = unname(byCelltype),
    plots = unname(plots), scoreFile = "cytotrace_scores.csv", durationMs = durationMs
  ))
})
