# =============================================================================
# r/probe/check_packages.R —— 指定 R 包的**可加载性 + 缺失依赖链**自检
#
# 为什么需要它（2026-11 移植 firefly 成果时踩到）：
#   移植包把 AUCell / GSEABase / R.utils / R.oo / R.methodsS3 拷进了 R-libs，
#   但 GSEABase 的 **Depends** 里有 annotate（Bioconductor），没带过来。
#   于是 library(AUCell) 报 "there is no package called 'annotate'" ——
#   127 个依赖只缺 1 个，靠人肉看 DESCRIPTION 根本发现不了。
#   更糟的是：没有任何地方检查过「拷进来的包能不能用」，一直等到用户点按钮才炸。
#
# 入参（run_config.json 的 params）：
#   packages : character()  要检查的包名（空 = 只查 libs 目录里的全部包）
#   libsDir  : "resources/runtime/R-libs"（也要一并扫）
#
# 出参（result.summary）：
#   libPaths[]        实际生效的库路径（诊断用：确认 R-libs 排在第一位）
#   checked[]         每个包：{ package, ok, version, missingDeps[], rootMissing[], error }
#                     missingDeps = 递归解析出的全部加载不了的依赖（含「装了但坏的」症状）
#                     rootMissing = 其中「根本没装」的（界面只需要这一个去提示用户）
#   okAll             全部可加载 → TRUE
#
# ★ 判定用 `requireNamespace(pkg, lib.loc=...)` **实测加载**，不看目录存不存在：
#   目录在、DLL 与 R 版本不匹配时照样失败（编译到 4.3.1 的包在 4.3.2 上通常没事，
#   但跨 minor 版本就会炸）。只看目录 = 自欺欺人。
#
# ★ 缺依赖的解析：递归读 DESCRIPTION 的 Depends / Imports / LinkingTo，
#   把「装了但加载不了」的和「根本没装」的都算进去。R 的 base/recommended 包
#   一律跳过（它们永远在）。
#
# 退出码：全部可加载 0 / 有缺失 4（不是 1：这是「环境不完整」，不是脚本出错）
# =============================================================================

.deg_root <- Sys.getenv("DEG_R_ROOT", unset = "")
if (!nzchar(.deg_root)) {
  .deg_args <- commandArgs(trailingOnly = FALSE)
  .deg_file <- sub("^--file=", "", grep("^--file=", .deg_args, value = TRUE))
  .deg_root <- dirname(dirname(normalizePath(.deg_file, mustWork = FALSE)))
}
source(file.path(.deg_root, "common", "loader.R"))

deg_main("probe/check_packages.R", function(ctx) {
  packages <- as.character(deg_param(ctx, "packages", character(0)))
  libsDir <- as.character(deg_param(ctx, "libsDir", ""))
  if (!is.null(libsDir) && length(libsDir) == 1 && nzchar(libsDir) && dir.exists(libsDir)) {
    onDisk <- list.dirs(libsDir, recursive = FALSE, full.names = FALSE)
    # 只算真正装好的包目录（含 DESCRIPTION）
    onDisk <- onDisk[file.exists(file.path(libsDir, onDisk, "DESCRIPTION"))]
    packages <- unique(c(packages, onDisk))
  }
  packages <- packages[!is.na(packages) & nzchar(packages)]
  if (length(packages) == 0) {
    emit_result(list(libPaths = .libPaths(), checked = list(), okAll = TRUE))
    return(invisible(NULL))
  }

  # R 自带的包（base + recommended）永远可用，不参与缺失判定
  basePkgs <- rownames(installed.packages(priority = c("base", "recommended")))

  # 单个包能否真的加载
  canLoad <- function(pkg) {
    isTRUE(suppressWarnings(suppressMessages(
      requireNamespace(pkg, quietly = TRUE)
    )))
  }

  # 递归收集某个包声明的依赖（Depends / Imports / LinkingTo）。返回「加载不了的」。
  missingDepsOf <- function(pkg, seen = character(0)) {
    if (pkg %in% seen) return(character(0))
    seen <- c(seen, pkg)
    desc <- suppressWarnings(tryCatch(
      utils::packageDescription(pkg),
      error = function(e) NA
    ))
    if (length(desc) == 1 && is.na(desc)) return(character(0))
    fields <- c("Depends", "Imports", "LinkingTo")
    declared <- unlist(lapply(fields, function(f) {
      value <- desc[[f]]
      if (is.null(value) || is.na(value)) return(character(0))
      # "R (>= 4.0), methods, Biobase (>= 2.17.8)" → 去掉版本约束与 R 本身
      parts <- trimws(unlist(strsplit(value, ",")))
      parts <- sub("\\s*\\(.*\\)$", "", parts)
      parts[nzchar(parts)]
    }), use.names = FALSE)
    declared <- setdiff(unique(declared), c("R", basePkgs))

    missing <- character(0)
    for (dep in declared) {
      if (!canLoad(dep)) {
        missing <- c(missing, dep)
        # 依赖的依赖也要点名：只报第一层的话，用户装完 annotate 又缺下一个
        missing <- c(missing, missingDepsOf(dep, seen))
      } else {
        missing <- c(missing, missingDepsOf(dep, seen))
      }
    }
    unique(missing)
  }

  total <- length(packages)
  checked <- vector("list", total)
  for (i in seq_along(packages)) {
    pkg <- packages[[i]]
    emit_progress("test", 10 + 80 * i / total, paste0("checking ", pkg))
    ok <- canLoad(pkg)
    version <- NULL
    error <- NULL
    missing <- character(0)
    if (ok) {
      version <- tryCatch(as.character(utils::packageVersion(pkg)), error = function(e) NULL)
    } else {
      # 抓真实报错（"there is no package called 'annotate'" 这种）
      error <- tryCatch({
        suppressWarnings(suppressMessages(loadNamespace(pkg)))
        NULL
      }, error = function(e) conditionMessage(e))
      missing <- tryCatch(missingDepsOf(pkg), error = function(e) character(0))
    }
    # 根因 = 「根本没装」的那些依赖。missingDeps 里混着两种：
    #   · 没装（annotate）—— 用户要装的就是它；
    #   · 装了但因为它而加载不了（GSEABase）—— 症状，不该让用户去重装。
    # 界面文案只报根因，否则会出现「缺 AUCell、GSEABase、annotate」这种误导。
    rootMissing <- character(0)
    if (!ok) {
      rootMissing <- missing[vapply(missing, function(dep) {
        length(find.package(dep, quiet = TRUE)) == 0
      }, logical(1))]
    }
    checked[[i]] <- list(
      package = pkg,
      ok = ok,
      version = if (is.null(version)) NA_character_ else version,
      missingDeps = as.list(missing),
      rootMissing = as.list(rootMissing),
      error = if (is.null(error)) NA_character_ else error
    )
  }

  okAll <- all(vapply(checked, function(x) isTRUE(x$ok), logical(1)))
  emit_result(list(libPaths = as.list(.libPaths()), checked = checked, okAll = okAll))
  if (!okAll) quit(save = "no", status = 4L)
})
