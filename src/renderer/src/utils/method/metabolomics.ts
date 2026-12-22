/** 代谢组：QC-PCA 与差异分析。 */
import type { MethodContext, MethodRun, MethodSection } from './types'
import { pick } from './types'

export function buildMetabolomicsSection(run: MethodRun, _ctx: MethodContext): MethodSection {
  const missing: string[] = []

  if (run.analysisId === 'qc-pca') {
    const qcPattern = (run.config['qcPattern'] as string | undefined) ?? '^QC'
    const logApplied = run.config['logTransform'] !== false
    const nSamples = run.summary?.['nSamples']
    const nQc = run.summary?.['nQc']
    const zh = `代谢组数据质控在 ${nSamples ?? '未记录'} 个样本（其中质控样本 ${nQc ?? '未记录'} 个，样本名匹配 ${qcPattern}）上进行。主成分分析前，峰面积经${logApplied ? ' log2(x + 1e-8) 转换并按特征中心化（未缩放）' : '按特征中心化（未缩放）'}；质控重复性以特征变异系数（CV）的累积分布与质控样本间的 Spearman 相关评估。`
    const en = `Metabolomics quality control was performed on ${nSamples ?? 'not recorded'} samples (including ${nQc ?? 'not recorded'} pooled QC samples, identified by the pattern ${qcPattern}). Before principal component analysis, peak areas were${logApplied ? ' log2(x + 1e-8)-transformed and mean-centred per feature (unscaled)' : ' mean-centred per feature (unscaled)'}; QC reproducibility was assessed by the cumulative distribution of feature coefficients of variation (CV) and Spearman correlation between QC samples.`
    return { moduleId: 'metabolomics', title: { zh: '代谢组数据质控与主成分分析', en: 'Metabolomics quality control and PCA' }, paragraphs: [{ zh, en }], missing }
  }

  const numerator = pick<string>(run.config, 'numeratorGroup', missing, '分子组')
  const denominator = pick<string>(run.config, 'denominatorGroup', missing, '分母组')
  const pThreshold = pick<number>(run.config, 'pThreshold', missing, 'P 值阈值')
  const log2fc = pick<number>(run.config, 'log2fcThreshold', missing, '|log2FC| 阈值')
  const method = (run.config['logfcMethod'] as string | undefined) ?? 'ratio'
  const excludedQc = run.summary?.['excludedQc']
  const nFeatures = run.summary?.['nFeatures']

  const fcZh = method === 'difference'
    ? 'log2 fold change 按两组 log2 均值的差值计算'
    : 'log2 fold change 按两组原始均值之比取 log2 计算（与客户原始脚本一致）'
  const fcEn = method === 'difference'
    ? 'log2 fold changes were computed as the difference between group means on the log2 scale'
    : 'log2 fold changes were computed as the log2 ratio of the two group means of raw intensities (matching the original analysis script)'

  const zh = `${nFeatures ?? '未记录'} 个代谢物在 ${numerator ?? '未记录'} 与 ${denominator ?? '未记录'} 两组间比较（质控样本 ${excludedQc ?? '未记录'} 个已排除）。峰面积经 log2(x + 1) 转换后，逐代谢物进行独立样本 t 检验，P 值采用 Benjamini-Hochberg 校正；${fcZh}。差异代谢物定义为 P < ${pThreshold ?? '未记录'} 且 |log2FC| > ${log2fc ?? '未记录'}。主成分分析与 class 统计使用同一份分组信息。`
  const en = `${nFeatures ?? 'not recorded'} metabolites were compared between ${numerator ?? 'not recorded'} and ${denominator ?? 'not recorded'} (excluding ${excludedQc ?? 'not recorded'} QC samples). Peak areas were log2(x + 1)-transformed, and an independent two-sample t-test was applied per metabolite with Benjamini-Hochberg adjustment of P values; ${fcEn}. Differential metabolites were defined by P < ${pThreshold ?? 'not recorded'} and |log2FC| > ${log2fc ?? 'not recorded'}. Principal component analysis and class-level summaries used the same group assignment.`

  return { moduleId: 'metabolomics', title: { zh: '代谢组差异分析', en: 'Metabolomics differential analysis' }, paragraphs: [{ zh, en }], missing }
}
