/**
 * 转录组差异表达（limma / DESeq2 / edgeR）的方法段落。
 *
 * 逻辑从旧的 `utils/methodText.ts` 搬过来，**输出口径保持一字不差** ——
 * 那段文本已经和客户对过，改措辞等于让他们重新审一遍英文。
 * 新增的只有：软件版本（来自 R 探测）、缺失参数登记。
 */
import type { MethodContext, MethodRun, MethodSection } from './types'
import { pick, speciesText, version } from './types'

const METHOD_LABEL: Record<string, string> = {
  'limma-voom': 'limma-voom',
  'limma-lm': 'limma linear modeling with empirical Bayes moderation',
  deseq2: 'DESeq2',
  edger: 'edgeR'
}

/** 方法 → 真正干活的 R 包（用来取版本号） */
const METHOD_PACKAGE: Record<string, string> = {
  'limma-voom': 'limma',
  'limma-lm': 'limma',
  deseq2: 'DESeq2',
  edger: 'edgeR'
}

export function buildDeSection(run: MethodRun, ctx: MethodContext): MethodSection {
  const missing: string[] = []
  const config = run.config
  const method = (pick<string>(config, 'method', missing, '分析方法') ?? run.analysisId) as string
  const dataType = pick<string>(config, 'dataType', missing, '数据类型') ?? 'counts'
  const numerator = pick<string>(config, 'contrast.numerator', missing, '对比组（分子）')
  const denominator = pick<string>(config, 'contrast.denominator', missing, '对比组（分母）')
  const fdrMethod = pick<string>(config, 'fdrMethod', missing, '多重检验校正方法') ?? 'none'
  const keepAll = config['keepAllGenes'] === true
  const filterEnabled = (config['filter'] as { enabled?: boolean } | undefined)?.enabled !== false

  const species = speciesText(ctx.project.species)
  const statistics = ctx.project.dataType === 'counts' ? 'RNA-seq 原始计数' : '归一化表达'
  const statisticsEn = ctx.project.dataType === 'counts' ? 'RNA-seq count' : 'normalized expression'

  const filterZh =
    keepAll || !filterEnabled
      ? '未进行低表达基因过滤。'
      : (config['filter'] as { mode?: string } | undefined)?.mode === 'filterByExpr'
        ? '使用 edgeR 的 filterByExpr 方法过滤低表达基因。'
        : `按自定义阈值过滤低表达基因（表达量至少为 ${showNum(config, 'filter.minCount')}，且在至少 ${showNum(config, 'filter.minSamplesPct')}% 的样本中检出）。`
  const filterEn =
    keepAll || !filterEnabled
      ? 'No low-expression filtering was applied.'
      : (config['filter'] as { mode?: string } | undefined)?.mode === 'filterByExpr'
        ? 'Lowly expressed genes were filtered using edgeR::filterByExpr.'
        : `Lowly expressed genes were filtered using a custom threshold (expression >= ${showNum(config, 'filter.minCount')} in at least ${showNum(config, 'filter.minSamplesPct')}% of samples).`

  const inputIsLog2 = config['inputIsLog2'] !== false
  const priorCount = config['priorCount']
  const modelZh =
    method === 'limma-lm'
      ? !inputIsLog2
        ? `原始${dataType === 'counts' ? '计数' : '表达'}数据经 TMM 标准化和 log2-CPM 转换后，使用 limma 线性模型及经验贝叶斯调节${priorCount ? `（prior count=${priorCount}）` : ''}。`
        : '对 log2 表达值使用 limma 线性模型及经验贝叶斯调节。'
      : method === 'limma-voom'
        ? '使用 limma-voom 建模，并以经验贝叶斯方法进行方差调节。'
        : method === 'deseq2'
          ? '使用 DESeq2 对原始整数 counts 进行建模。'
          : '使用 edgeR 对原始 counts 进行建模。'
  const modelEn =
    method === 'limma-lm'
      ? !inputIsLog2
        ? `Raw ${dataType} values were TMM-normalized and transformed to log2-CPM before limma linear modeling with empirical Bayes moderation${priorCount ? ` (prior count=${priorCount})` : ''}.`
        : 'Log2 expression values were analyzed using limma linear modeling with empirical Bayes moderation.'
      : method === 'limma-voom'
        ? 'Differential expression was modeled using limma-voom with empirical Bayes variance moderation.'
        : method === 'deseq2'
          ? 'Raw integer counts were analyzed using DESeq2.'
          : 'Raw counts were analyzed using edgeR.'

  const adjustZh: Record<string, string> = {
    BH: 'Benjamini–Hochberg 法进行多重检验校正',
    BY: 'Benjamini–Yekutieli 法进行多重检验校正',
    holm: 'Holm 法进行多重检验校正',
    none: '未进行多重检验校正'
  }
  const adjustEn: Record<string, string> = {
    BH: 'Benjamini-Hochberg procedure',
    BY: 'Benjamini-Yekutieli procedure',
    holm: 'Holm procedure',
    none: 'no multiple-testing adjustment'
  }

  const thresholds = (config['thresholds'] ?? {}) as { logFC?: number; fdr?: number }
  const logFC = thresholds.logFC ?? (run.summary?.['logFCThreshold'] as number | undefined)
  const fdr = thresholds.fdr ?? (run.summary?.['fdrThreshold'] as number | undefined)
  if (logFC === undefined) missing.push('差异阈值（|log2FC|）')
  if (fdr === undefined) missing.push('差异阈值（FDR）')
  const kept = run.summary?.['genesAfterFilter'] ?? run.summary?.['totalGenesAfterFilter']

  const pkg = METHOD_PACKAGE[method]
  const softwareZh = pkg ? version(ctx, pkg) : (METHOD_LABEL[method] ?? method)
  const softwareEn = softwareZh

  const zh = `${species.zh}${statistics}数据采用 ${softwareZh} 进行差异表达分析。${filterZh}${modelZh}比较 ${numerator ?? '未记录'} 与 ${denominator ?? '未记录'}；log2 fold change 为正表示 ${numerator ?? '分子组'} 组表达较高。P 值采用${adjustZh[fdrMethod] ?? '未记录的多重校正方法'}。差异基因筛选阈值为 |log2FC| >= ${logFC ?? '未记录'} 且 ${fdrMethod === 'none' ? 'P' : 'FDR'} < ${fdr ?? '未记录'}；过滤后纳入分析的基因数为 ${kept ?? '未记录'}。`
  const en = `${species.en} ${statisticsEn} data were analyzed for differential expression using ${softwareEn}. ${filterEn} ${modelEn} The contrast was ${numerator ?? 'not recorded'} versus ${denominator ?? 'not recorded'}; a positive log2 fold change indicates higher expression in ${numerator ?? 'the numerator group'}. P values were adjusted using the ${adjustEn[fdrMethod] ?? 'not-recorded procedure'}. Differentially expressed genes were defined by |log2FC| >= ${logFC ?? 'not recorded'} and ${fdrMethod === 'none' ? 'P' : 'FDR'} < ${fdr ?? 'not recorded'}. ${kept ?? 'not recorded'} genes were included after filtering.`

  return {
    moduleId: 'transcriptome',
    title: { zh: '差异表达分析', en: 'Differential expression analysis' },
    paragraphs: [{ zh, en }],
    missing
  }
}

function showNum(config: Record<string, unknown>, path: string): string {
  const parts = path.split('.')
  let cursor: unknown = config
  for (const part of parts) {
    if (cursor === null || cursor === undefined || typeof cursor !== 'object') return '未记录'
    cursor = (cursor as Record<string, unknown>)[part]
  }
  return cursor === undefined || cursor === null ? '未记录' : String(cursor)
}
