# =============================================================================
# r/metabolomics/run_metab_de.R —— 代谢组差异分析（按客户脚本 run_metab.R 复刻）
#
# ## 为什么是"复刻"而不是"重写"
#
# 客户给的 416 行脚本已经在他们自己的项目里跑出过结论。任何"更合理"的改动
# 都会让结果与他们的历史结论对不上，而这种差异**不会报错**——只会让人怀疑数据。
# 所以下面每一处都按原脚本，包括三个看起来"不对劲"的地方（都在注释里标了 ★）：
#
#   ★1 PCA 用 log2(x + 0.001)，差异分析用 log2(x + 1) —— 两处偏移量不同，故意的
#   ★2 log2FC 的方向是 `分子组均值 / 分母组均值`（原脚本是 meanb/meana，
#      其中 group2 取分组表的最后一组）。这里改成显式传 numerator/denominator，
#      避免"分组表顺序变了结果就反了"这种隐蔽问题。
#   ★3 火山图按 **PValue < 0.05** 判显著，KEGG 富集按 **FDR < 0.05** 挑输入集。
#      两处阈值不同是原脚本的行为，不要"统一"。
#
# ## 分工
#
#   矩阵/注释/KEGG 库的**读取与校验**在主进程（MetabolomicsDifferentialService），
#   它把"干净的输入"落到 runDir 下的 CSV，本脚本只做统计与出图。
#   这样 R 侧不必依赖 readxl（内置 R 没有），也不会把 xlsx 的格式差异带进来。
#
# ## 产物
#
#   metab_de.csv        id, mean_num, mean_den, log2FC, PValue, FDR, Trend
#   p01_pca_2d.png/pdf
#   p02_pca_3d.png/pdf    （需要 lattice；没有就跳过并 warn）
#   p03_volcano.png/pdf
#   p04_class_bar.png/pdf （需要注释表）
#   p05_pie_mainclass.png/pdf
#   p06_pie_subclass.png/pdf
#   p07_kegg_dotplot.png/pdf（需要 KEGG 库且映射上）
#   kegg_result.csv
#
# 图内文字全英文：内置 R 的 Windows 设备没有中文字体（DEGSans 只注册了家族名，
# 复杂图层里偶发丢字），英文最稳。
#
# ## log2FC 的两种算法（参数 logfcMethod）
#
# ★ 「A 口径（ratio）」的来源是客户脚本这两行 —— 找它花了两轮，原样留在这里：
#
#     ###FC
#     rt = t(rt11)              # ★ 这里把 rt **重置回原始矩阵**（不是前面 log2 过的那份）
#     rt = rt[Type[,1],]
#     rt = rt + 0.00000001      # 伪计数，防除零
#     ...
#     meana = mean(a[group1, 1])   # 原始值的均值
#     meanb = mean(a[group2, 1])
#     fc    = meanb / meana
#     logfc = log2(fc)
#
#   关键就在 `rt = t(rt11)`：FC 段重新取了**未取 log** 的矩阵，所以均值是原始强度的均值，
#   `log2(均值比)` 才会到 ±20。若误以为它接着前面的 `rt = log2(rt+1)` 往下算，
#   就会得出「对 log 均值再取比值」的错误口径（范围只剩 ±3、显著数从 432 掉到 28）。

#
#   客户脚本的做法是「先 log2(x+1)，再算两组**均值之比**，最后取 log2」：
#       meana = mean(log2(x+1)) ; fc = meanb/meana ; logfc = log2(fc)
#   对已经取过 log 的数据再算比值在数学上是不对的（正确做法是两个均值相减）：
#   当某组均值接近 0 时，比值会爆到 ±20，火山图 x 轴因此被拉得很开。
#   但**客户的历史结论就是按这个做的**，所以：
#
#     logfcMethod = "ratio"（默认）→ log2(mean_log_B / mean_log_A)，与客户脚本一致
#                 = "difference"   → mean_log_B - mean_log_A，标准 logFC，极端值更少
#
#   两种都写进表里（log2FC 用所选那种，log2FC_alt 是另一种），火山图按所选那列画，
#   标题里标明用的是哪种 —— 换方法时图上的分布会明显不同，必须让人知道自己看的是哪张。
# =============================================================================

.deg_root <- Sys.getenv("DEG_R_ROOT", unset = "")
if (!nzchar(.deg_root)) {
  .deg_args <- commandArgs(trailingOnly = FALSE)
  .deg_file <- sub("^--file=", "", grep("^--file=", .deg_args, value = TRUE))
  .deg_root <- dirname(dirname(normalizePath(.deg_file, mustWork = FALSE)))
}
source(file.path(.deg_root, "common", "loader.R"))

deg_main("metabolomics/run_metab_de.R", function(ctx) {
  deg_ensure_pkgs(c("ggplot2", "jsonlite"))

  runDir <- ctx$runDir
  matrixPath <- as.character(deg_param_required(ctx, "matrixPath"))
  groupsPath <- as.character(deg_param_required(ctx, "groupsPath"))
  numeratorGroup <- as.character(deg_param_required(ctx, "numeratorGroup"))
  denominatorGroup <- as.character(deg_param_required(ctx, "denominatorGroup"))
  annotationPath <- as.character(deg_param(ctx, "annotationPath", ""))
  keggLibraryPath <- as.character(deg_param(ctx, "keggLibraryPath", ""))
  cpdNamesPath <- as.character(deg_param(ctx, "cpdNamesPath", ""))
  pThreshold <- as.numeric(deg_param(ctx, "pThreshold", 0.05))
  log2fcThreshold <- as.numeric(deg_param(ctx, "log2fcThreshold", 1))
  logfcMethod <- as.character(deg_param(ctx, "logfcMethod", "ratio"))
  if (!logfcMethod %in% c("ratio", "difference")) logfcMethod <- "ratio" 

  warnings <- character(0)
  plots <- list()
  add_plot <- function(id, caption) {
    file <- paste0(id, ".png")
    if (file.exists(file.path(runDir, file))) {
      plots[[length(plots) + 1]] <<- list(id = id, caption = caption, file = file)
    }
  }

  # ---- 1. 读输入 ----------------------------------------------------------
  emit_progress("read", 5, "reading matrix")
  mat <- utils::read.csv(matrixPath, check.names = FALSE, stringsAsFactors = FALSE)
  if (ncol(mat) < 2) deg_stop("E_DATA_EMPTY", "matrix needs at least one sample column", status = 14L)
  featureNames <- as.character(mat[[1]])
  x <- as.matrix(mat[, -1, drop = FALSE])
  storage.mode(x) <- "double"
  rownames(x) <- featureNames

  meta <- utils::read.csv(groupsPath, check.names = FALSE, stringsAsFactors = FALSE)
  groupBySample <- stats::setNames(as.character(meta$group), as.character(meta$sample))

  # ★ QC 样本不进差异分析：它们只用于质控，混进来会把混样当成一个实验组
  keepSamples <- colnames(x)[
    !is.na(groupBySample[colnames(x)]) &
      groupBySample[colnames(x)] %in% c(numeratorGroup, denominatorGroup)
  ]
  if (length(keepSamples) < 4) {
    deg_stop("E_DATA_GROUP_TOO_SMALL", paste0(
      "need samples in both groups (", numeratorGroup, " vs ", denominatorGroup,
      "), found ", length(keepSamples)), status = 13L)
  }
  x <- x[, keepSamples, drop = FALSE]
  group <- unname(groupBySample[keepSamples])

  # 只支持两组：多组时要显式指定对比，否则结论会随"最后一组是谁"而变
  allGroups <- unique(group)
  if (length(allGroups) != 2) {
    deg_stop("E_VALIDATION", paste0(
      "differential analysis supports exactly 2 groups, got ", length(allGroups),
      " (", paste(allGroups, collapse = ", "), "). Pick numerator/denominator explicitly."),
      status = 11L)
  }
  nNum <- sum(group == numeratorGroup)
  nDen <- sum(group == denominatorGroup)
  if (nNum < 3 || nDen < 3) {
    warnings <- c(warnings, paste0(
      "组内样本偏少（", numeratorGroup, " n=", nNum, "，", denominatorGroup, " n=", nDen,
      "），t 检验仍可运行但结论不稳定。"))
  }
  emit_log("info", paste0("design: ", numeratorGroup, " (n=", nNum, ") vs ",
                          denominatorGroup, " (n=", nDen, ")"))

  # ---- 2. PCA（★1 用 log2(x + 0.001)）-------------------------------------
  emit_progress("pca", 20, "PCA")
  pcaInput <- log2(x + 0.001)
  # 零方差特征会让 prcomp 报警且没有信息量，先剔掉
  pcaKeep <- apply(pcaInput, 1, function(v) is.finite(stats::var(v)) && stats::var(v) > 0)
  pcaData <- t(pcaInput[pcaKeep, , drop = FALSE])
  pcaData <- pcaData[stats::complete.cases(pcaData), , drop = FALSE]
  pcaSummary <- list(pc1 = 0, pc2 = 0, pc3 = 0, nGenes = sum(pcaKeep))
  if (nrow(pcaData) >= 2 && ncol(pcaData) >= 2) {
    fit <- stats::prcomp(pcaData, center = TRUE, scale. = FALSE)
    varExplained <- (fit$sdev^2) / sum(fit$sdev^2)
    scores <- as.data.frame(fit$x[, seq_len(min(3, ncol(fit$x))), drop = FALSE])
    scores$sample <- rownames(scores)
    scores$group <- unname(groupBySample[scores$sample])
    pcaSummary <- list(
      pc1 = unname(varExplained[1]),
      pc2 = unname(varExplained[min(2, length(varExplained))]),
      pc3 = if (length(varExplained) >= 3) unname(varExplained[3]) else 0,
      nGenes = sum(pcaKeep)
    )
    pcaPlot <- ggplot2::ggplot(
      scores, ggplot2::aes(x = .data$PC1, y = .data$PC2, colour = .data$group)) +
      ggplot2::geom_point(size = 3) +
      ggplot2::labs(
        title = "PCA of metabolites",
        subtitle = "log2(x + 0.001), centered, unscaled",
        x = sprintf("PC1 (%.1f%%)", pcaSummary$pc1 * 100),
        y = sprintf("PC2 (%.1f%%)", pcaSummary$pc2 * 100),
        colour = "Group"
      ) +
      ggplot2::theme_bw()
    if (deg_save_ggplot(pcaPlot, file.path(runDir, "p01_pca_2d.png"), 6.5, 5, "pca2d")) {
      add_plot("p01_pca_2d", "PCA (2D)")
    }

    # ★ 3D 优先用 scatterplot3d（**客户原脚本就是它**，透视/点形/图例位置一致）；
    #   没有才退回 lattice::cloud。两个都没有就跳过，不编一个"二维假 3D"。
    if (requireNamespace("scatterplot3d", quietly = TRUE) && ncol(scores) >= 3) {
      groupsInOrder <- unique(scores$group)
      palette <- grDevices::hcl.colors(max(2, length(groupsInOrder)), "Dark 3")
      drawer <- function() {
        scatterplot3d::scatterplot3d(
          x = scores$PC1, y = scores$PC2, z = scores$PC3,
          color = palette[match(scores$group, groupsInOrder)],
          pch = 16, cex.symbols = 1.3,
          xlab = "PC1", ylab = "PC2", zlab = "PC3",
          main = "PCA (3D)", angle = 45
        )
        graphics::legend("topright", legend = groupsInOrder,
                         col = palette[seq_along(groupsInOrder)], pch = 16, bty = "n", cex = 0.8)
      }
      if (deg_save_drawer(file.path(runDir, "p02_pca_3d.png"), 6.5, 5.5, drawer, "pca3d")) {
        add_plot("p02_pca_3d", "PCA (3D)")
      }
    } else if (requireNamespace("lattice", quietly = TRUE) && ncol(scores) >= 3) {
      warnings <- c(warnings, "缺少 scatterplot3d，3D PCA 已退回 lattice::cloud（观感与客户脚本略有差异）。")
      drawer <- function() {
        print(lattice::cloud(PC3 ~ PC1 * PC2, data = scores,
                             groups = scores$group, auto.key = list(columns = 2),
                             screen = list(z = 30, x = -60),
                             xlab = "PC1", ylab = "PC2", zlab = "PC3",
                             main = "PCA (3D)"))
      }
      if (deg_save_drawer(file.path(runDir, "p02_pca_3d.png"), 6.5, 5.5, drawer, "pca3d")) {
        add_plot("p02_pca_3d", "PCA (3D)")
      }
    } else {
      warnings <- c(warnings, "缺少 scatterplot3d / lattice，3D PCA 图已跳过。")
    }
  } else {
    warnings <- c(warnings, "有效特征太少，PCA 未生成。")
  }

  # ---- 3. 差异分析（★1 用 log2(x + 1)，★2 方向 分子/分母）----------------
  emit_progress("test", 45, "t-test per metabolite")
  logx <- log2(x + 1)
  isNum <- group == numeratorGroup
  n <- nrow(logx)
  meanNum <- rowMeans(logx[, isNum, drop = FALSE], na.rm = TRUE)
  meanDen <- rowMeans(logx[, !isNum, drop = FALSE], na.rm = TRUE)
  pValues <- rep(1, n)
  for (i in seq_len(n)) {
    values <- logx[i, ]
    ok <- is.finite(values)
    if (sum(ok) < 4 || length(unique(group[ok])) < 2) next
    fit <- tryCatch(
      stats::t.test(values ~ group[ok]),
      error = function(e) NULL
    )
    if (!is.null(fit) && is.finite(fit$p.value)) pValues[i] <- fit$p.value
  }
  pValues[!is.finite(pValues)] <- 1
  fdr <- stats::p.adjust(pValues, method = "BH")
  # 两种口径：
  #   ratio（默认，客户脚本口径）= log2( **原始均值** 之比 )
  #        —— 客户那张火山图 x 轴到 ±20，只可能是这个口径：原始强度跨 5 个数量级，
  #           两组均值比取 log2 才会到 ±20。
  #   difference（标准）          = 对 log 值先取均值再相减（mean_log_B - mean_log_A）
  #
  # 还有一种「对 log 值取均值再算比值」的写法（log2(mean_log_B / mean_log_A)）：
  # 实测范围只有 ±3、显著 28 个 —— log 值都在 16~18 之间，比值必然接近 1；
  # 它在数学上也不成立，所以**没有**做成选项（留着只会让人选错）。
  meanRawNum <- rowMeans(x[, isNum, drop = FALSE], na.rm = TRUE)
  meanRawDen <- rowMeans(x[, !isNum, drop = FALSE], na.rm = TRUE)
  fcRatio <- log2(meanRawNum / meanRawDen)
  fcDifference <- meanNum - meanDen
  nNonFinite <- sum(!is.finite(fcRatio))
  # 逐行记录**实际**用的是哪个口径：退回 difference 的行必须能看出来，
  # 否则用户会疑惑「为什么这一行的数和别人算的不一样」。
  ratioFallback <- !is.finite(fcRatio)
  usedMethod <- if (identical(logfcMethod, "difference")) {
    rep("difference", length(fcRatio))
  } else {
    ifelse(ratioFallback, "difference_fallback", "ratio")
  }
  if (nNonFinite > 0) {
    # 分母均值恰为 0（整组未检出）时比值无定义：退回 log 均值之差，并明确告知
    fcRatio[!is.finite(fcRatio)] <- fcDifference[!is.finite(fcRatio)]
    warnings <- c(warnings, paste0(
      nNonFinite, " 个代谢物在分母组原始均值为 0，log2FC(ratio) 无定义，已退回 log 均值之差。"))
  }
  fcDifference[!is.finite(fcDifference)] <- 0
  log2fc <- if (identical(logfcMethod, "difference")) fcDifference else fcRatio
  log2fcAlt <- if (identical(logfcMethod, "difference")) fcRatio else fcDifference

  trend <- ifelse(
    pValues < pThreshold & log2fc > log2fcThreshold, "up",
    ifelse(pValues < pThreshold & log2fc < -log2fcThreshold, "down", "ns")
  )
  deTable <- data.frame(
    id = rownames(logx),
    mean_numerator = meanRawNum,
    mean_denominator = meanRawDen,
    mean_log_numerator = meanNum,
    mean_log_denominator = meanDen,
    log2FC = log2fc,
    log2FC_method = usedMethod,
    log2FC_alt = log2fcAlt,
    PValue = pValues,
    FDR = fdr,
    Trend = trend,
    check.names = FALSE,
    stringsAsFactors = FALSE
  )
  deg_write_csv(deTable, file.path(runDir, "metab_de.csv"))
  nUp <- sum(trend == "up")
  nDown <- sum(trend == "down")

  # ---- 4. 火山图（★3 按 PValue 着色）-------------------------------------
  emit_progress("plot", 60, "volcano")
  volcanoPlot <- ggplot2::ggplot(
    deTable, ggplot2::aes(x = .data$log2FC, y = -log10(.data$PValue), colour = .data$Trend)) +
    ggplot2::geom_point(size = 1.4) +
    ggplot2::scale_colour_manual(values = c(up = "#f85a40", down = "#037ef3", ns = "grey70")) +
    ggplot2::geom_vline(xintercept = c(-log2fcThreshold, log2fcThreshold),
                        linetype = "dashed", colour = "grey40") +
    ggplot2::geom_hline(yintercept = -log10(pThreshold), linetype = "dashed", colour = "grey40") +
    ggplot2::labs(
      title = sprintf("%s vs %s", numeratorGroup, denominatorGroup),
      subtitle = sprintf("threshold: PValue < %g, |log2FC| > %g · log2FC by %s",
                         pThreshold, log2fcThreshold,
                         if (identical(logfcMethod, "difference")) "difference (mean_B - mean_A)" else "ratio (client script)"),
      x = "log2 Fold Change", y = "-log10(P value)", colour = "Trend"
    ) +
    ggplot2::theme_bw()
  if (deg_save_ggplot(volcanoPlot, file.path(runDir, "p03_volcano.png"), 6.5, 5.5, "volcano")) {
    add_plot("p03_volcano", "Volcano plot")
  }

  # ---- 5. Class 统计（需要注释表）----------------------------------------
  classSummary <- list()
  if (nzchar(annotationPath) && file.exists(annotationPath)) {
    emit_progress("class", 70, "class statistics")
    anno <- utils::read.csv(annotationPath, check.names = FALSE, stringsAsFactors = FALSE)
    # 注释表列：名称 / mainclass / subclass（空则回落）
    nameCol <- names(anno)[1]
    mainCol <- if (ncol(anno) >= 2) names(anno)[2] else NA_character_
    subCol <- if (ncol(anno) >= 3) names(anno)[3] else NA_character_
    annoMap <- stats::setNames(as.character(anno[[mainCol]]), as.character(anno[[nameCol]]))
    subMap <- if (!is.na(subCol)) stats::setNames(as.character(anno[[subCol]]), as.character(anno[[nameCol]])) else NULL

    sig <- deTable[deTable$Trend != "ns", , drop = FALSE]
    sig$mainclass <- unname(annoMap[sig$id])
    sig <- sig[!is.na(sig$mainclass) & nzchar(sig$mainclass), , drop = FALSE]
    if (nrow(sig) > 0) {
      counts <- stats::aggregate(
        data.frame(up = as.integer(sig$Trend == "up"), down = as.integer(sig$Trend == "down")),
        by = list(mainclass = sig$mainclass), FUN = sum)
      counts$ratio <- counts$up / (counts$down + 0.001)
      counts <- counts[order(-counts$ratio), , drop = FALSE]
      classSummary <- lapply(seq_len(nrow(counts)), function(i) list(
        mainclass = counts$mainclass[i], up = as.integer(counts$up[i]),
        down = as.integer(counts$down[i]), ratio = unname(counts$ratio[i])))

      long <- rbind(
        data.frame(mainclass = counts$mainclass, Trend = "up", n = counts$up),
        data.frame(mainclass = counts$mainclass, Trend = "down", n = counts$down))
      long$mainclass <- factor(long$mainclass, levels = counts$mainclass)
      bar <- ggplot2::ggplot(long, ggplot2::aes(x = .data$mainclass, y = .data$n, fill = .data$Trend)) +
        ggplot2::geom_col(position = "dodge") +
        ggplot2::scale_fill_manual(values = c(up = "#f85a40", down = "#037ef3")) +
        ggplot2::labs(title = "Differential metabolites by class",
                      x = "Main class", y = "Count", fill = "Trend") +
        ggplot2::theme_bw() +
        ggplot2::theme(axis.text.x = ggplot2::element_text(angle = 45, hjust = 1))
      if (deg_save_ggplot(bar, file.path(runDir, "p04_class_bar.png"), 7, 5, "classbar")) {
        add_plot("p04_class_bar", "Class bar plot")
      }

      pieOf <- function(mappingColumn, id) {
        labels <- if (identical(mappingColumn, "mainclass")) annoMap else subMap
        if (is.null(labels)) return(invisible(FALSE))
        sig[[mappingColumn]] <- unname(labels[sig$id])
        counts2 <- table(sig[[mappingColumn]])
        counts2 <- counts2[nzchar(names(counts2)) & !is.na(names(counts2))]
        if (length(counts2) == 0) return(invisible(FALSE))
        frame <- data.frame(label = names(counts2), n = as.integer(counts2),
                            stringsAsFactors = FALSE)
        frame$label <- factor(frame$label, levels = frame$label[order(-frame$n)])
        pie <- ggplot2::ggplot(frame, ggplot2::aes(x = "", y = .data$n, fill = .data$label)) +
          ggplot2::geom_col(width = 1) +
          ggplot2::coord_polar("y") +
          ggplot2::labs(title = paste("Differential metabolites by", mappingColumn),
                        fill = mappingColumn, x = NULL, y = NULL) +
          ggplot2::theme_void()
        if (deg_save_ggplot(pie, file.path(runDir, paste0(id, ".png")), 6, 5, id)) {
          add_plot(id, paste("Pie:", mappingColumn))
          return(invisible(TRUE))
        }
        invisible(FALSE)
      }
      pieOf("mainclass", "p05_pie_mainclass")
      pieOf("subclass", "p06_pie_subclass")
    } else {
      warnings <- c(warnings, "注释表里没有匹配上任何显著代谢物，class 统计图已跳过。")
    }
  } else {
    emit_log("info", "no annotation table: class statistics skipped")
  }

  # ---- 6. KEGG ORA（★3 用 FDR < 0.05 挑输入集）--------------------------
  #
  # 库文件 = resources/pathway/metab_pathway.tsv（三列：pathway / cpd / pathway_name）。
  # 背景集用**库里全部 cpd**，而不是全基因组：代谢物富集的"总体"本来就该是
  # "能进通路的代谢物"，用全基因组当 universe 会把所有通路都算得过度显著。
  #
  # ★★ 超级通路必须排除出图（但结果表保留并标 super_pathway=true）：
  #    map01100 Metabolic pathways（客户数据里 43 个命中）与
  #    map01110 Biosynthesis of secondary metabolites（23 个）几乎在任何数据上都"显著"，
  #    画进 dotplot 会把真正的信号（Tryptophan metabolism 10 个等）挤到看不见。
  keggResult <- NULL
  superPathways <- c("01100", "01110")
  if (nzchar(keggLibraryPath) && file.exists(keggLibraryPath)) {
    emit_progress("enrich", 85, "KEGG over-representation")
    if (!requireNamespace("clusterProfiler", quietly = TRUE)) {
      warnings <- c(warnings, "缺少 clusterProfiler，KEGG 富集已跳过。")
    } else {
      # ★ colClasses="character" 必须有：read.delim 默认会把 "00010" 转成整数 10，
      #   零被吃掉之后 map01100/map01110 的判定永远不成立（超级通路就排不掉了）。
      lib <- utils::read.delim(keggLibraryPath, comment.char = "#", stringsAsFactors = FALSE,
                               check.names = FALSE, colClasses = "character")
      if (ncol(lib) < 3) {
        warnings <- c(warnings, "KEGG 库需要三列（pathway / cpd / pathway_name），已跳过富集。")
      } else {
        names(lib)[1:3] <- c("pathway", "cpd", "pathway_name")
        lib$pathway <- as.character(lib$pathway)
        lib$cpd <- as.character(lib$cpd)
        term2gene <- unique(data.frame(term = lib$pathway, gene = lib$cpd, stringsAsFactors = FALSE))
        term2name <- unique(data.frame(term = lib$pathway, name = lib$pathway_name, stringsAsFactors = FALSE))
        universe <- unique(term2gene$gene)

        sigNames <- deTable$id[deTable$FDR < 0.05 & abs(deTable$log2FC) > log2fcThreshold]
        # 名称 → C 号：优先用注释表第 4 列（KEGG ID），没有就用内置化合物名称表
        cpdMap <- character(0)
        if (nzchar(annotationPath) && file.exists(annotationPath) && ncol(anno) >= 4) {
          cpdMap <- stats::setNames(as.character(anno[[4]]), as.character(anno[[1]]))
        }
        if ((length(cpdMap) == 0 || all(is.na(cpdMap))) && nzchar(cpdNamesPath) && file.exists(cpdNamesPath)) {
          rawNames <- utils::read.delim(cpdNamesPath, header = FALSE, quote = "", stringsAsFactors = FALSE)
          entries <- strsplit(rawNames[[2]], ";", fixed = TRUE)
          lookup <- stats::setNames(rep(rawNames[[1]], lengths(entries)),
                                    tolower(trimws(unlist(entries))))
          cpdMap <- stats::setNames(unname(lookup[tolower(sigNames)]), sigNames)
        }
        sigIds <- unname(cpdMap[sigNames])
        sigIds <- unique(sigIds[!is.na(sigIds) & nzchar(sigIds)])
        nSigNames <- length(sigNames)
        nMapped <- length(sigIds)
        sigIds <- intersect(sigIds, term2gene$gene)
        if (length(sigIds) < 3) {
          warnings <- c(warnings, paste0(
            "KEGG 富集输入只有 ", length(sigIds), " 个能映射到通路的代谢物（< 3），已跳过。",
            "（显著代谢物 ", nSigNames, " 个，其中能对上 KEGG C 号 ", nMapped, " 个）"))
        } else {
          # ★ minGSSize/maxGSSize 必须显式给，否则超级通路根本不会出现在结果里。
          #
          #   clusterProfiler::enricher 默认 maxGSSize = 500，而本库里
          #     map01100 Metabolic pathways                    3,290 个化合物
          #     map01110 Biosynthesis of secondary metabolites 2,479 个
          #     map01120 Microbial metabolism                  1,159 个
          #   全部超过上限 → 直接不参与检验 → 结果表里没有这两行 →
          #   下面那个 super_pathway 标记永远不可能为 TRUE，"排除超级通路"形同虚设。
          #   （2026-12-03 实测：结果表 100 条、01100/01110 均不存在，就是这么来的。）
          #
          #   放开上限之后它们会被正常检验、被标记、再被排除出图 —— 用户查表能看到
          #   "这条为什么不上图"，而不是"这条怎么凭空消失了"。
          enrich <- clusterProfiler::enricher(
            sigIds, TERM2GENE = term2gene, TERM2NAME = term2name, universe = universe,
            pvalueCutoff = 1, qvalueCutoff = 1, minGSSize = 2, maxGSSize = 1e4)
          result <- as.data.frame(enrich)
          if (nrow(result) > 0) {
            result$pathway_id <- paste0("map", as.character(result$ID))
            # 超级通路 = 显式名单 + 「化合物数 > 500」的巨型通路。
            # 后者是通用判据：这类通路（01100 3290 个、01110 2479 个、01120 1159 个）
            # 背景极大，任何数据都可能在里面"显著"，画上去会把真信号挤没。
            # 只在名单里排除那两条、其余按大小放过，等于给未来埋雷。
            termSize <- table(term2gene$term)
            termSizeOf <- as.integer(termSize[as.character(result$ID)])
            termSizeOf[is.na(termSizeOf)] <- 0L
            result$super_pathway <- as.character(result$ID) %in% superPathways | termSizeOf > 500L
            # geneID 反查成代谢物名：客户要看化合物名，不是 cpd id
            id2name <- stats::setNames(names(cpdMap), unname(cpdMap))
            result$metabolites <- vapply(strsplit(as.character(result$geneID), "/"), function(ids) {
              paste(unique(id2name[ids]), collapse = "/")
            }, character(1))
            deg_write_csv(result, file.path(runDir, "kegg_result.csv"))

            # dotplot 排除超级通路
            drawable <- result[!result$super_pathway, , drop = FALSE]
            if (nrow(drawable) > 0) {
              top <- utils::head(drawable[order(drawable$pvalue), , drop = FALSE], 30)
              top$Description <- factor(top$Description, levels = rev(top$Description))
              dot <- ggplot2::ggplot(top, ggplot2::aes(x = .data$GeneRatio, y = .data$Description,
                                                       size = .data$Count, colour = .data$pvalue)) +
                ggplot2::geom_point() +
                ggplot2::labs(title = "KEGG pathway enrichment",
                              subtitle = "super-pathways (map01100/map01110) excluded",
                              x = "Metabolite ratio", y = NULL, colour = "p value", size = "Count") +
                ggplot2::theme_bw()
              if (deg_save_ggplot(dot, file.path(runDir, "p07_kegg_dotplot.png"), 7.5, 6, "kegg")) {
                add_plot("p07_kegg_dotplot", "KEGG enrichment dotplot")
              }
            } else {
              warnings <- c(warnings, "KEGG 富集只命中超级通路（map01100/map01110），dotplot 未生成。")
            }
            keggResult <- result
            keggMeta <- list(
              nSignificantNames = nSigNames,
              nMappedCpds = nMapped,
              nTerms = nrow(result),
              nSuperTerms = sum(result$super_pathway),
              universeSize = length(universe)
            )
          } else {
            warnings <- c(warnings, "KEGG 富集没有命中任何通路。")
          }
        }
      }
    }
  } else {
    emit_log("info", "no KEGG library: enrichment skipped")
  }


  emit_progress("done", 100, "finished")
  emit_result(list(
    numeratorGroup = numeratorGroup,
    denominatorGroup = denominatorGroup,
    nFeatures = nrow(deTable),
    nSamples = length(keepSamples),
    nUp = nUp,
    nDown = nDown,
    nSig = nUp + nDown,
    pThreshold = pThreshold,
    log2fcThreshold = log2fcThreshold,
    logfcMethod = logfcMethod,
    nRatioFallback = if (identical(logfcMethod, "ratio")) as.integer(nNonFinite) else 0L,
    log2fcRange = as.list(round(range(log2fc), 3)),
    pca = pcaSummary,
    classSummary = classSummary,
    keggTerms = if (is.null(keggResult)) 0L else nrow(keggResult),
    kegg = if (exists("keggMeta") && !is.null(keggMeta)) keggMeta else NULL,
    plots = plots,
    warnings = as.list(warnings),
    files = list(
      table = "metab_de.csv",
      kegg = if (is.null(keggResult)) NA_character_ else "kegg_result.csv"
    )
  ))
})
