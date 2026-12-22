# Sample-level QC: library summaries, Pearson correlation and PCA.
.deg_root <- Sys.getenv("DEG_R_ROOT", unset = "")
if (!nzchar(.deg_root)) {
  .deg_args <- commandArgs(trailingOnly = FALSE)
  .deg_file <- sub("^--file=", "", grep("^--file=", .deg_args, value = TRUE)[1])
  .deg_root <- dirname(dirname(normalizePath(.deg_file, mustWork = FALSE)))
}
source(file.path(.deg_root, "common", "loader.R"))

deg_main("qc/run_sample_qc.R", function(ctx) {
  deg_ensure_pkgs("data.table")
  matrixPath <- deg_param_required(ctx, "matrixPath")
  groupsPath <- deg_param_required(ctx, "groupsPath")
  dataType <- deg_param_required(ctx, "dataType")
  x <- as.matrix(data.table::fread(matrixPath, data.table = FALSE, check.names = FALSE, na.strings = c("NA", ""))[, -1, drop = FALSE])
  storage.mode(x) <- "numeric"
  samples <- colnames(x)
  groups <- data.table::fread(groupsPath, data.table = FALSE, check.names = FALSE)
  groupBySample <- stats::setNames(as.character(groups$group), as.character(groups$sample))
  group <- unname(groupBySample[samples])
  group[is.na(group)] <- "未分组"
  n <- ncol(x)
  if (n < 2L) deg_stop("E_DATA_EMPTY", "At least two samples are required for sample QC", status = 13L)

  counts <- dataType == "counts"
  libSize <- if (counts) colSums(x, na.rm = TRUE) else rep(NA_real_, n)
  detected <- colSums(is.finite(x) & x > 0)
  med <- apply(x, 2, stats::median, na.rm = TRUE)
  zero <- colMeans(x == 0, na.rm = TRUE)
  missing <- colMeans(!is.finite(x))
  logx <- if (counts) log2(sweep(x, 2, pmax(libSize, 1) / 1e6, "/") + 0.5) else x
  logx[!is.finite(logx)] <- NA_real_
  correlations <- suppressWarnings(stats::cor(logx, use = "pairwise.complete.obs", method = "pearson"))
  correlations[!is.finite(correlations)] <- 0
  keep <- apply(logx, 1, function(v) sum(is.finite(v)) >= 2 && stats::var(v, na.rm = TRUE) > 0)
  pca <- matrix(0, nrow = n, ncol = 2)
  variance <- c(0, 0)
  if (sum(keep) >= 2L && n >= 2L) {
    fit <- stats::prcomp(t(logx[keep, , drop = FALSE]), center = TRUE, scale. = FALSE)
    k <- min(2L, ncol(fit$x))
    pca[, seq_len(k)] <- fit$x[, seq_len(k), drop = FALSE]
    variance[seq_len(k)] <- fit$sdev[seq_len(k)]^2 / sum(fit$sdev^2)
  }
  sampleTable <- data.frame(
    sample = samples, group = group,
    librarySize = if (counts) libSize else rep(NA_real_, n),
    detectedGenes = detected, medianExpression = med,
    zeroFraction = zero, missingFraction = missing,
    stringsAsFactors = FALSE
  )
  utils::write.csv(sampleTable, file.path(ctx$runDir, "sample_qc.csv"), row.names = FALSE, na = "")
  utils::write.csv(data.frame(sample = samples, correlations, check.names = FALSE),
                   file.path(ctx$runDir, "sample_correlation.csv"), row.names = FALSE)
  emit_artifact("sample_qc", "sample_qc.csv", nrow(sampleTable))
  emit_result(list(
    dataType = dataType,
    samples = lapply(seq_len(n), function(i) as.list(sampleTable[i, , drop = FALSE])),
    correlations = unname(lapply(seq_len(n), function(i) as.list(unname(correlations[i, ])))),
    pca = lapply(seq_len(n), function(i) list(sample = samples[i], group = group[i], pc1 = pca[i, 1], pc2 = pca[i, 2])),
    varianceExplained = as.list(variance),
    warnings = if (sum(keep) < 2L) "用于 PCA 的非恒定基因少于 2 个，未生成有效 PCA。" else character(0)
  ))
})
