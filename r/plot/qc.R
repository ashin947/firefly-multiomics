# R-rendered bulk RNA-seq sample QC figures.
.deg_root <- Sys.getenv("DEG_R_ROOT", unset = "")
if (!nzchar(.deg_root)) {
  .deg_args <- commandArgs(trailingOnly = FALSE)
  .deg_file <- sub("^--file=", "", grep("^--file=", .deg_args, value = TRUE)[1])
  .deg_root <- dirname(dirname(normalizePath(.deg_file, mustWork = FALSE)))
}
source(file.path(.deg_root, "common", "loader.R"))

deg_main("plot/qc.R", function(ctx) {
  deg_ensure_pkgs(c("ggplot2", "ragg"))
  p <- deg_param_required(ctx, "pca")
  s <- deg_param_required(ctx, "samples")
  corr <- deg_param_required(ctx, "correlations")
  kind <- as.character(deg_param_required(ctx, "kind"))
  outPath <- as.character(deg_param_required(ctx, "outPath"))
  format <- as.character(deg_param(ctx, "format", "png"))
  widthIn <- as.numeric(deg_param(ctx, "widthIn", 7))
  heightIn <- as.numeric(deg_param(ctx, "heightIn", 5))
  dpi <- as.numeric(deg_param(ctx, "dpi", 300))
  if (!kind %in% c("pca", "correlation")) deg_stop("E_VALIDATION", "Unknown QC plot kind", status = 11L)
  if (!is.finite(widthIn) || widthIn <= 0 || widthIn > 30 || !is.finite(heightIn) || heightIn <= 0 || heightIn > 30) {
    deg_stop("E_VALIDATION", "Invalid figure dimensions", status = 11L)
  }
  samples <- as.data.frame(do.call(rbind, lapply(s, as.data.frame)), stringsAsFactors = FALSE)
  pca <- as.data.frame(do.call(rbind, lapply(p, as.data.frame)), stringsAsFactors = FALSE)
  pca$pc1 <- as.numeric(pca$pc1)
  pca$pc2 <- as.numeric(pca$pc2)
  pca$group <- factor(pca$group)
  colors <- c("#2166AC", "#C62828", "#2E7D32", "#7C4DFF", "#ED6C02", "#00838F")
  names(colors) <- levels(pca$group)
  colors <- rep(colors, length.out = nlevels(pca$group)) |> stats::setNames(levels(pca$group))
  if (identical(kind, "pca")) {
    variance <- as.numeric(unlist(deg_param_required(ctx, "varianceExplained")))
    p <- ggplot2::ggplot(pca, ggplot2::aes(x = pc1, y = pc2, colour = group)) +
      ggplot2::geom_hline(yintercept = 0, colour = "grey88", linewidth = 0.35) +
      ggplot2::geom_vline(xintercept = 0, colour = "grey88", linewidth = 0.35) +
      ggplot2::geom_point(size = 2.8, alpha = 0.9) +
      ggplot2::geom_text(ggplot2::aes(label = sample), nudge_x = 0.15, size = 2.8, show.legend = FALSE) +
      ggplot2::scale_colour_manual(values = colors) +
      ggplot2::labs(x = sprintf("PC1 (%.1f%%)", 100 * variance[1]), y = sprintf("PC2 (%.1f%%)", 100 * variance[2]), colour = "Group")
  } else {
    corr <- as.matrix(corr)
    dimnames(corr) <- list(samples$sample, samples$sample)
    corrDf <- as.data.frame(as.table(corr), stringsAsFactors = FALSE)
    names(corrDf) <- c("sample1", "sample2", "correlation")
    corrDf$sample1 <- factor(corrDf$sample1, levels = rev(samples$sample))
    corrDf$sample2 <- factor(corrDf$sample2, levels = samples$sample)
    p <- ggplot2::ggplot(corrDf, ggplot2::aes(sample2, sample1, fill = correlation)) +
      ggplot2::geom_tile(colour = "white", linewidth = 0.2) +
      ggplot2::scale_fill_gradient2(low = "#2166AC", mid = "white", high = "#B2182B", midpoint = 0.75, limits = c(-1, 1), name = "Pearson\nr") +
      ggplot2::labs(x = NULL, y = NULL) +
      ggplot2::theme(axis.text.x = ggplot2::element_text(angle = 60, hjust = 1, vjust = 1, size = 7), axis.text.y = ggplot2::element_text(size = 7))
  }
  p <- p + ggplot2::theme_bw(base_size = 10) + ggplot2::theme(
    panel.grid = ggplot2::element_blank(),
    panel.border = ggplot2::element_rect(colour = "black", fill = NA, linewidth = 0.45),
    legend.position = "right",
    plot.margin = ggplot2::margin(6, 8, 6, 6)
  )
  dir.create(dirname(outPath), recursive = TRUE, showWarnings = FALSE)
  if (identical(format, "pdf")) {
    tryCatch({
      grDevices::cairo_pdf(outPath, width = widthIn, height = heightIn, bg = "white")
      print(p); grDevices::dev.off()
    }, error = function(e) {
      if (!is.null(grDevices::dev.list())) try(grDevices::dev.off(), silent = TRUE)
      grDevices::pdf(outPath, width = widthIn, height = heightIn, bg = "white", useDingbats = FALSE)
      print(p); grDevices::dev.off()
    })
  } else {
    ragg::agg_png(outPath, width = widthIn, height = heightIn, units = "in", res = dpi, background = "white")
    print(p); grDevices::dev.off()
  }
  emit_result(list(bytes = file.info(outPath)$size, kind = kind))
})

