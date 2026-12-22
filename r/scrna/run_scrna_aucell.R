# Single-cell downstream analysis: AUCell gene-set activity scoring.
.deg_root <- Sys.getenv("DEG_R_ROOT", unset = "")
if (!nzchar(.deg_root)) {
  .deg_args <- commandArgs(trailingOnly = FALSE)
  .deg_file <- sub("^--file=", "", grep("^--file=", .deg_args, value = TRUE))
  .deg_root <- dirname(dirname(normalizePath(.deg_file, mustWork = FALSE)))
}
source(file.path(.deg_root, "common", "loader.R"))

deg_main("scrna/run_scrna_aucell.R", function(ctx) {
  deg_ensure_pkgs(c("SeuratObject", "AUCell", "GSEABase", "ggplot2", "ggrepel", "data.table"))
  startedAt <- Sys.time()
  param <- function(name, default = "") {
    value <- deg_param(ctx, name, default)
    if (is.null(value) || length(value) == 0) default else value
  }
  objectPath <- normalizePath(as.character(param("objectPath")), mustWork = FALSE)
  gmtPath <- normalizePath(as.character(param("gmtPath")), mustWork = FALSE)
  if (!file.exists(objectPath)) deg_stop("E_DATA_MISSING", "Seurat 对象文件不存在。", status = 12L)
  if (!file.exists(gmtPath)) deg_stop("E_DATA_MISSING", "GMT 基因集文件不存在。", status = 12L)

  emit_progress("read", 5, "loading Seurat object and GMT gene sets")
  obj <- readRDS(objectPath)
  if (!inherits(obj, "Seurat")) deg_stop("E_DATA_INVALID", "输入文件不是 Seurat 对象。", status = 13L)
  geneSets <- tryCatch(GSEABase::getGmt(gmtPath), error = function(e) {
    deg_stop("E_DATA_INVALID", paste0("GMT 解析失败：", conditionMessage(e)), status = 13L)
  })
  geneSetNames <- names(geneSets)
  if (!length(geneSetNames)) deg_stop("E_DATA_EMPTY", "GMT 中没有基因集。", status = 13L)
  if (isTRUE(as.logical(param("inspectOnly", "false")))) {
    assayInfo <- lapply(names(obj@assays), function(name) list(name = name, layers = SeuratObject::Layers(obj[[name]])))
    emit_result(list(geneSetNames = geneSetNames, assays = assayInfo,
                     reductions = names(obj@reductions), metadataColumns = colnames(obj[[]]),
                     nCells = ncol(obj), durationMs = as.integer(as.numeric(difftime(Sys.time(), startedAt, units = "secs")) * 1000)))
    return(invisible(NULL))
  }
  geneSet <- as.character(param("geneSet", geneSetNames[[1]]))
  if (!geneSet %in% geneSetNames) {
    deg_stop("E_VALIDATION", paste0("GMT 中不存在基因集：", geneSet), status = 13L)
  }

  assay <- as.character(param("assay", "RNA"))
  if (!assay %in% names(obj@assays)) deg_stop("E_VALIDATION", paste0("对象中不存在 assay：", assay), status = 13L)
  layer <- as.character(param("layer", "data"))
  assayObj <- obj[[assay]]
  layers <- SeuratObject::Layers(assayObj)
  if (!layer %in% layers && layer %in% c("data", "counts") && any(startsWith(layers, paste0(layer, ".")))) {
    obj[[assay]] <- SeuratObject::JoinLayers(assayObj)
  }
  expr <- tryCatch(SeuratObject::LayerData(obj, assay = assay, layer = layer), error = function(e) {
    deg_stop("E_VALIDATION", paste0("无法读取 assay/layer（", assay, "/", layer, "）：", conditionMessage(e)), status = 13L)
  })
  if (nrow(expr) < 2L || ncol(expr) < 2L) deg_stop("E_DATA_INVALID", "表达矩阵至少需要 2 个基因和 2 个细胞。", status = 13L)
  if (anyDuplicated(rownames(expr)) || anyDuplicated(colnames(expr))) {
    deg_stop("E_DATA_INVALID", "表达矩阵的基因名和细胞名必须唯一。", status = 13L)
  }

  requestedSet <- geneSets[[geneSet]]
  setGenes <- unique(GSEABase::geneIds(requestedSet))
  matchedGenes <- intersect(setGenes, rownames(expr))
  if (length(matchedGenes) == 0L) deg_stop("E_DATA_INVALID", "所选基因集与表达矩阵没有匹配基因。请检查基因命名格式。", status = 13L)
  rankings <- tryCatch(AUCell::AUCell_buildRankings(expr, splitByBlocks = TRUE, plotStats = FALSE, verbose = FALSE), error = function(e) {
    deg_stop("E_R_GENERIC", paste0("AUCell 排名计算失败：", conditionMessage(e)), status = 13L)
  })
  emit_progress("fit", 35, "calculating AUCell scores")
  aucMaxRank <- max(1L, min(nrow(expr), as.integer(round(nrow(expr) * 0.05))))
  auc <- tryCatch(AUCell::AUCell_calcAUC(geneSets[geneSet], rankings, aucMaxRank = aucMaxRank, verbose = FALSE), error = function(e) {
    deg_stop("E_R_GENERIC", paste0("AUCell AUC 计算失败：", conditionMessage(e)), status = 13L)
  })
  aucMatrix <- AUCell::getAUC(auc)
  scores <- as.numeric(aucMatrix[geneSet, colnames(expr)])
  names(scores) <- colnames(expr)
  if (length(scores) != ncol(expr) || any(!is.finite(scores))) {
    deg_stop("E_RESULT_INVALID", "AUCell 未能为每个细胞生成有效分数。", status = 13L)
  }
  cells <- colnames(expr)
  metadata <- obj[[]]
  labelColumn <- as.character(param("labelColumn", ""))
  if (nzchar(labelColumn) && !labelColumn %in% colnames(metadata)) {
    deg_stop("E_VALIDATION", paste0("对象中不存在 metadata 标签列：", labelColumn), status = 13L)
  }
  label <- if (nzchar(labelColumn)) as.character(metadata[cells, labelColumn]) else rep("", length(cells))
  reduction <- as.character(param("reduction", "umap"))
  if (!reduction %in% names(obj@reductions)) {
    deg_stop("E_VALIDATION", paste0("对象中不存在降维结果：", reduction), status = 13L)
  }
  emb <- SeuratObject::Embeddings(obj, reduction)
  if (ncol(emb) < 2L) deg_stop("E_DATA_INVALID", "所选降维结果少于 2 个维度。", status = 13L)
  commonCells <- intersect(cells, rownames(emb))
  if (length(commonCells) < 2L) deg_stop("E_DATA_INVALID", "所选降维结果与表达矩阵没有足够的共同细胞。", status = 13L)
  df <- data.frame(cell = commonCells, dim1 = emb[commonCells, 1], dim2 = emb[commonCells, 2],
                   auc = scores[commonCells], label = label[match(commonCells, cells)], stringsAsFactors = FALSE)
  data.table::fwrite(data.frame(cell = cells, auc = scores, geneSet = geneSet,
                                matchedGenes = paste(matchedGenes, collapse = ";"), stringsAsFactors = FALSE),
                     file.path(ctx$runDir, "aucell_scores.csv"))

  emit_progress("plot", 70, "drawing AUCell score map")
  groupSummary <- data.frame()
  if (nzchar(labelColumn)) {
    groupDf <- data.frame(group = label, auc = scores, stringsAsFactors = FALSE)
    groupDf <- groupDf[!is.na(groupDf$group) & nzchar(groupDf$group), , drop = FALSE]
    if (nrow(groupDf) > 0L) {
      groupLevels <- unique(groupDf$group)
      groupSummary <- do.call(rbind, lapply(groupLevels, function(groupName) {
        values <- groupDf$auc[groupDf$group == groupName]
        data.frame(group = groupName, cells = length(values), mean = mean(values),
                   se = if (length(values) > 1L) stats::sd(values) / sqrt(length(values)) else 0,
                   stringsAsFactors = FALSE)
      }))
      groupSummary <- groupSummary[order(groupSummary$mean, decreasing = TRUE), , drop = FALSE]
      data.table::fwrite(groupSummary, file.path(ctx$runDir, "aucell_group_summary.csv"))
    }
  }
  palette <- c("#E0E0E0", "#FDC826", "#A62197", "#173B8C")
  p <- ggplot2::ggplot(df, ggplot2::aes(x = dim1, y = dim2, colour = auc)) +
    ggplot2::geom_point(size = as.numeric(param("pointSize", "0.35")), alpha = 0.9) +
    ggplot2::scale_colour_gradientn(colours = palette, name = "AUCell AUC") +
    ggplot2::labs(title = paste0(geneSet, " AUCell score"), x = paste0(reduction, "_1"), y = paste0(reduction, "_2")) +
    ggplot2::theme_bw(base_size = 11)
  if (nzchar(labelColumn)) {
    centers <- stats::aggregate(df[, c("dim1", "dim2")], list(label = df$label), stats::median)
    p <- p + ggrepel::geom_label_repel(data = centers, ggplot2::aes(x = dim1, y = dim2, label = label),
                                       inherit.aes = FALSE, size = 3, label.size = 0, segment.color = NA)
  }
  plotFile <- "p01_aucell_umap.png"
  deg_save_ggplot(p, file.path(ctx$runDir, plotFile), 7, 5, "aucell_umap")
  emit_artifact("plot", plotFile)
  plots <- list(list(id = "aucell_umap", file = plotFile, caption = paste0("AUCell 基因集活性图：", geneSet)))
  if (nrow(groupSummary) > 0L) {
    groupSummary$groupLabel <- paste0(groupSummary$group, "\n(n=", groupSummary$cells, ")")
    pBar <- ggplot2::ggplot(groupSummary, ggplot2::aes(x = reorder(groupLabel, mean), y = mean)) +
      ggplot2::geom_col(fill = "#168C8C", width = 0.72) +
      ggplot2::geom_errorbar(ggplot2::aes(ymin = pmax(0, mean - se), ymax = mean + se), width = 0.2) +
      ggplot2::coord_cartesian(ylim = c(0, NA)) +
      ggplot2::labs(title = paste0(geneSet, " AUCell by ", labelColumn), x = labelColumn, y = "Mean AUCell AUC (+/- SE)") +
      ggplot2::theme_bw(base_size = 11) +
      ggplot2::theme(axis.text.x = ggplot2::element_text(angle = 35, hjust = 1))
    barFile <- "p02_aucell_group_bar.png"
    deg_save_ggplot(pBar, file.path(ctx$runDir, barFile), 7, 5, "aucell_group_bar")
    emit_artifact("plot", barFile)
    data.table::fwrite(groupSummary[, c("group", "cells", "mean", "se")], file.path(ctx$runDir, "aucell_group_summary.csv"))
    emit_artifact("table", "aucell_group_summary.csv", rows = nrow(groupSummary), schema = "ScrnaAUCellGroupSummary[]")
    plots[[length(plots) + 1L]] <- list(id = "aucell_group_bar", file = barFile,
                                         caption = paste0("按", labelColumn, "分组的 AUCell 均值与标准误；横轴显示细胞数"))
  }
  emit_artifact("table", "aucell_scores.csv", rows = length(scores), schema = "ScrnaAUCellScore[]")
  emit_progress("write", 100, "done")
  durationMs <- as.integer(as.numeric(difftime(Sys.time(), startedAt, units = "secs")) * 1000)
  emit_result(list(geneSet = geneSet, geneSetNames = geneSetNames, assay = assay, layer = layer,
                   reduction = reduction, labelColumn = labelColumn, nCells = length(cells),
                   nGenes = nrow(expr), nSetGenes = length(setGenes), nMatchedGenes = length(matchedGenes),
                   aucMaxRank = aucMaxRank, scoreMin = min(scores), scoreMedian = stats::median(scores),
                   scoreMean = mean(scores), scoreMax = max(scores), plots = unname(plots),
                   groupSummary = if (nrow(groupSummary) > 0L) lapply(seq_len(nrow(groupSummary)), function(i) as.list(groupSummary[i, c("group", "cells", "mean", "se")])) else list(),
                   scoresFile = "aucell_scores.csv", durationMs = durationMs))
})
