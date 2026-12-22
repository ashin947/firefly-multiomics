/**
 * 方法学文本的公共类型与工具。
 *
 * ## 一条硬规则：参数只能来自「那次运行」，不能来自界面当前状态
 *
 * 用户跑完 limma 之后可能在下拉框里换成 DESeq2 但没点运行。此时 Methods 里写 DESeq2
 * 就是**给论文写了个假方法**——这种错误审稿人看不出来，但复现不出来。
 * 所以所有 builder 的入参是 `MethodRun`（一次运行的快照），不是 store 里的草稿。
 *
 * ## 第二条：缺参数写「未记录」，不许用默认值静默填
 *
 * 缺 `fdrMethod` 就写「未记录（多重校正方法）」，并在 `missing` 里登记，
 * 界面上给黄条提示。论文里写错参数比不写更糟。
 */

export type Lang = 'zh' | 'en'

export interface Bilingual {
  zh: string
  en: string
}

/** 一次运行的参数快照（各模块把自己的 config 原样放进来） */
export interface MethodRun {
  id: string
  moduleId: string
  analysisId: string
  /** 人看的标题，例如 "差异表达分析 · Tumor vs Normal" */
  title: string
  /** ISO 8601 */
  createdAt: string
  /** ★ 该次运行**实际使用**的参数，原样保存，不做默认值填充 */
  config: Record<string, unknown>
  /** 结果摘要（样本量、基因数这类描述性统计；不含结论性数字） */
  summary?: Record<string, unknown>
  /** 软件版本：name → version（来自 R 的 packageVersion 探测结果） */
  software?: Record<string, string>
}

export interface MethodSection {
  moduleId: string
  title: Bilingual
  paragraphs: Bilingual[]
  /** 缺失的关键参数（界面据此提示"方法描述可能不完整"） */
  missing: string[]
}

export interface MethodContext {
  project: { species?: string; dataType?: string; sampleCount?: number }
  software: Record<string, string>
}

/** 取配置里的值；缺失时登记到 missing 并返回 undefined */
export function pick<T>(
  config: Record<string, unknown>,
  path: string,
  missing: string[],
  label: string
): T | undefined {
  const parts = path.split('.')
  let cursor: unknown = config
  for (const part of parts) {
    if (cursor === null || cursor === undefined || typeof cursor !== 'object') {
      cursor = undefined
      break
    }
    cursor = (cursor as Record<string, unknown>)[part]
  }
  if (cursor === undefined || cursor === null || cursor === '') {
    missing.push(label)
    return undefined
  }
  return cursor as T
}

/** 软件版本：拿不到就写「version not recorded」，不猜 */
export function version(ctx: MethodContext, pkg: string): string {
  return ctx.software[pkg] ? `${pkg} v${ctx.software[pkg]}` : `${pkg} (version not recorded)`
}

/** 数字/字符串的安全展示 */
export function show(value: unknown, missingLabel = '未记录'): string {
  if (value === undefined || value === null || value === '') return missingLabel
  return String(value)
}

/** 物种的中英文 */
export function speciesText(species?: string): Bilingual {
  if (species === 'human') return { zh: '人类', en: 'Human' }
  if (species === 'mouse') return { zh: '小鼠', en: 'Mouse' }
  if (species === 'rice') return { zh: '水稻', en: 'Rice' }
  return { zh: species ?? '未记录', en: species ?? 'not recorded' }
}

/** 把多段合成一段（论文正文形态：句子之间用空格，不换行） */
export function joinParagraphs(paragraphs: Bilingual[], lang: Lang): string {
  return paragraphs.map((p) => p[lang].trim()).filter(Boolean).join(' ')
}
