# =============================================================================
# r/pathway/run_pathview.R —— KEGG 通路图（pathview）渲染
#
# ## 输入（params）
#   species        "hsa" / "mmu" / "osa" / 任意 KEGG 物种代码
#   pathwayId      "00010"（不带物种前缀）
#   genes          [{id, value}]   可空；geneIdType = "entrez" | "symbol"
#                  symbol 只支持 hsa / mmu（走 org.Hs.eg.db / org.Mm.eg.db）；
#                  水稻 osa 没有 Windows 版 org.Os.eg.db → 直接报 E_PATHVIEW_UNSUPPORTED_ID_TYPE
#   metabolites    [{id, value}]   可空；cpdIdType = "kegg" | "name"
#   keggDir        本地底图目录（**必须传**，见下）
#   low / high     颜色范围；不传取数据的 min/max
#   cpdNamesPath   化合物名称表（resources/pathview/cpd_names.tsv）
#   （不再需要 genesPath：KEGG 的 list/<org> 端点已改版，第 2 列是 CDS/ncRNA 而不是 symbol，
#     抓下来的表会把 4 万个基因全映射成 "CDS" —— 那个 bug 是静默的，出图能上色但全是错的。见下）
#
# ## 为什么 kegg.dir 必须显式传
#
# pathview 的默认 kegg.dir 是 `file.path(getwd(), "kegg")`，而我们的进程 cwd 就是 runDir。
# 不传的话它会在结果目录里建 kegg/ 并往里写 XML/PNG —— 结果目录混入中间产物，
# 导出"整个结果夹"时会把 100 KB 的底图一起给客户。
#
# ## 离线策略（主进程负责选目录，这里只管用）
#
#   主进程把 userData 缓存目录传给 keggDir，并在**调用前**已把可用的 xml/png 复制进去：
#     userData/pathview-cache/<species>/<id>.{xml,png}   ← 可写，优先
#     resources/pathview-cache/<species>/<id>.{xml,png}  ← 内置，只读
#   两者都没有时 pathview 会尝试联网下载 —— 离线环境下会失败，
#   那种情况必须给**人能看懂**的错误（E_PATHWAY_OFFLINE），不是 R 的原始报错。
#
# ## 映射率为 0 必须报错，不能出白图
#
# 客户最容易被"看起来成功但什么也没画上"坑到。所以：
#   · 基因层/化合物层**分别**统计映射率；
#   · 全部为 0 → E_PATHWAY_NO_MAPPING（exit 15），把没映射上的 ID 列出来；
#   · 部分为 0 → 照常出图 + warnings 里写清哪些没映射上。
# =============================================================================

.deg_root <- Sys.getenv("DEG_R_ROOT", unset = "")
if (!nzchar(.deg_root)) {
  .deg_args <- commandArgs(trailingOnly = FALSE)
  .deg_file <- sub("^--file=", "", grep("^--file=", .deg_args, value = TRUE))
  .deg_root <- dirname(dirname(normalizePath(.deg_file, mustWork = FALSE)))
}
source(file.path(.deg_root, "common", "loader.R"))

deg_main("pathway/run_pathview.R", function(ctx) {
  deg_ensure_pkgs(c("pathview", "jsonlite"))
  # ★ 必须 `library(pathview)`，不能只用 `pathview::pathview`。
  #   pathview 内部第一行是 `data(bods)`（物种↔注释包对照表），而 `data()` 默认只在
  #   **已 attach** 的包里找 —— 只用 `::` 时命名空间加载了但没 attach，
  #   于是 bods 找不到，报的却是 "object 'bods' not found"（看不出跟 attach 有关）。
  suppressPackageStartupMessages(library(pathview))

  runDir <- ctx$runDir
  species <- as.character(deg_param_required(ctx, "species"))
  pathwayId <- gsub("^[a-z]{3}", "", as.character(deg_param_required(ctx, "pathwayId")))
  species <- if (grepl("[a-z]{3}", species)) sub("^([a-z]{3}).*", "\\1", species) else species
  fullId <- paste0(species, pathwayId)

  keggDir <- as.character(deg_param_required(ctx, "keggDir"))
  genes <- deg_param(ctx, "genes", list())
  metabolites <- deg_param(ctx, "metabolites", list())
  geneIdType <- as.character(deg_param(ctx, "geneIdType", "entrez"))
  cpdIdType <- as.character(deg_param(ctx, "cpdIdType", "kegg"))
  low <- deg_param(ctx, "low", NULL)
  high <- deg_param(ctx, "high", NULL)
  cpdNamesPath <- as.character(deg_param(ctx, "cpdNamesPath", ""))
  genesPath <- as.character(deg_param(ctx, "genesPath", ""))

  warnings <- character(0)
  mapping <- list()      # 每行：原始 ID / 映射到的 ID / 是否成功 / 数值 / 类型
  add_row <- function(kind, input, mapped, ok, value) {
    mapping[[length(mapping) + 1]] <<- list(
      type = kind, input = as.character(input), mapped = as.character(mapped),
      ok = isTRUE(ok), value = as.numeric(value)
    )
  }
  as_pairs <- function(value) {
    if (is.null(value) || length(value) == 0) return(list(id = character(0), value = numeric(0)))
    # jsonlite 默认 simplifyVector=TRUE：`[{id,value}]` 会变成 list(id = c(...), value = c(...))
    if (is.list(value) && all(c("id", "value") %in% names(value))) {
      return(list(id = as.character(value$id), value = as.numeric(value$value)))
    }
    # 未简化的逐项 list
    if (is.list(value) && is.list(value[[1]])) {
      ids <- vapply(value, function(item) as.character(item$id %||% ""), character(1))
      vals <- vapply(value, function(item) as.numeric(item$value %||% 1), numeric(1))
      return(list(id = ids, value = vals))
    }
    # 命名向量
    list(id = names(value), value = as.numeric(value))
  }
  `%||%` <- function(a, b) if (is.null(a) || length(a) == 0 || is.na(a[1])) b else a

  # ---- 1. 基因：symbol → entrez ------------------------------------------
  genePairs <- as_pairs(genes)
  geneMap <- stats::setNames(genePairs$value, genePairs$id)
  if (length(geneMap) > 0 && identical(geneIdType, "symbol")) {
    # ★ symbol → entrez 必须走 org.*.eg.db，**不要**自己抓 rest.kegg.jp/list/<org>：
    #   那个端点已改版，现在返回 4 列（含位置与特征类型 CDS/ncRNA），**没有基因符号**。
    #   按第 2 列取 symbol 会得到几万个 "CDS" —— 用户输入什么符号都映射不上，
    #   而万一真输入 "CDS" 会被静默当成一个基因上色（错得无声无息）。
    orgDb <- switch(species,
      hsa = "org.Hs.eg.db",
      mmu = "org.Mm.eg.db",
      NULL
    )
    if (is.null(orgDb) || !requireNamespace(orgDb, quietly = TRUE)) {
      deg_stop(
        "E_PATHVIEW_UNSUPPORTED_ID_TYPE",
        paste0("gene symbol input is not supported for species '", species, "'"),
        detail = if (identical(species, "osa"))
          "水稻暂不支持基因符号输入（没有 Windows 版 org.Os.eg.db），请用 KEGG 基因号（纯数字）。"
        else
          paste0("物种 ", species, " 没有可用的 OrgDb 注释包，请用 Entrez ID（纯数字）输入。"),
        status = 17L
      )
    }
    keys <- names(geneMap)
    # ★ 用 getExportedValue 取包里的 OrgDb 对象：`get("org.Hs.eg.db")` 在只 requireNamespace
    #   （没 attach）时取不到对象，select 会静默返回空 → 全部 symbol 都被判"映射不上"（踩过）。
    orgObject <- tryCatch(getExportedValue(orgDb, orgDb), error = function(e) NULL)
    annotation <- if (is.null(orgObject)) NULL else tryCatch(
      suppressMessages(AnnotationDbi::select(orgObject, keys = keys, columns = "ENTREZID", keytype = "SYMBOL")),
      error = function(e) NULL
    )
    map <- if (is.null(annotation)) character(0) else stats::setNames(as.character(annotation$ENTREZID), annotation$SYMBOL)
    converted <- unname(map[names(geneMap)])
    keep <- !is.na(converted) & nzchar(converted)
    unmapped <- names(geneMap)[!keep]
    if (length(unmapped) > 0) {
      warnings <- c(warnings, paste0(
        length(unmapped), " 个基因符号无法映射到 Entrez（未出现在图上）：",
        paste(utils::head(unmapped, 10), collapse = "、"),
        if (length(unmapped) > 10) " 等" else ""))
    }
    for (i in seq_along(geneMap)) {
      add_row("gene", names(geneMap)[i], if (keep[i]) converted[i] else NA, keep[i], geneMap[i])
    }
    geneMap <- stats::setNames(geneMap[keep], converted[keep])
  } else {
    # ★ 即使 id 类型写的是 entrez，也要**校验格式**：用户粘进来的常常是基因名（TP53）
    #   或 Ensembl（ENSG00000141510），直接当 entrez 传给 pathview 会"成功出图"，
    #   但一个框都不会上色 —— 这正是"看起来成功、其实什么都没画"的典型。
    valid <- grepl("^[0-9]+$", names(geneMap))
    for (i in seq_along(geneMap)) {
      add_row("gene", names(geneMap)[i], if (valid[i]) names(geneMap)[i] else NA, valid[i], geneMap[i])
    }
    if (any(!valid)) {
      warnings <- c(warnings, paste0(
        sum(!valid), " 个基因 ID 不是 entrez 数字格式（未出现在图上）：",
        paste(utils::head(names(geneMap)[!valid], 10), collapse = "、")))
    }
    geneMap <- geneMap[valid]
  }

  # ---- 2. 化合物：名称 → C 号 -------------------------------------------
  cpdPairs <- as_pairs(metabolites)
  cpdMap <- stats::setNames(cpdPairs$value, cpdPairs$id)
  if (length(cpdMap) > 0 && identical(cpdIdType, "name")) {
    namesTable <- NULL
    if (nzchar(cpdNamesPath) && file.exists(cpdNamesPath)) {
      raw <- utils::read.delim(cpdNamesPath, header = FALSE, quote = "", stringsAsFactors = FALSE)
      # 每行 C00031 \t H2O; Water —— 名称可能带同义词，用 `;` 切开都登记
      ids <- raw[[1]]
      entries <- strsplit(raw[[2]], ";", fixed = TRUE)
      first <- trimws(vapply(entries, function(x) x[1], character(1)))
      lookup <- stats::setNames(ids, tolower(first))
      for (i in seq_along(entries)) {
        for (alias in trimws(entries[[i]])) {
          key <- tolower(alias)
          if (nzchar(key) && is.na(lookup[key])) lookup[key] <- ids[i]
        }
      }
      namesTable <- lookup
    }
    converted <- if (is.null(namesTable)) rep(NA_character_, length(cpdMap)) else unname(namesTable[tolower(names(cpdMap))])
    keep <- !is.na(converted) & nzchar(converted)
    unmapped <- names(cpdMap)[!keep]
    if (length(unmapped) > 0) {
      warnings <- c(warnings, paste0(
        length(unmapped), " 个代谢物名称无法匹配 KEGG 化合物（未出现在图上）：",
        paste(utils::head(unmapped, 10), collapse = "、"),
        if (length(unmapped) > 10) " 等" else ""))
    }
    for (i in seq_along(cpdMap)) add_row("cpd", names(cpdMap)[i], if (keep[i]) converted[i] else NA, keep[i], cpdMap[i])
    cpdMap <- stats::setNames(cpdMap[keep], converted[keep])
  } else {
    # 同上：KEGG 化合物号必须是 C 开头 + 5 位数字，否则静默不上色
    valid <- grepl("^C[0-9]{5}$", names(cpdMap), ignore.case = TRUE)
    for (i in seq_along(cpdMap)) {
      add_row("cpd", names(cpdMap)[i], if (valid[i]) toupper(names(cpdMap)[i]) else NA, valid[i], cpdMap[i])
    }
    if (any(!valid)) {
      warnings <- c(warnings, paste0(
        sum(!valid), " 个代谢物不是 KEGG C 号（未出现在图上）：",
        paste(utils::head(names(cpdMap)[!valid], 10), collapse = "、")))
    }
    cpdMap <- stats::setNames(cpdMap[valid], toupper(names(cpdMap)[valid]))
  }

  # ---- 3. 映射率为 0 直接报错（不出白图）--------------------------------
  nGeneIn <- sum(vapply(mapping, function(row) identical(row$type, "gene"), logical(1)))
  nCpdIn <- sum(vapply(mapping, function(row) identical(row$type, "cpd"), logical(1)))
  if (length(geneMap) == 0 && length(cpdMap) == 0) {
    deg_stop("E_PATHWAY_NO_MAPPING",
             paste0("no gene or metabolite could be mapped to ", fullId),
             detail = paste0("genes=", nGeneIn, ", metabolites=", nCpdIn,
                             " (检查 ID 类型：基因需要 entrez/symbol，化合物需要 C 号或 KEGG 化合物名)"),
             status = 15L)
  }

  # ---- 4. 底图是否就位（决定是否需要联网）--------------------------------
  hasXml <- file.exists(file.path(keggDir, paste0(fullId, ".xml")))
  hasPng <- file.exists(file.path(keggDir, paste0(fullId, ".png")))
  allowDownload <- isTRUE(deg_param(ctx, "allowDownload", TRUE))
  imageSource <- if (hasXml && hasPng) "local" else "download"
  emit_log("info", paste0("pathway ", fullId, " image source: ", imageSource))
  if (imageSource == "download" && !allowDownload) {
    # 用户/环境显式禁用联网时，不要等 pathview 抛 R 原始错误
    deg_stop(
      "E_PATHWAY_OFFLINE",
      paste0("pathway image for ", fullId, " is not bundled, and downloading is disabled"),
      detail = "当前设置为离线模式，而这张通路底图既不在内置清单也不在本地缓存里。",
      status = 16L
    )
  }

  # ---- 5. 出图 -----------------------------------------------------------
  emit_progress("render", 30, "rendering pathway")
  outSuffix <- "deg"
  # ★ 用 do.call 拼参数，**不要**写 `low = NULL, high = NULL`。
  #   pathview 内部对 low/high 会 `names(low) <- c("gene","cpd")`，
  #   传 NULL 进去就报 "'names' attribute [2] must be the same length as the vector [0]"
  #   —— 这句报错完全看不出跟颜色有关（踩过）。
  callArgs <- list(
    gene.data = if (length(geneMap) > 0) geneMap else NULL,
    cpd.data = if (length(cpdMap) > 0) cpdMap else NULL,
    pathway.id = pathwayId,
    species = species,
    gene.idtype = if (identical(geneIdType, "symbol")) "entrez" else geneIdType,
    kegg.dir = keggDir,
    out.suffix = outSuffix,
    same.layer = FALSE,
    plot.col.key = TRUE
  )
  if (!is.null(low) && is.finite(as.numeric(low))) callArgs$low <- list(gene = as.numeric(low), cpd = as.numeric(low))
  if (!is.null(high) && is.finite(as.numeric(high))) callArgs$high <- list(gene = as.numeric(high), cpd = as.numeric(high))
  result <- tryCatch(do.call(pathview::pathview, callArgs), error = function(e) e)
  if (inherits(result, "error")) {
    message <- conditionMessage(result)
    # ★ 离线/无底图：给一句人话，不要把 R 的原始报错抛给用户
    if (grepl("cannot open URL|Could not resolve|internet|download|HTTP status|status was", message, ignore.case = TRUE)) {
      deg_stop(
        "E_PATHWAY_OFFLINE",
        paste0("pathway image for ", fullId, " is not bundled and KEGG is unreachable"),
        detail = paste0("内置与本地缓存都没有这张底图，当前网络也访问不了 KEGG。原始错误：", message),
        status = 16L
      )
    }
    deg_stop("E_R_GENERIC", paste0("pathview failed: ", message), status = 4L)
  }

  produced <- list.files(runDir, pattern = paste0(fullId, ".*", outSuffix, "\\.png$"), full.names = FALSE)
  if (length(produced) == 0) {
    deg_stop("E_PATHWAY_NO_MAPPING",
             paste0("pathview produced no image for ", fullId),
             detail = "多数情况是所有 ID 都没能匹配到通路节点。",
             status = 15L)
  }
  # 统一改名成 pathview.png，界面/导出不用关心 pathview 的命名规则
  target <- file.path(runDir, "pathview.png")
  if (file.exists(target)) file.remove(target)
  file.rename(file.path(runDir, produced[1]), target)

  # 映射表
  mapFrame <- data.frame(
    type = vapply(mapping, function(row) row$type, character(1)),
    input = vapply(mapping, function(row) row$input, character(1)),
    mapped = vapply(mapping, function(row) if (is.na(row$mapped)) "" else row$mapped, character(1)),
    ok = vapply(mapping, function(row) isTRUE(row$ok), logical(1)),
    value = vapply(mapping, function(row) as.numeric(row$value), numeric(1)),
    stringsAsFactors = FALSE
  )
  if (nrow(mapFrame) > 0) deg_write_csv(mapFrame, file.path(runDir, "mapping.csv"))

  emit_progress("done", 100, "finished")
  emit_result(list(
    pathwayId = fullId,
    species = species,
    imageSource = imageSource,
    nGenesIn = nGeneIn,
    nGenesMapped = length(geneMap),
    nMetabolitesIn = nCpdIn,
    nMetabolitesMapped = length(cpdMap),
    plots = list(list(id = "pathview", caption = fullId, file = "pathview.png")),
    warnings = as.list(warnings)
  ))
})
