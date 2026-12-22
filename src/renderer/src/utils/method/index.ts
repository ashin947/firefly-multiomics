/**
 * 方法学文本的注册表 —— 所有模块的 Methods 都从这里出。
 *
 * ## 三层输出
 *
 *   单次分析  buildAnalysisMethods(run)           → 一个 MethodSection（结果页用）
 *   单个模块  buildModuleMethods(moduleId, runs)  → 该模块多段合成一节
 *   整个项目  buildProjectMethods(runs)           → 分模块小节 + 连贯段落（论文形态）
 *
 * ## 为什么集中在这里
 *
 * 之前只有一个 `methodText.ts`，只覆盖转录组 DE，而且「单次」和「整体」混在一个函数里。
 * 现在按模块拆分，但**出口只有这一个文件**：界面永远不要自己拼句子，
 * 否则不同页面写出来的方法措辞会分叉（同一件事两种说法，论文里自相矛盾）。
 */
import type { AnalysisSnapshot, EnrichSnapshot, InstantRun } from '@shared/types/project'
import { buildDeSection } from './de'
import { buildEnrichSection, buildWgcnaSection } from './enrich'
import { buildMetabolomicsSection } from './metabolomics'
import { buildPathwaySection } from './pathway'
import { buildScrnaSection } from './scrna'
import { buildSurvivalSection, buildTimeseriesSection } from './timeseries'
import type { Bilingual, Lang, MethodContext, MethodRun, MethodSection } from './types'
import { joinParagraphs } from './types'

export type { Lang, MethodContext, MethodRun, MethodSection } from './types'

/** 模块 → builder。新增模块时只在这里加一行 */
const BUILDERS: Record<string, (run: MethodRun, ctx: MethodContext) => MethodSection> = {
  'transcriptome/de': buildDeSection,
  'transcriptome/limma-voom': buildDeSection,
  'transcriptome/limma-lm': buildDeSection,
  'transcriptome/deseq2': buildDeSection,
  'transcriptome/edger': buildDeSection,
  'transcriptome/enrich': buildEnrichSection,
  'transcriptome/gsea': buildEnrichSection,
  'transcriptome/wgcna': buildWgcnaSection,
  'transcriptome/survival': buildSurvivalSection,
  'transcriptome/timeseries': buildTimeseriesSection,
  'scrna/pipeline': buildScrnaSection,
  'metabolomics/qc-pca': buildMetabolomicsSection,
  'metabolomics/differential': buildMetabolomicsSection,
  'metabolomics/pathway': buildPathwaySection
}

/** 单次运行 → 一个方法小节（找不到对应 builder 返回 null，界面据此不显示） */
export function buildAnalysisMethods(run: MethodRun, ctx: MethodContext): MethodSection | null {
  const builder = BUILDERS[`${run.moduleId}/${run.analysisId}`]
  if (!builder) return null
  const section = builder(run, ctx)
  // 段落全空（例如单细胞一次都没跑过）时不出这一节，避免出现只有标题的空卡片
  return section.paragraphs.length > 0 ? section : null
}

/**
 * 同一模块的多次运行 → 合并成一节。
 *
 * 合并规则：同 moduleId 的段落按 run 时间顺序串起来，标题用最后一段的；
 * 缺失参数取并集。**不去重句子** —— 两次 DE 用了不同方法就应该各写一句，
 * 强行去重会把"用了两种方法"这件事抹掉。
 */
export function buildModuleMethods(moduleId: string, runs: MethodRun[], ctx: MethodContext): MethodSection | null {
  const sections = runs
    .map((run) => buildAnalysisMethods(run, ctx))
    .filter((section): section is MethodSection => section !== null)
  if (sections.length === 0) return null
  const ordered = [...runs].sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  const missing = [...new Set(sections.flatMap((section) => section.missing))]
  return {
    moduleId,
    title: sections[sections.length - 1].title,
    paragraphs: ordered
      .map((run) => buildAnalysisMethods(run, ctx))
      .filter((section): section is MethodSection => section !== null)
      .flatMap((section) => section.paragraphs),
    missing
  }
}

/** 整个项目 → 分模块小节（按分析流程排序，不是按时间） */
const MODULE_ORDER = ['transcriptome', 'scrna', 'metabolomics']
const ANALYSIS_ORDER = ['import', 'de', 'enrich', 'gsea', 'wgcna', 'survival', 'timeseries', 'pipeline', 'qc-pca', 'differential', 'pathway']

export function buildProjectMethods(runs: MethodRun[], ctx: MethodContext): { sections: MethodSection[]; missing: string[] } {
  const ordered = [...runs].sort((a, b) => {
    const moduleDiff = MODULE_ORDER.indexOf(a.moduleId) - MODULE_ORDER.indexOf(b.moduleId)
    if (moduleDiff !== 0) return moduleDiff
    const analysisDiff = ANALYSIS_ORDER.indexOf(a.analysisId) - ANALYSIS_ORDER.indexOf(b.analysisId)
    if (analysisDiff !== 0) return analysisDiff
    return a.createdAt.localeCompare(b.createdAt)
  })
  const sections: MethodSection[] = []
  for (const run of ordered) {
    const section = buildAnalysisMethods(run, ctx)
    if (section) sections.push(section)
  }
  return { sections, missing: [...new Set(sections.flatMap((section) => section.missing))] }
}

/** 小节数组 → 纯文本（分小节视图用） */
export function sectionsToText(sections: MethodSection[], lang: Lang): string {
  return sections
    .map((section) => `${section.title[lang]}\n${joinParagraphs(section.paragraphs, lang)}`)
    .join('\n\n')
}

/** 小节数组 → 连贯段落（论文正文用：不分小节、不换行） */
export function flowToText(sections: MethodSection[], lang: Lang): string {
  return sections.map((section) => joinParagraphs(section.paragraphs, lang)).filter(Boolean).join(' ')
}

/** 中英对照 */
export function bilingualText(sections: MethodSection[]): string {
  return `中文\n${flowToText(sections, 'zh')}\n\nEnglish\n${flowToText(sections, 'en')}`
}

/* ------------------------------------------------------------------ *
 * 适配器：把项目里已有的运行快照转成 MethodRun
 *
 * ★ 只接受**运行快照**，不接受 store 里的草稿 —— 见 types.ts 顶部那条硬规则。
 * ------------------------------------------------------------------ */

export function runFromAnalysis(snapshot: AnalysisSnapshot, appVersion?: string): MethodRun {
  const analysisId =
    snapshot.method === 'limma-voom' || snapshot.method === 'limma-lm' || snapshot.method === 'deseq2' || snapshot.method === 'edger'
      ? 'de'
      : snapshot.method
  return {
    id: snapshot.id,
    moduleId: 'transcriptome',
    analysisId,
    title: snapshot.label,
    createdAt: snapshot.createdAt,
    config: { ...snapshot.config, thresholds: snapshot.thresholds },
    summary: {
      genesAfterFilter: snapshot.stats.totalGenesAfterFilter,
      up: snapshot.stats.upCount,
      down: snapshot.stats.downCount,
      appVersion
    }
  }
}

export function runFromEnrich(snapshot: EnrichSnapshot): MethodRun {
  return {
    id: snapshot.id,
    moduleId: 'transcriptome',
    analysisId: snapshot.source === 'go' || snapshot.source === 'kegg' ? 'enrich' : 'enrich',
    title: `${snapshot.source.toUpperCase()} 富集`,
    createdAt: snapshot.createdAt,
    config: snapshot.config as unknown as Record<string, unknown>,
    summary: { termCount: snapshot.summary.termCount, geneCount: snapshot.summary.geneCount }
  }
}

/**
 * 即时分析记录 → MethodRun。
 *
 * 单细胞是按**步骤**记的（step4-embed 一条、step5-markers 一条），
 * 而方法文本按「整个流程」成段，所以这里把 stepN-* 映射成 `pipeline` 并把步骤号塞进 `steps`。
 * 其它模块的 analysisId 基本可以直接对应到 builder。
 */
export function runFromInstant(entry: InstantRun): MethodRun {
  const stepMatch = /^step(\d)/.exec(entry.analysisId)
  if (entry.moduleId === 'scrna') {
    return {
      id: entry.runId,
      moduleId: 'scrna',
      analysisId: 'pipeline',
      title: `单细胞 · ${entry.analysisId}`,
      createdAt: entry.finishedAt,
      // 一次记录 = 一个步骤；同一流程的多个步骤由页面合并成一次 run
      config: { steps: [{ step: stepMatch ? Number(stepMatch[1]) : 0, params: entry.params }] },
      summary: entry.summary
    }
  }
  if (entry.moduleId === 'transcriptome' && entry.analysisId.startsWith('timeseries')) {
    const mode = entry.analysisId.endsWith('moanin') ? 'moanin' : 'sam'
    return {
      id: entry.runId,
      moduleId: 'transcriptome',
      analysisId: 'timeseries',
      title: `时序 · ${mode}`,
      createdAt: entry.finishedAt,
      config: { ...entry.params, mode },
      summary: entry.summary
    }
  }
  return {
    id: entry.runId,
    moduleId: entry.moduleId,
    analysisId: entry.analysisId,
    title: `${entry.moduleId} · ${entry.analysisId}`,
    createdAt: entry.finishedAt,
    config: { ...entry.params },
    summary: entry.summary
  }
}

/**
 * 把同一模块同一分析的多次记录合成**一条** MethodRun（取最后一次成功的那次）。
 *
 * ★ 为什么必须合并而不是都塞进去：单细胞 1–7 步是 7 条记录，但方法文本是**一个流程**；
 * 如果按 7 条各生成一段，Methods 里会出现 7 次 "Single-cell RNA-seq data were processed with Seurat…"。
 * 合并规则：同名分析的记录按时间排序，步骤取并集（后者覆盖前者），生成一条 run。
 */
export function mergeInstantRuns(entries: InstantRun[]): MethodRun[] {
  const succeeded = entries.filter((entry) => entry.status === 'succeeded')
  const byKey = new Map<string, InstantRun[]>()
  for (const entry of succeeded) {
    const key = `${entry.moduleId}/${entry.analysisId}`
    byKey.set(key, [...(byKey.get(key) ?? []), entry])
  }
  // 单细胞按步骤号合并成一条 pipeline
  const scrnaSteps: { step: number; params: Record<string, unknown> }[] = []
  const others: MethodRun[] = []
  for (const [key, list] of byKey) {
    const ordered = [...list].sort((a, b) => a.finishedAt.localeCompare(b.finishedAt))
    if (key.startsWith('scrna/')) {
      for (const entry of ordered) {
        const match = /^step(\d)/.exec(entry.analysisId)
        const step = match ? Number(match[1]) : 0
        scrnaSteps.push({ step, params: entry.params })
      }
      continue
    }
    // 同一分析的多次运行：只保留最后一次（方法里只能出现一个参数值）
    others.push(runFromInstant(ordered[ordered.length - 1]))
  }
  if (scrnaSteps.length > 0) {
    const latest = scrnaSteps[scrnaSteps.length - 1]
    others.push({
      id: 'scrna-pipeline',
      moduleId: 'scrna',
      analysisId: 'pipeline',
      title: '单细胞分析流程',
      createdAt: new Date().toISOString(),
      // 同一步骤跑了多次时按数组顺序覆盖（后跑的赢），这里用 Map 去重
      config: {
        steps: [...new Map(scrnaSteps.map((item) => [item.step, item])).values()].sort((a, b) => a.step - b.step)
      },
      summary: latest.params
    })
  }
  return others
}

/** 空上下文（项目还没打开 / 还没探测到 R 时用） */
export const EMPTY_CONTEXT: MethodContext = { project: {}, software: {} }

/** 便捷：把一段小节渲染成「标题 + 段落」的展示数据 */
export function sectionDisplay(section: MethodSection, lang: Lang): { title: string; body: string } {
  return { title: section.title[lang], body: joinParagraphs(section.paragraphs, lang) }
}

/** 语言选择（论文默认英文） */
export const DEFAULT_LANG: Lang = 'en'

export type { Bilingual }
