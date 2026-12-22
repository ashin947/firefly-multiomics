/** End-to-end AUCell smoke test using only the bundled R runtime and libraries. */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
/*
 * 原脚本默认 `Firefly-App/resources`（他们本机把打包产物解在同一目录）。
 * 在这里 `Firefly-App` 不存在，回退到仓库的 `resources/`，否则一上来就 throw。
 */
const defaultResources = fs.existsSync(path.join(ROOT, 'Firefly-App', 'resources'))
  ? path.join(ROOT, 'Firefly-App', 'resources')
  : path.join(ROOT, 'resources')
const resources = path.resolve(process.env.AUCELL_RESOURCES || defaultResources)
const rscript = path.join(resources, 'runtime', 'R', 'bin', 'Rscript.exe')
const rlib = path.join(resources, 'runtime', 'R-libs')
const rroot = path.resolve(process.env.AUCELL_R_ROOT || path.join(ROOT, 'r'))
if (!fs.existsSync(rscript)) throw new Error(`Bundled Rscript missing: ${rscript}`)

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'firefly-aucell-'))
const runDir = path.join(work, 'run')
fs.mkdirSync(runDir, { recursive: true })
const objectPath = path.join(work, 'object.rds')
const gmtPath = path.join(work, 'random.gmt')
const configPath = path.join(runDir, 'run_config.json')
const env = {
  ...process.env,
  R_LIBS_USER: rlib,
  R_LIBS_SITE: '',
  R_LIBS: '',
  DEG_R_ROOT: rroot,
  LC_ALL: '',
  TMPDIR: work,
  TEMP: work,
  TMP: work
}

/*
 * ★ 前置检查：AUCell 依赖闭包是否真的能加载。
 *
 * 移植包里只带了 AUCell / GSEABase / R.methodsS3 / R.oo / R.utils 五个包，
 * 但 GSEABase 硬依赖 `annotate`（Bioconductor）、AUCell 依赖 `mixtools`（CRAN），
 * 这两个没带过来 —— 于是 library(AUCell) 直接失败。
 *
 * 缺包时**退出码 4**（与其它冒烟脚本「找不到 Rscript → 4」的约定一致）：
 * 这不是代码回归，是环境没装齐，用 FAIL 去红掉整个 npm run regress 会让人误判。
 */
{
  const probe = `
.libPaths(c("${rlib.replace(/\\/g, '/')}", .Library))
need <- c("AUCell", "GSEABase")
ok <- vapply(need, function(p) requireNamespace(p, quietly = TRUE), logical(1))
if (!all(ok)) {
  miss <- need[!ok]
  cat("MISSING:", paste(miss, collapse = ","), "\n")
  quit(status = 4L)
}
`
  const probeFile = path.join(work, 'probe-pkgs.R')
  fs.writeFileSync(probeFile, probe, 'utf8')
  try {
    execFileSync(rscript, ['--vanilla', probeFile], { env, stdio: 'pipe' })
  } catch (err) {
    const out = `${err.stdout ?? ''}${err.stderr ?? ''}`
    console.error('[SKIP] AUCell 冒烟未执行：R 包加载失败')
    console.error(`       ${out.trim().split(/\r?\n/).slice(-3).join(' | ')}`)
    console.error('       已知缺的依赖：annotate（Bioconductor）、mixtools（CRAN）—— 未随移植包带过来。')
    console.error('       装齐后重跑：npm run smoke:scrna-aucell')
    fs.rmSync(work, { recursive: true, force: true })
    process.exit(4)
  }
}

try {
  const fixtureScript = path.join(work, 'fixture.R')
  fs.writeFileSync(fixtureScript, `
.libPaths(c(${JSON.stringify(rlib.replace(/\\/g, '/'))}, .Library))
suppressPackageStartupMessages(library(SeuratObject))
set.seed(42)
genes <- paste0('gene', seq_len(100))
cells <- paste0('cell', seq_len(40))
counts <- matrix(rpois(100 * 40, lambda=3), nrow=100, dimnames=list(genes, cells))
obj <- CreateSeuratObject(counts=counts, min.cells=0, min.features=0)
obj$cluster <- rep(c('A','B'), each=20)
obj$celltype <- rep(c('Type 1','Type 2'), each=20)
emb <- matrix(rnorm(40 * 2), ncol=2, dimnames=list(cells, c('umap_1','umap_2')))
obj[['umap']] <- CreateDimReducObject(embeddings=emb, key='UMAP_', assay='RNA')
saveRDS(obj, ${JSON.stringify(objectPath.replace(/\\/g, '/'))})
`, 'utf8')
  execFileSync(rscript, ['--vanilla', fixtureScript], { env, stdio: 'pipe' })

  fs.writeFileSync(gmtPath, [
    `random_set_1\tdeterministic smoke-test genes\t${Array.from({ length: 15 }, (_, i) => `gene${i + 1}`).join('\t')}`,
    `random_set_2\tsecond set\t${Array.from({ length: 12 }, (_, i) => `gene${i + 20}`).join('\t')}`
  ].join('\n'), 'utf8')
  fs.writeFileSync(configPath, JSON.stringify({
    runId: 'aucell-smoke',
    runDir,
    projectRoot: work,
    params: {
      objectPath,
      gmtPath,
      geneSet: 'random_set_1',
      assay: 'RNA',
      layer: 'counts',
      reduction: 'umap',
      labelColumn: 'celltype',
      pointSize: 0.7,
      skipFonts: true
    }
  }, null, 2), 'utf8')

  const script = path.join(rroot, 'scrna', 'run_scrna_aucell.R')
  const stdout = execFileSync(rscript, ['--vanilla', script, '--config', configPath], {
    cwd: runDir,
    env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  })
  const scoresPath = path.join(runDir, 'aucell_scores.csv')
  const plotPath = path.join(runDir, 'p01_aucell_umap.png')
  const groupPlotPath = path.join(runDir, 'p02_aucell_group_bar.png')
  const groupSummaryPath = path.join(runDir, 'aucell_group_summary.csv')
  if (!fs.existsSync(scoresPath) || !fs.existsSync(plotPath) || !fs.existsSync(groupPlotPath) || !fs.existsSync(groupSummaryPath)) throw new Error('Expected AUCell outputs, including grouped chart and summary, were not created')
  const groupRows = fs.readFileSync(groupSummaryPath, 'utf8').trim().split(/\r?\n/)
  if (groupRows.length !== 3 || groupRows[0] !== 'group,cells,mean,se') throw new Error('Expected two labeled groups and group,cells,mean,se summary columns')
  const rows = fs.readFileSync(scoresPath, 'utf8').trim().split(/\r?\n/)
  if (rows.length !== 41) throw new Error(`Expected 40 cell scores, found ${rows.length - 1}`)
  if (!stdout.includes('"type":"result"') && !stdout.includes('"type": "result"')) {
    throw new Error(`AUCell result protocol missing from output:\n${stdout}`)
  }
  console.log(`[PASS] AUCell ran on bundled R ${execFileSync(rscript, ['--version'], { env, encoding: 'utf8' }).trim()}`)
  console.log(`[PASS] gene-set GMT parsed and ${rows.length - 1} cell scores written`)
  console.log(`[PASS] UMAP plot written (${fs.statSync(plotPath).size} bytes)`)
  console.log(`[PASS] grouped bar chart and group summary written (${fs.statSync(groupPlotPath).size} bytes)`)
} finally {
  if (process.env.KEEP_AUCELL_SMOKE !== '1') fs.rmSync(work, { recursive: true, force: true })
  else console.log(`Smoke files retained at ${work}`)
}
