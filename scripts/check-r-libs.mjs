#!/usr/bin/env node
/**
 * 随包 R 包库的**依赖完整性自检**（`npm run check:r-libs`）。
 *
 * ## 这个脚本要解决的不是「某个包缺了」，而是「没有任何地方检查过它缺」
 *
 * 2026-11 从 firefly 那台机器移植成果时：AUCell / GSEABase / R.utils / R.oo /
 * R.methodsS3 五个包被拷进 `resources/runtime/R-libs`，看起来齐了。
 * 实际上 GSEABase 的 **Depends** 里有 `annotate`（只在 Bioconductor 有），没带过来 ——
 * 于是 `library(AUCell)` 直接失败，而**没有任何一处构建或测试会发现这件事**，
 * 一直到用户点「运行 AUCell」才炸，报的还是 `E_R_PKG_MISSING`（看不出缺哪个）。
 *
 * 递归解析后知道：AUCell 的依赖链共 127 个包，只缺 annotate 这一个。
 * 这种「127 缺 1」靠人肉看 DESCRIPTION 是发现不了的，必须机器扫。
 *
 * ## 判定方式：实测加载，不看目录
 *
 * `requireNamespace(pkg, quietly = TRUE)` 真的走一遍 namespace 加载。
 * 目录存在但 DLL 与 R 版本不匹配（跨 minor 版本编译）时目录检查会放过，
 * 实测加载会失败 —— 后者才是用户会遇到的情况。
 *
 * 逻辑都在 `r/probe/check_packages.R`（同一份 R 代码也供界面探测调用，
 * 不在这里用 JS 再实现一遍依赖解析）。
 *
 * 用法：
 *   node scripts/check-r-libs.mjs
 *   DEG_RSCRIPT=<Rscript>            指定 R（默认 内置 → D:/R-4.3.2 → 系统）
 *   DEG_RLIBS=<dir>                  指定包库（默认 resources/runtime/R-libs）
 * 退出码：0 全部可加载 / 1 有缺失 / 4 找不到 Rscript
 */
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const R_LIBS = process.env.DEG_RLIBS || path.join(ROOT, 'resources', 'runtime', 'R-libs')
const MANIFEST = path.join(ROOT, 'resources', 'r-libs-manifest.json')

/**
 * 「功能包」：缺了会让某个功能整块不可用。
 *
 * 它们**不是硬失败**：CytoTRACE 全平台都没有 Windows 二进制（要源码编译），
 * 拿它红掉构建只会让人习惯性忽略这个检查。硬失败留给「明明拷进来了却加载不了」。
 */
const FEATURE_PACKAGES = ['AUCell', 'GSEABase', 'CytoTRACE']

function findRscript() {
  if (process.env.DEG_RSCRIPT) return process.env.DEG_RSCRIPT
  const bundled = path.join(ROOT, 'resources', 'runtime', 'R', 'bin', 'Rscript.exe')
  if (fs.existsSync(bundled)) return bundled
  const candidates =
    process.platform === 'win32'
      ? ['D:/R-4.3.2/bin/x64/Rscript.exe', 'C:/Program Files/R/R-4.3.2/bin/Rscript.exe']
      : ['/usr/bin/Rscript', '/usr/local/bin/Rscript']
  return candidates.find((c) => fs.existsSync(c)) ?? ''
}

/**
 * `--allow <pkg>`：把「已知缺失、暂不可修」的依赖排除出硬失败（会以 ⚠️ 显示）。
 *
 * 为什么需要：annotate 只在 Bioconductor，而当前网络到不了 Bioconductor 镜像。
 * 没有这个开关，`npm run regress` 会天天红一条与代码无关的项，人就会开始无视它。
 * **但它必须带在命令行里、看得见** —— 不允许写进脚本默认值里悄悄生效。
 */
const allowIdx = process.argv.indexOf('--allow')
const allowed = allowIdx >= 0
  ? process.argv.slice(allowIdx + 1).filter((a) => !a.startsWith('--')).flatMap((a) => a.split(','))
  : []
if (allowed.length > 0) console.log(`[允许缺失] ${allowed.join('、')}（仅警告，不红构建；修好后请去掉 --allow）\n`)

const rscript = findRscript()
if (!rscript) {
  console.error('找不到 Rscript：请设 DEG_RSCRIPT，或确认 resources/runtime/R 存在')
  process.exit(4)
}

/** 包库里实际装好的包（有 DESCRIPTION 的目录） */
const inLibs = fs.existsSync(R_LIBS)
  ? fs
      .readdirSync(R_LIBS, { withFileTypes: true })
      .filter((e) => e.isDirectory() && fs.existsSync(path.join(R_LIBS, e.name, 'DESCRIPTION')))
      .map((e) => e.name)
  : []

/** 清单里声明过的包（含 required=false 的，它们对应「某个功能」） */
let manifestPkgs = []
let requiredPkgs = []
try {
  const parsed = JSON.parse(fs.readFileSync(MANIFEST, 'utf8')).packages ?? []
  manifestPkgs = parsed.map((p) => p.name)
  requiredPkgs = parsed.filter((p) => p.required === true).map((p) => p.name)
} catch {
  console.warn(`[warn] 读不到包清单 ${MANIFEST}，只检查包库目录`)
}

/**
 * 硬失败的三类（其余只报 ⚠️）：
 *   1. **包库里的包加载不了** —— 这条正是「拷进来了但缺依赖」的检测点；
 *   2. 清单里 `required: true` 的包加载不了；
 *   3. （功能包缺失只警告，见 FEATURE_PACKAGES）
 */
const hardFailSet = new Set([...inLibs, ...requiredPkgs])
const packages = [...new Set([...FEATURE_PACKAGES, ...manifestPkgs, ...inLibs])].sort()

const work = fs.mkdtempSync(path.join(ROOT, '.tmp', 'check-r-libs-'))
const configPath = path.join(work, 'run_config.json')
fs.writeFileSync(
  configPath,
  JSON.stringify(
    {
      runId: 'check-r-libs',
      runDir: work,
      projectRoot: ROOT,
      params: { packages, libsDir: R_LIBS, skipFonts: true }
    },
    null,
    2
  ),
  'utf8'
)

console.log(`Rscript  : ${rscript}`)
console.log(`包库     : ${R_LIBS}（${inLibs.length} 个包）`)
console.log(`待检查   : ${packages.length} 个（包库 + 关键功能包 + 清单）\n`)

let stdout = ''
let status = 0
try {
  stdout = execFileSync(
    rscript,
    ['--vanilla', path.join(ROOT, 'r', 'probe', 'check_packages.R'), '--config', 'run_config.json'],
    {
      cwd: work,
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024,
      env: {
        ...process.env,
        DEG_R_ROOT: path.join(ROOT, 'r'),
        DEG_RESOURCES_ROOT: path.join(ROOT, 'resources'),
        R_LIBS_USER: R_LIBS
      }
    }
  )
} catch (err) {
  stdout = `${err.stdout ?? ''}${err.stderr ?? ''}`
  status = err.status ?? 1
}

const resultLine = stdout.split('\n').find((line) => line.includes('"type":"result"'))
if (!resultLine) {
  console.error('自检脚本没有产出结果行 —— 它自己崩了。原始输出末尾：')
  console.error(stdout.slice(-1500))
  fs.rmSync(work, { recursive: true, force: true })
  process.exit(1)
}
const summary = JSON.parse(resultLine.replace(/^@@DEG@@ /, '')).summary

console.log(`生效的库路径（第一个必须是我们自己的 R-libs）：`)
for (const p of summary.libPaths ?? []) console.log(`  · ${p}`)
console.log('')

const checked = summary.checked ?? []
/**
 * 「已允许缺失」判定 —— 只看**根因**，不看症状。
 *
 * 例：AUCell 的 missingDeps = [GSEABase, annotate]。其中 GSEABase 是**装了但加载不了**
 * （症状），真正没装的是 annotate（根因）。所以：
 *   根因 = missingDeps 里「包库里根本没有」的那些。
 * 根因全在 allowlist 里 → 这条只是症状，警告即可；否则硬失败。
 */
const isAllowed = (item) => {
  if (allowed.includes(item.package)) return true
  const rootCauses = (item.missingDeps ?? []).filter((dep) => !inLibs.includes(dep))
  return rootCauses.length > 0 && rootCauses.every((dep) => allowed.includes(dep))
}
const failedHard = checked.filter((item) => !item.ok && hardFailSet.has(item.package) && !isAllowed(item))
const failedSoft = checked.filter((item) => !item.ok && !hardFailSet.has(item.package))

for (const item of checked) {
  if (!item.ok) continue
  const version = item.version ? ` ${item.version}` : ''
  console.log(`✅ ${item.package}${version}`)
}
if (failedHard.length > 0) {
  console.log('')
  for (const item of failedHard) {
    const roots = item.rootMissing ?? []
    const missing = roots.length > 0 ? `  根因（未安装）：${roots.join(', ')}` : item.missingDeps?.length ? `  缺依赖：${item.missingDeps.join(', ')}` : ''
    console.log(`❌ ${item.package}${missing}`)
    if (item.error) console.log(`     ${item.error}`)
  }
}
if (failedSoft.length > 0) {
  console.log('')
  for (const item of failedSoft) {
    // 功能包与「没打算装的物种库」都落在这里：报出来，但不红构建
    console.log(`⚠️  ${item.package}（未部署，不影响构建；对应功能会在界面上显示「暂不可用」）`)
    if (item.error) console.log(`     ${item.error}`)
  }
}

fs.rmSync(work, { recursive: true, force: true })

if (failedHard.length === 0) {
  console.log(`\n✅ 硬性检查通过：包库 ${inLibs.length} 个包 + 清单必需包全部能真实加载`)
  if (failedSoft.length > 0) console.log(`   （${failedSoft.length} 个可选包未部署，见上面的 ⚠️）`)
  process.exit(0)
}

console.log(`\n❌ ${failedHard.length} 个**必须可用**的包加载失败`)
console.log('修复方式：把缺失的依赖装进 resources/runtime/R-libs（或随包 R 的 library）后重跑本脚本。')
console.log('注意：只把目录拷过来不算数 —— 缺的下游依赖不会被一起拷过来，这个脚本就是用来发现这件事的。')
process.exit(1)
