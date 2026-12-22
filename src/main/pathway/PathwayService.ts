/**
 * KEGG 通路图（pathview）服务。
 *
 * ## 缓存三层（本模块最关键的工程约束）
 *
 *   1. `resources/pathview-cache/<species>/`  随包内置，**只读**（客户离线也能出核心通路）
 *   2. `userData/pathview-cache/<species>/`   可写缓存（联网下载过的落这里）
 *   3. 都没有 → pathview 自动联网下载（`allowDownload=false` 时直接报 E_PATHWAY_OFFLINE）
 *
 * 调 R 之前把「内置的」补进可写缓存，然后统一把这个可写目录作为 `kegg.dir` 传下去：
 *   · pathview 永远只往可写目录写，不会去动安装目录（Program Files 通常不可写）；
 *   · 下载过一次之后，同一台机器下次就是本地命中（离线可用）。
 *
 * ## 为什么要 allowDownload
 *
 * 客户内网机器可能连不上 KEGG，而 pathview 联网失败抛的是 R 原始错误（用户看不懂）。
 * 把「能否联网」做成显式参数，界面就能给「仅离线」选项，错误也能翻成人话。
 */
import fs from 'node:fs'
import path from 'node:path'
import { toAppError } from '@shared/errors'
import type {
  PathwayMappingRow,
  PathwayRequest,
  PathwayResult,
  PathwaySummaryEntry
} from '@shared/types/pathway'
import type { RRunner } from '../process/RProcessRunner'
import { parseCsv } from '../util/csv'
import { logger } from '../logger'

interface Deps {
  runner: RRunner
  paths: {
    getPackagedResourcesRoot(): string
    getResourcesRoot(): string
    getUserDataDir(): string
  }
  projectStore: { getRoot(): string | null }
  /** 只用来读当前项目的 meta（analyses 里记着最近一次 DE 的结果路径） */
  projectStoreWithMeta: { get(): { analyses?: { id: string; label: string; resultPath: string; thresholds?: { logFC: number } ; createdAt: string }[] } | null }
}

const MANIFEST = path.join('pathview', 'pathways.json')
const CPD_NAMES = path.join('pathview', 'cpd_names.tsv')
/** symbol → entrez 只支持这两个物种（走 OrgDb，不靠抓表） */
const SYMBOL_SPECIES = ['hsa', 'mmu']

export class PathwayService {
  constructor(private readonly deps: Deps) {}

  /** 内置通路清单（界面下拉用）。清单缺失不报错，返回空数组让界面提示。 */
  listPathways(): PathwaySummaryEntry[] {
    for (const root of [this.deps.paths.getResourcesRoot(), this.deps.paths.getPackagedResourcesRoot()]) {
      const file = path.join(root, MANIFEST)
      if (!fs.existsSync(file)) continue
      try {
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as { pathways?: PathwaySummaryEntry[] }
        return parsed.pathways ?? []
      } catch (error) {
        logger.warn('pathway', `读取通路清单失败 ${file}: ${String(error)}`)
      }
    }
    return []
  }

  private cpdNamesTable(): string {
    for (const root of [this.deps.paths.getResourcesRoot(), this.deps.paths.getPackagedResourcesRoot()]) {
      const file = path.join(root, CPD_NAMES)
      if (fs.existsSync(file)) return file
    }
    return ''
  }

  /**
   * 把内置底图补进可写缓存。
   *
   * 只复制「缓存里还没有的」，不覆盖 —— 用户联网下过更新的图时，
   * 内置的旧版本不该把新的顶掉。
   */
  private primeCache(species: string): string {
    const writable = path.join(this.deps.paths.getUserDataDir(), 'pathview-cache', species)
    fs.mkdirSync(writable, { recursive: true })
    for (const root of [this.deps.paths.getResourcesRoot(), this.deps.paths.getPackagedResourcesRoot()]) {
      const bundled = path.join(root, 'pathview-cache', species)
      if (!fs.existsSync(bundled)) continue
      for (const entry of fs.readdirSync(bundled)) {
        const target = path.join(writable, entry)
        if (fs.existsSync(target)) continue
        try {
          fs.copyFileSync(path.join(bundled, entry), target)
        } catch (error) {
          logger.warn('pathway', `复制内置底图失败 ${entry}: ${String(error)}`)
        }
      }
    }
    return writable
  }

  /**
   * 基因候选：最近一次差异表达结果里的 symbol + logFC。
   *
   * ★ 为什么读「最近一次运行的结果文件」而不是让用户再传一遍：
   *   客户手里就是 221 个差异代谢物 / 几千个差异基因，手抄不现实。
   *   读 project.json 里记的 resultPath（相对项目根），再解析 csv。
   *
   * 过滤：|logFC| 达到该次运行记录里的阈值。没记录阈值就不过滤（宁多勿少）。
   */
  loadGeneCandidates(): { items: { id: string; value: number }[]; source: string; skipped: number } {
    const meta = this.deps.projectStoreWithMeta.get()
    const snapshot = meta?.analyses?.[meta.analyses.length - 1]
    if (!snapshot) {
      throw toAppError('E_VALIDATION', {
        message: '这个项目还没有差异表达结果。',
        suggestion: '先跑一次转录组差异表达分析，再回来导入。'
      })
    }
    const root = this.deps.projectStore.getRoot()
    if (!root) throw toAppError('E_VALIDATION', { message: '还没有打开项目。' })
    const file = path.join(root, snapshot.resultPath)
    if (!fs.existsSync(file)) {
      throw toAppError('E_DATA_EMPTY', {
        message: '差异结果文件找不到（可能已被移动或删除）。',
        suggestion: `期望路径：${snapshot.resultPath}`
      })
    }
    const rows = parseCsv(fs.readFileSync(file, 'utf8'))
    const threshold = Math.abs(snapshot.thresholds?.logFC ?? 0)
    const items: { id: string; value: number }[] = []
    let skipped = 0
    for (const row of rows) {
      const symbol = (row['gene_name'] || row['geneName'] || '').trim()
      const logFC = Number(row['logFC'])
      if (!symbol || !Number.isFinite(logFC)) {
        skipped += 1
        continue
      }
      if (threshold > 0 && Math.abs(logFC) < threshold) {
        skipped += 1
        continue
      }
      items.push({ id: symbol, value: logFC })
    }
    return {
      items,
      source: `${snapshot.label}（${snapshot.createdAt.slice(0, 10)}）`,
      skipped
    }
  }

  /**
   * 代谢物候选：最近一次代谢组差异结果。
   *
   * 结果表位置：`results/metabolomics/<runId>/metab_de.csv`。instantRuns 里没记 runId 的
   * 对应关系（记录只存参数与摘要），所以这里**扫目录取最新的那个**，而不是猜 runId。
   */
  loadMetaboliteCandidates(): { items: { id: string; value: number }[]; source: string; skipped: number } {
    const root = this.deps.projectStore.getRoot()
    if (!root) throw toAppError('E_VALIDATION', { message: '还没有打开项目。' })
    const base = path.join(root, 'results', 'metabolomics')
    if (!fs.existsSync(base)) {
      throw toAppError('E_VALIDATION', {
        message: '这个项目还没有代谢组差异分析结果。',
        suggestion: '先跑一次「代谢组差异分析」，再回来导入。'
      })
    }
    const candidates = fs
      .readdirSync(base, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => path.join(base, entry.name, 'metab_de.csv'))
      .filter((file) => fs.existsSync(file))
      .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)
    if (candidates.length === 0) {
      throw toAppError('E_VALIDATION', {
        message: '没有找到代谢组差异结果表（metab_de.csv）。',
        suggestion: '重新运行一次代谢组差异分析。'
      })
    }
    const file = candidates[0]
    const rows = parseCsv(fs.readFileSync(file, 'utf8'))
    const items: { id: string; value: number }[] = []
    let skipped = 0
    for (const row of rows) {
      const id = (row['id'] ?? '').trim()
      const trend = (row['Trend'] ?? '').trim()
      const log2FC = Number(row['log2FC'])
      // 只取显著的：Trend 非 ns（客户脚本口径：P 值判显著）
      if (!id || !Number.isFinite(log2FC) || trend === 'ns' || trend === '') {
        skipped += 1
        continue
      }
      items.push({ id, value: log2FC })
    }
    return {
      items,
      source: path.relative(root, file).replace(/\\/g, '/'),
      skipped
    }
  }

  async render(request: PathwayRequest): Promise<PathwayResult> {
    const root = this.deps.projectStore.getRoot()
    if (!root) {
      throw toAppError('E_VALIDATION', {
        message: '还没有打开项目，无法绘制通路图。',
        suggestion: '请先在「工作台」打开或新建项目。'
      })
    }
    const species = (request.species || 'hsa').trim()
    const pathwayId = (request.pathwayId || '').replace(/^[a-z]{3}/i, '').trim()
    if (!/^\d{5}$/.test(pathwayId)) {
      throw toAppError('E_VALIDATION', {
        message: `通路号格式不对：${request.pathwayId || '(空)'}`,
        suggestion: '填 5 位数字，例如 00010（糖酵解）；物种用下拉单独选。'
      })
    }

    /*
     * ★ 只有 hsa/mmu 能做 symbol → entrez（走 OrgDb）。水稻没有 Windows 版 org.Os.eg.db，
     *   在这里就挡下来，不必等 R 起进程报错（报错文案也更短）。
     */
    if ((request.geneIdType ?? 'entrez') === 'symbol' && !SYMBOL_SPECIES.includes(species)) {
      throw toAppError('E_VALIDATION', {
        message: `物种 ${species} 不支持基因符号输入。`,
        suggestion: '水稻等物种请用 KEGG 基因号（纯数字，Entrez）输入；人类与小鼠可直接用基因符号。'
      })
    }

    const runId = `pathway-${species}${pathwayId}-${Date.now().toString(36)}`
    const runDir = path.join(root, 'results', 'pathway', runId)
    fs.mkdirSync(runDir, { recursive: true })
    const keggDir = this.primeCache(species)

    logger.info(
      'pathway',
      `绘制 ${species}${pathwayId}：基因 ${request.genes?.length ?? 0} 个，代谢物 ${request.metabolites?.length ?? 0} 个`
    )

    const result = await this.deps.runner.run({
      runId,
      scriptRelPath: 'pathway/run_pathview.R',
      runDir,
      config: {
        runId,
        runDir,
        projectRoot: root,
        params: {
          species,
          pathwayId,
          keggDir,
          genes: request.genes ?? [],
          metabolites: request.metabolites ?? [],
          geneIdType: request.geneIdType ?? 'entrez',
          cpdIdType: request.cpdIdType ?? 'kegg',
          low: request.low ?? null,
          high: request.high ?? null,
          allowDownload: request.allowDownload !== false,
          cpdNamesPath: this.cpdNamesTable(),
          skipFonts: true
        }
      },
      timeoutMs: 10 * 60 * 1000,
      requiredPackages: ['pathview'],
      onLog: (line) => logger.debug('pathway', line.line)
    })

    if (!result.ok) {
      throw (
        result.error ?? toAppError('E_R_GENERIC', { message: result.stderr?.slice(-400) || '通路图绘制失败。' })
      )
    }

    const summary = (result.summary ?? {}) as Record<string, unknown>
    const imagePath = path.join(runDir, 'pathview.png')
    const dataUrl = fs.existsSync(imagePath)
      ? `data:image/png;base64,${fs.readFileSync(imagePath).toString('base64')}`
      : null

    return {
      runId,
      runDir,
      pathwayId: String(summary.pathwayId ?? `${species}${pathwayId}`),
      species,
      imageSource: summary.imageSource === 'local' ? 'local' : 'download',
      nGenesIn: Number(summary.nGenesIn ?? 0),
      nGenesMapped: Number(summary.nGenesMapped ?? 0),
      nMetabolitesIn: Number(summary.nMetabolitesIn ?? 0),
      nMetabolitesMapped: Number(summary.nMetabolitesMapped ?? 0),
      mapping: this.readMapping(runDir),
      warnings: Array.isArray(summary.warnings) ? (summary.warnings as string[]).map(String) : [],
      imagePath,
      image: dataUrl
    }
  }

  /** mapping.csv → 行；读不到返回空数组（映射表只是旁证，不该让出图失败） */
  private readMapping(runDir: string): PathwayMappingRow[] {
    const file = path.join(runDir, 'mapping.csv')
    if (!fs.existsSync(file)) return []
    const lines = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n').trim().split('\n')
    const rows: PathwayMappingRow[] = []
    for (const line of lines.slice(1)) {
      const cells = line.split(',')
      if (cells.length < 5) continue
      rows.push({
        type: cells[0] === 'gene' ? 'gene' : 'cpd',
        input: cells[1],
        mapped: cells[2],
        ok: cells[3] === 'TRUE',
        value: Number(cells[4])
      })
    }
    return rows
  }
}
