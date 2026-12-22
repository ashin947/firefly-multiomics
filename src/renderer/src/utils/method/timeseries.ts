/** 时序分析（SAM 单序列 / moanin 两组）的方法段落。 */
import type { MethodContext, MethodRun, MethodSection } from './types'
import { pick, version } from './types'

export function buildTimeseriesSection(run: MethodRun, _ctx: MethodContext): MethodSection {
  const missing: string[] = []
  const mode = pick<string>(run.config, 'mode', missing, '分析模式（SAM / moanin）') ?? 'sam'
  const samples = (run.config['samples'] as { name: string; group?: string; time: string }[] | undefined) ?? []
  const times = [...new Set(samples.map((s) => s.time).filter(Boolean))]
  if (times.length === 0) missing.push('时间点')

  if (mode === 'moanin') {
    const df = pick<number>(run.config, 'degreesOfFreedom', missing, '样条自由度')
    const varianceCutoff = pick<number>(run.config, 'varianceCutoff', missing, '方差过滤分位数')
    const contrasts = (run.config['contrasts'] as string[] | undefined) ?? []
    const nClusters = run.config['nClusters'] as number | undefined
    const zh = `时间序列差异分析使用 moanin（样条回归）进行。表达值经 log2 转换后按中位绝对偏差分位数 ${varianceCutoff ?? '未记录'} 过滤，样条自由度设为 ${df ?? '未记录'}，时间点共 ${times.length} 个（${times.join('、')}）。组间差异通过样条模型对比 ${contrasts.join('、') || '未记录'} 检验，P 值采用 Benjamini-Hochberg 校正${nClusters !== undefined ? `，并沿时间轨迹进行 k-means 聚类（k=${nClusters}，固定随机种子）` : ''}。`
    const en = `Time-course differential analysis was performed using moanin (spline regression). Expression values were log2-transformed and filtered at the ${varianceCutoff ?? 'not recorded'} quantile of median absolute deviation; the spline degrees of freedom were set to ${df ?? 'not recorded'} across ${times.length} time points (${times.join(', ')}). Group differences were tested for the contrasts ${contrasts.join(', ') || 'not recorded'}, with Benjamini-Hochberg adjustment of P values${nClusters !== undefined ? `, followed by k-means clustering along the time trajectory (k=${nClusters}, fixed random seed)` : ''}.`
    return { moduleId: 'transcriptome', title: { zh: '时间序列分析（两组）', en: 'Time-course analysis (two groups)' }, paragraphs: [{ zh, en }], missing }
  }

  const nperm = pick<number>(run.config, 'nperm', missing, '置换次数')
  const fdr = pick<number>(run.config, 'fdr', missing, 'FDR 阈值')
  const absD = pick<number>(run.config, 'absD', missing, '|Score(d)| 阈值')
  const log2 = run.config['log2'] !== false
  const zh = `单序列时间序列分析使用 SAM（Significance Analysis of Microarrays，${version(_ctx, 'samr')}）进行，共 ${times.length} 个时间点（${times.join('、')}）。表达值${log2 ? '经 log2 转换' : '未做 log 转换'}，以 ${nperm ?? '未记录'} 次标签置换估计假发现率，FDR 阈值设为 ${fdr ?? '未记录'}，|Score(d)| 阈值设为 ${absD ?? '未记录'}。`
  const en = `Single-series time-course analysis was performed with SAM (Significance Analysis of Microarrays, ${version(_ctx, 'samr')}) across ${times.length} time points (${times.join(', ')}). Expression values were${log2 ? '' : ' not'} log2-transformed; the false discovery rate was estimated from ${nperm ?? 'not recorded'} label permutations, with an FDR threshold of ${fdr ?? 'not recorded'} and a |Score(d)| threshold of ${absD ?? 'not recorded'}.`
  return { moduleId: 'transcriptome', title: { zh: '时间序列分析（单序列）', en: 'Time-course analysis (single series)' }, paragraphs: [{ zh, en }], missing }
}

/** 生存分析：KM 切点 + Cox */
export function buildSurvivalSection(run: MethodRun, ctx: MethodContext): MethodSection {
  const missing: string[] = []
  const cutoff = pick<string>(run.config, 'cutoffMethod', missing, 'KM 切点方法')
  const timeField = (run.config['timeField'] as string | undefined) ?? 'time'
  const eventField = (run.config['eventField'] as string | undefined) ?? 'status'
  const covariates = (run.config['covariates'] as string[] | undefined) ?? []
  const zh = `生存分析使用 ${version(ctx, 'survival')} 与 ${version(ctx, 'survminer')} 进行。以 ${timeField} 为生存时间、${eventField} 为结局事件，按${cutoff === 'median' ? '中位数' : cutoff === 'quartile' ? '四分位数' : cutoff ?? '未记录'}切点将样本分为高/低表达组，Kaplan-Meier 曲线用 log-rank 检验比较。${covariates.length > 0 ? `多因素 Cox 比例风险模型纳入协变量：${covariates.join('、')}。` : '未纳入多因素 Cox 模型（无协变量）。'}`
  const en = `Survival analysis was performed using ${version(ctx, 'survival')} and ${version(ctx, 'survminer')}. Survival time was ${timeField} and event status ${eventField}; samples were dichotomised at the ${cutoff === 'median' ? 'median' : cutoff === 'quartile' ? 'quartile' : cutoff ?? 'not-recorded'} cut-off, and Kaplan-Meier curves were compared with the log-rank test. ${covariates.length > 0 ? `A multivariable Cox proportional-hazards model included: ${covariates.join(', ')}.` : 'No multivariable Cox model was fitted (no covariates).'}`
  return { moduleId: 'transcriptome', title: { zh: '生存分析', en: 'Survival analysis' }, paragraphs: [{ zh, en }], missing }
}
