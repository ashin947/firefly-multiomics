/**
 * 代谢组差异分析（**R 内核版**，按客户脚本 run_metab.R 复刻）。
 *
 * ## 为什么把原来的 TS 手写实现整份删掉
 *
 * 原来这里是一份 TS 手写统计（Welch t + BH + 标签置换 + PLS-DA）。它能跑，
 * 但和客户脚本**不是同一个算法**：
 *   · 客户用逐代谢物 `t.test`（等方差），不是 Welch；
 *   · 客户没有 PLS-DA/置换，但**有 KEGG ORA** —— TS 版完全没有这条路；
 *   · log2FC 的方向、log 偏移量（PCA 用 0.001、差异用 1）都与客户脚本不同。
 *
 * 两份实现留在仓库里迟早会算出两个 p 值，而界面上分不出哪个是"对的"。
 * 现在只有一份：`r/metabolomics/run_metab_de.R`。
 *
 * ## 主进程做什么、R 做什么
 *
 * 主进程只做「读 xlsx / 校验 / 落成干净 CSV」：
 *   · 校验（选的是不是定量矩阵、两组是否存在、QC 是否被排除）在这里做完，
 *     错误立刻带中文说明返回，不用等 R 起进程；
 *   · xlsx 的表头/空行差异太多，用已经装好的 JS `xlsx` 解析一次更可控
 *     （内置 R 也没有 readxl）。
 * 统计与出图**全部在 R 里**，与其它分析模块保持同一种结构。
 */
import fs from 'node:fs'
import path from 'node:path'
import * as XLSX from 'xlsx'
import { toAppError } from '@shared/errors'
import type {
  MetabolomicsDifferentialRequest,
  MetabolomicsDifferentialResult,
  MetabolomicsDifferentialRow
} from '@shared/types/metabolomics'
import type { LogMsg, RRunner } from '../process/RProcessRunner'
import { logger } from '../logger'

/** 一次差异分析最多回传多少行给界面（全量写在 CSV 里） */
const MAX_ROWS_IN_RESULT = 5000

interface Deps {
  runner: RRunner
  projectStore: { getRoot(): string | null }
  /** 内置资源根（resources/）：通路库、化合物名称表从这里找 */
  resourcesRoot?: () => string
  now?: () => number
}

/** 图文件 → dataUrl（图没生成返回 null，界面据此不渲染） */
function readPlotDataUrl(runDir: string, file: string): string | null {
  const target = path.join(runDir, file)
  if (!fs.existsSync(target)) return null
  return `data:image/png;base64,${fs.readFileSync(target).toString('base64')}`
}

/** 读一张工作表成二维数组 */
function readSheet(workbookPath: string, sheetName?: string): { name: string; rows: unknown[][] } {
  if (!fs.existsSync(workbookPath)) {
    throw toAppError('E_DATA_EMPTY', {
      message: `找不到文件：${path.basename(workbookPath)}`,
      suggestion: '请重新选择文件。'
    })
  }
  const wb = XLSX.readFile(workbookPath)
  const name = sheetName && wb.Sheets[sheetName] ? sheetName : wb.SheetNames[0]
  const sheet = wb.Sheets[name]
  if (!sheet) {
    throw toAppError('E_VALIDATION', {
      message: `找不到工作表：${sheetName ?? '(第一张)'}`,
      suggestion: `这个工作簿里有：${wb.SheetNames.join('、')}`
    })
  }
  return { name, rows: XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: null, raw: true }) }
}

function csvEscape(value: string): string {
  return /[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value
}

function writeCsv(file: string, header: string[], rows: string[][]): void {
  const lines = [header.map(csvEscape).join(','), ...rows.map((row) => row.map(csvEscape).join(','))]
  fs.writeFileSync(file, `${lines.join('\n')}\n`, 'utf8')
}

export class MetabolomicsDifferentialService {
  constructor(private readonly deps: Deps) {}

  /** 在内置资源目录里找一个文件（开发时 resources/，打包后 resources/ 同级） */
  private resolveBuiltin(dir: string, file: string): string {
    const roots = [this.deps.resourcesRoot?.() ?? ''].filter(Boolean)
    for (const root of roots) {
      const candidate = path.join(root, dir, file)
      if (fs.existsSync(candidate)) return candidate
    }
    return ''
  }

  async runDifferential(input: MetabolomicsDifferentialRequest): Promise<MetabolomicsDifferentialResult> {
    const started = (this.deps.now ?? Date.now)()
    const root = this.deps.projectStore.getRoot()
    if (!root) {
      throw toAppError('E_VALIDATION', {
        message: '还没有打开项目，无法运行代谢组差异分析。',
        suggestion: '请先在「工作台」打开或新建项目。'
      })
    }

    /* ---------------- 1. 读矩阵 ---------------- */
    const { name: sheetUsed, rows } = readSheet(input.matrixPath, input.sheet)
    if (rows.length < 3) {
      throw toAppError('E_DATA_EMPTY', {
        message: `工作表「${sheetUsed}」没有足够的数据行。`,
        suggestion: '至少需要表头 + 2 个代谢物。'
      })
    }
    const header = (rows[0] ?? []).map((cell) => String(cell ?? '').trim())
    const sampleNames = header.slice(1).filter((name) => name.length > 0)
    if (sampleNames.length < 4) {
      throw toAppError('E_DATA_EMPTY', {
        message: `样本列只有 ${sampleNames.length} 个，无法做两组比较。`,
        suggestion: '定量矩阵应为「代谢物 × 样本」，第一列是代谢物名称。'
      })
    }

    const qcRe = new RegExp(input.qcPattern || '^QC', 'i')
    const groupRe = (() => {
      try {
        return new RegExp(input.groupPattern || '^([^_]+)')
      } catch {
        throw toAppError('E_VALIDATION', {
          message: '分组名称正则表达式无效。',
          suggestion: '例如 `^([^_]+)` 表示取第一个下划线之前的部分作为分组名。'
        })
      }
    })()

    /** 样本 → 分组（QC 样本单独标记，绝不进入检验） */
    const samples = sampleNames.map((name) => {
      qcRe.lastIndex = 0
      groupRe.lastIndex = 0
      const isQc = qcRe.test(name)
      const match = groupRe.exec(name)
      return { name, group: isQc ? 'QC' : (match?.[1] ?? name), isQc }
    })
    const qcSamples = samples.filter((sample) => sample.isQc)
    const experimentSamples = samples.filter((sample) => !sample.isQc)
    const groups = [...new Set(experimentSamples.map((sample) => sample.group))]

    const numerator = input.numeratorGroup
    const denominator = input.denominatorGroup
    if (!groups.includes(numerator) || !groups.includes(denominator)) {
      throw toAppError('E_VALIDATION', {
        message: `分组「${numerator}」或「${denominator}」在数据里不存在（识别到：${groups.join('、')}）。`,
        suggestion: '请从识别到的分组里选择两个；分组名按下划线前的部分截取。'
      })
    }
    if (numerator === denominator) {
      throw toAppError('E_VALIDATION', {
        message: '分子组与分母组不能是同一个组。',
        suggestion: '选两个不同的组再运行。'
      })
    }
    /*
     * 文件里有三组、只想比较其中两组，是**正常用法**（客户那份就是 EsBM/EsLM/EsQM）。
     * 所以不报错，只把没选中的组明确告知用户 —— 否则他们会以为三组都参与了检验。
     */
    const ignoredGroups = groups.filter((group) => group !== numerator && group !== denominator)

    /* ---------------- 2. 抽数值矩阵 ---------------- */
    const usedSamples = samples.filter((sample) => sample.group === numerator || sample.group === denominator)
    const sampleIndexes = usedSamples.map((sample) => header.indexOf(sample.name))
    const ids: string[] = []
    const values: string[][] = []
    let skipped = 0
    for (const row of rows.slice(1)) {
      const id = String(row[0] ?? '').trim()
      const cells = sampleIndexes.map((index) => row[index])
      const numbers = cells.map((cell) => Number(cell))
      const blank = cells.some((cell) => cell === null || cell === undefined || cell === '')
      if (!id || blank || numbers.some((value) => !Number.isFinite(value) || value < 0)) {
        skipped += 1
        continue
      }
      ids.push(id)
      values.push(numbers.map((value) => String(value)))
    }
    if (ids.length < 2) {
      throw toAppError('E_DATA_NON_NUMERIC', {
        message: `工作表「${sheetUsed}」里没有可用的数值行（跳过 ${skipped} 行）。`,
        suggestion: '请确认选的是「代谢物 × 样本」的定量矩阵，而不是注释表。'
      })
    }

    /* ---------------- 3. 落盘输入 ---------------- */
    const runId = `metabde-${started.toString(36)}`
    const runDir = path.join(root, 'results', 'metabolomics', runId)
    fs.mkdirSync(runDir, { recursive: true })

    const matrixCsv = path.join(runDir, 'matrix.csv')
    writeCsv(matrixCsv, ['id', ...usedSamples.map((sample) => sample.name)], ids.map((id, i) => [id, ...values[i]]))

    const groupsCsv = path.join(runDir, 'groups.csv')
    writeCsv(groupsCsv, ['sample', 'group'], samples.map((sample) => [sample.name, sample.group]))

    /* ---------------- 4. 可选：注释表 / KEGG 库 ---------------- */
    let annotationCsv = ''
    if (input.annotationPath) {
      const anno = readSheet(input.annotationPath, input.annotationSheet)
      const annoHeader = (anno.rows[0] ?? []).map((cell) => String(cell ?? '').trim())
      /*
       * ★ 注释表**按表头找列**，不假设列序。
       *
       * 客户给的两份注释表列序完全不同：
       *   Type2.xlsx     ：名称 / mainclass / subclass / KEGG ID（恰好是 1/2/3/4 列）
       *   螃蟹代谢.xlsx Sheet1：Index / Compounds / ChinaseName / class / subclass / 分类中文…
       * 按列序取会把 Index 当名称、Compounds 当 class —— 出来的饼图全是乱的，
       * 而且不会报错。所以按名字找，找不到再退回位置。
       */
      const findCol = (patterns: RegExp[], fallback: number): number => {
        for (const pattern of patterns) {
          const hit = annoHeader.findIndex((name) => pattern.test(name))
          if (hit >= 0) return hit
        }
        return fallback
      }
      const nameCol = findCol([/^(name|compounds?|metabolites?|代谢物|化合物)$/i], 0)
      const classCol = findCol([/^(main\s*class|class|一级分类|分类|类别)$/i], 1)
      const subCol = findCol([/sub\s*class|子分类/i], 2)
      const keggCol = findCol([/kegg/i], 3)
      const columns = [nameCol, classCol, subCol, keggCol]
      const annoRows: string[][] = []
      for (const row of anno.rows.slice(1)) {
        const cells = columns.map((index) => (index >= 0 ? String(row[index] ?? '').trim() : ''))
        if (cells[0]) annoRows.push(cells)
      }
      if (annoRows.length > 0) {
        annotationCsv = path.join(runDir, 'annotation.csv')
        writeCsv(annotationCsv, ['name', 'mainclass', 'subclass', 'kegg'], annoRows)
        logger.info(
          'metabolomics',
          `注释表列定位：name=${annoHeader[nameCol] ?? nameCol} / class=${annoHeader[classCol] ?? classCol}` +
            ` / subclass=${annoHeader[subCol] ?? subCol} / kegg=${keggCol >= 0 ? annoHeader[keggCol] : '(无)'}`
        )
      }
    }

    /*
     * 内置代谢物—通路库（resources/pathway/metab_pathway.tsv）。
     * 用户没指定库时自动用它 —— 客户那份 `meta-kegg 汇总.txt` 一直没给，
     * 但 KEGG 的 REST 能一次拉全（见 scripts/build-metab-pathway-lib.mjs），
     * 不接这份库的话 KEGG 页签永远是"已跳过"。
     */
    const builtinKegg = this.resolveBuiltin('pathway', 'metab_pathway.tsv')
    const builtinCpdNames = this.resolveBuiltin('pathview', 'cpd_names.tsv')
    const keggSource = input.keggLibraryPath && fs.existsSync(input.keggLibraryPath)
      ? input.keggLibraryPath
      : builtinKegg

    let keggCsv = ''
    if (keggSource && fs.existsSync(keggSource) && keggSource !== builtinKegg) {
      const text = fs.readFileSync(keggSource, 'utf8').replace(/\r\n/g, '\n')
      const lines = text.split('\n').filter((line) => line.trim().length > 0)
      const keggRows = lines.map((line) => line.split('\t').map((cell) => cell.trim()))
      if (keggRows.length > 1) {
        keggCsv = path.join(runDir, 'kegg_library.csv')
        writeCsv(
          keggCsv,
          ['Pathway', 'cpd_id', 'Description'],
          keggRows.slice(1).map((row) => [row[0] ?? '', row[1] ?? '', row[2] ?? ''])
        )
      }
    }

    /* ---------------- 5. 起 R ---------------- */
    logger.info(
      'metabolomics',
      `差异分析 ${runId}: ${numerator} vs ${denominator} / ${ids.length} 特征 × ${usedSamples.length} 样本` +
        (qcSamples.length > 0 ? `（已排除 ${qcSamples.length} 个 QC 样本）` : '')
    )
    const result = await this.deps.runner.run({
      runId,
      scriptRelPath: 'metabolomics/run_metab_de.R',
      runDir,
      config: {
        runId,
        runDir,
        projectRoot: root,
        params: {
          matrixPath: matrixCsv,
          groupsPath: groupsCsv,
          numeratorGroup: numerator,
          denominatorGroup: denominator,
          annotationPath: annotationCsv,
          // 内置库直接传原文件（已经是 pathway/cpd/name 三列，不用转），用户库才走 csv 中转
          keggLibraryPath: keggSource === builtinKegg ? builtinKegg : keggCsv,
          cpdNamesPath: builtinCpdNames,
          pThreshold: input.pThreshold ?? 0.05,
          log2fcThreshold: input.log2fcThreshold ?? 1,
          logfcMethod: input.logfcMethod ?? 'ratio',
          skipFonts: true
        }
      },
      timeoutMs: 30 * 60 * 1000,
      requiredPackages: ['ggplot2', 'jsonlite'],
      onProgress: (progress) => logger.debug('metabolomics', `${progress.pct}% ${progress.msg}`),
      onLog: (line: LogMsg) => logger.debug('metabolomics', line.line)
    })

    if (!result.ok) {
      throw (
        result.error ??
        toAppError('E_R_GENERIC', { message: result.stderr?.slice(-500) || '代谢组差异分析失败。' })
      )
    }

    const summary = (result.summary ?? {}) as Record<string, unknown>
    const num = (value: unknown, fallback = 0): number =>
      Number.isFinite(Number(value)) ? Number(value) : fallback
    const arrayOf = <T>(value: unknown): T[] => (Array.isArray(value) ? (value as T[]) : [])

    /* ---------------- 6. 读结果表 ---------------- */
    const tablePath = path.join(runDir, 'metab_de.csv')
    const rowsOut: MetabolomicsDifferentialRow[] = []
    if (fs.existsSync(tablePath)) {
      const parsed = XLSX.read(fs.readFileSync(tablePath), { type: 'buffer', raw: true })
      const sheet = parsed.Sheets[parsed.SheetNames[0]]
      const records = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet)
      for (const record of records.slice(0, MAX_ROWS_IN_RESULT)) {
        const trend = record['Trend'] === 'up' ? 'up' : record['Trend'] === 'down' ? 'down' : 'ns'
        rowsOut.push({
          id: String(record['id'] ?? ''),
          meanNumerator: num(record['mean_numerator']),
          meanDenominator: num(record['mean_denominator']),
          log2FC: num(record['log2FC']),
          log2FCMethod:
            record['log2FC_method'] === 'difference_fallback'
              ? 'difference_fallback'
              : record['log2FC_method'] === 'difference'
                ? 'difference'
                : 'ratio',
          log2FCAlt: num(record['log2FC_alt']),
          pValue: num(record['PValue'], 1),
          fdr: num(record['FDR'], 1),
          trend
        })
      }
    }

    const plots = arrayOf<{ id: string; caption: string; file: string }>(summary.plots).map((plot) => ({
      id: String(plot.id ?? ''),
      caption: String(plot.caption ?? ''),
      file: String(plot.file ?? ''),
      dataUrl: readPlotDataUrl(runDir, String(plot.file ?? ''))
    }))

    const classSummary = arrayOf<{ mainclass: string; up: number; down: number; ratio: number }>(
      summary.classSummary
    ).map((item) => ({
      mainclass: String(item.mainclass ?? ''),
      up: num(item.up),
      down: num(item.down),
      ratio: num(item.ratio)
    }))

    let keggRows: MetabolomicsDifferentialResult['keggRows'] = []
    const keggPath = path.join(runDir, 'kegg_result.csv')
    if (fs.existsSync(keggPath)) {
      const parsed = XLSX.read(fs.readFileSync(keggPath), { type: 'buffer', raw: true })
      const sheet = parsed.Sheets[parsed.SheetNames[0]]
      const records = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet)
      keggRows = records.slice(0, 100).map((record) => ({
        pathway: String(record['Description'] ?? record['ID'] ?? ''),
        pvalue: num(record['pvalue'], 1),
        qvalue: num(record['qvalue'], 1),
        count: num(record['Count']),
        metabolites: String(record['metabolites'] ?? '')
      }))
    }

    return {
      runId,
      runDir,
      sheet: sheetUsed,
      numeratorGroup: numerator,
      denominatorGroup: denominator,
      nFeatures: num(summary.nFeatures, ids.length),
      nSamples: num(summary.nSamples, usedSamples.length),
      nUp: num(summary.nUp),
      nDown: num(summary.nDown),
      nSig: num(summary.nSig),
      excludedQc: qcSamples.length,
      ignoredGroups,
      skippedRows: skipped,
      pThreshold: num(summary.pThreshold, input.pThreshold ?? 0.05),
      log2fcThreshold: num(summary.log2fcThreshold, input.log2fcThreshold ?? 1),
      logfcMethod: summary.logfcMethod === 'difference' ? 'difference' : 'ratio',
      nRatioFallback: num(summary.nRatioFallback),
      log2fcRange: (() => {
        const range = arrayOf<number>(summary.log2fcRange)
        return (range.length === 2 ? [num(range[0]), num(range[1])] : [0, 0]) as [number, number]
      })(),
      pca: (summary.pca ?? { pc1: 0, pc2: 0, pc3: 0, nGenes: 0 }) as MetabolomicsDifferentialResult['pca'],
      classSummary,
      keggRows,
      rows: rowsOut,
      plots,
      warnings: arrayOf<string>(summary.warnings).map(String),
      tablePath,
      durationMs: num(summary.durationMs, result.durationMs)
    }
  }
}
