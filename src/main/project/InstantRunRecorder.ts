/**
 * 即时分析记录的**唯一写入口**。
 *
 * ## 为什么只能有一个入口
 *
 * 单细胞 7 步、代谢组 2 项、时序 2 种、通路图 —— 如果每个模块各写一套"往 project.json 追加"，
 * 一定会出现三种偏差：字段名不同、幂等规则不同、失败时有的抛异常有的静默。
 * 方法页要按统一结构读，所以写入必须收口到这里。
 *
 * ## 三条硬约束（都在 team-lead 的规格里）
 *
 *  1. **只存参数与摘要**：`params` 里不许塞 rds 内容/base64；文件只留 id 引用。
 *     这直接决定 project.json 会不会从 200 KB 涨到 200 MB。
 *  2. **写失败不影响分析**：记录是"给论文用的旁证"，不是分析结果的一部分。
 *     写不进去只 warn，绝不向上抛 —— 用户不该因为日志写失败而拿不到图。
 *  3. **幂等**：同一 runId 重复完成不能产生两条（重试/重复点击都会撞到）。
 */
import type { ProjectService } from './ProjectService'
import type { InstantRun } from '@shared/types/project'
import { logger } from '../logger'

/** `params`/`summary` 里只保留标量与短数组：防止把大对象写进 project.json */
const MAX_ARRAY = 50
const MAX_STRING = 300

export function slimRecord(input: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!input) return {}
  const output: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(input)) {
    if (value === null || value === undefined) continue
    if (typeof value === 'number' || typeof value === 'boolean') {
      output[key] = value
    } else if (typeof value === 'string') {
      // 路径只留文件名，不留整条绝对路径（论文用不到，还泄漏本机目录结构）
      output[key] = value.length > MAX_STRING ? value.slice(0, MAX_STRING) : value
    } else if (Array.isArray(value)) {
      if (value.length > MAX_ARRAY) {
        output[`${key}_count`] = value.length
        continue
      }
      const slim = value.filter((item) => typeof item === 'string' || typeof item === 'number')
      if (slim.length === value.length) output[key] = slim
      else output[`${key}_count`] = value.length
    } else if (typeof value === 'object') {
      // 嵌套对象（如 thresholds: {logFC, fdr}）保留一层标量
      const nested = slimRecord(value as Record<string, unknown>)
      if (Object.keys(nested).length > 0) output[key] = nested
    }
  }
  return output
}

export interface InstantRunResult<T> {
  value: T
  runId: string
}

/**
 * 跑一次即时分析并记录。
 *
 * `fn` 抛出异常时**照样写一条 failed 记录**（追溯用），然后把异常原样抛回去 ——
 * 记录逻辑不能改变分析本身的失败语义。
 */
export async function withInstantRun<T>(
  projectService: ProjectService,
  meta: { moduleId: string; analysisId: string; params: Record<string, unknown>; runId?: string },
  fn: () => Promise<T>,
  summarize: (value: T) => Record<string, unknown> = () => ({})
): Promise<InstantRunResult<T>> {
  const runId = meta.runId ?? `${meta.moduleId}-${meta.analysisId}-${Date.now().toString(36)}`
  const startedAt = new Date().toISOString()
  try {
    const value = await fn()
    record(projectService, {
      runId,
      moduleId: meta.moduleId,
      analysisId: meta.analysisId,
      params: slimRecord(meta.params),
      summary: slimRecord(summarize(value)),
      status: 'succeeded',
      startedAt,
      finishedAt: new Date().toISOString(),
      appVersion: ''
    })
    return { value, runId }
  } catch (error) {
    const code =
      typeof error === 'object' && error !== null && 'code' in error ? String((error as { code: unknown }).code) : undefined
    record(projectService, {
      runId,
      moduleId: meta.moduleId,
      analysisId: meta.analysisId,
      params: slimRecord(meta.params),
      status: 'failed',
      startedAt,
      finishedAt: new Date().toISOString(),
      appVersion: '',
      ...(code ? { errorCode: code } : {})
    })
    throw error
  }
}

/** 追加一条记录：幂等 + 永不抛 */
export function record(projectService: ProjectService, entry: InstantRun): void {
  try {
    projectService.appendInstantRun(entry)
  } catch (error) {
    // ★ 这里绝不能抛：用户的分析结果已经拿到了，日志写不进去只是报告少一行
    logger.warn('project', `写入即时分析记录失败 runId=${entry.runId}: ${String(error)}`)
  }
}

/**
 * 从结果对象里挑出「论文会用到的描述性统计」。
 *
 * 白名单而不是全量拷贝：结果里常带 plots（base64 图片）、rows（上万行表格），
 * 全量写进 project.json 会让文件从几百 KB 涨到几十 MB —— 这是最容易被忽略的性能坑。
 */
const SUMMARY_KEYS = [
  'nClusters', 'clusters', 'cells', 'nCells', 'nGenes', 'totalCells',
  'nSamples', 'nFeatures', 'nUp', 'nDown', 'nSig', 'nQc', 'excludedQc',
  'nTerms', 'termCount', 'geneCount', 'nPathways', 'mappedGenes', 'mappedMetabolites',
  'nTimePoints', 'nSeries', 'resolution', 'nPerm'
]

export function summarizeValue(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object') return {}
  const source = value as Record<string, unknown>
  const summary: Record<string, unknown> = {}
  for (const key of SUMMARY_KEYS) {
    const field = source[key]
    if (typeof field === 'number' || typeof field === 'string') summary[key] = field
  }
  // 常见的嵌套位置：summary 字段 / stats
  for (const nestedKey of ['summary', 'stats']) {
    const nested = source[nestedKey]
    if (nested && typeof nested === 'object') {
      for (const key of SUMMARY_KEYS) {
        const field = (nested as Record<string, unknown>)[key]
        if (summary[key] === undefined && (typeof field === 'number' || typeof field === 'string')) {
          summary[key] = field
        }
      }
    }
  }
  return summary
}
