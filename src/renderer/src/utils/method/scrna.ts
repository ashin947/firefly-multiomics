/**
 * 单细胞流程（第 1–7 步）的方法段落。
 *
 * 这个模块的方法文本是**多段**的：每一步都对应一个可独立复现的操作，
 * 论文 Methods 里通常也是分开写（对象构建 / 质控 / 降维聚类 / 注释 / 下游）。
 * 只把跑过的步骤写进去 —— 没跑过第 6 步就不能出现注释方法。
 */
import type { MethodContext, MethodRun, MethodSection } from './types'
import { version } from './types'

interface StepRecord {
  step: number
  /** 该步的参数（来自那次运行的 config，原样） */
  params?: Record<string, unknown>
}

export function buildScrnaSection(run: MethodRun, ctx: MethodContext): MethodSection {
  const missing: string[] = []
  const steps = (run.config['steps'] as StepRecord[] | undefined) ?? []
  if (steps.length === 0) missing.push('已完成的步骤记录')
  const byStep = new Map(steps.map((step) => [step.step, step.params ?? {}]))
  const paragraphs: MethodSection['paragraphs'] = []

  const num = (params: Record<string, unknown>, key: string, label: string): number | undefined => {
    const value = params[key]
    if (typeof value === 'number') return value
    missing.push(label)
    return undefined
  }

  if (byStep.has(1)) {
    const p = byStep.get(1) ?? {}
    const minCells = num(p, 'minCells', '对象构建参数')
    paragraphs.push({
      zh: `单细胞转录组数据使用 ${version(ctx, 'Seurat')} 处理。10x Genomics 原始矩阵读入后构建 Seurat 对象，仅保留在至少 ${minCells ?? '未记录'} 个细胞中检出的基因，并计算线粒体基因比例。`,
      en: `Single-cell RNA-seq data were processed with ${version(ctx, 'Seurat')}. Raw 10x Genomics matrices were read to build Seurat objects; genes detected in fewer than ${minCells ?? 'not recorded'} cells were discarded, and mitochondrial gene fractions were computed.`
    })
  }

  if (byStep.has(2)) {
    const p = byStep.get(2) ?? {}
    const nFeature = p['nFeatureMin'] as number | undefined
    const nCount = p['nCountMin'] as number | undefined
    const mtMax = p['percentMtMax'] as number | undefined
    paragraphs.push({
      zh: `细胞质控保留 nFeature ${nFeature ?? '未记录'} 以上、nCount ${nCount ?? '未记录'} 以上、线粒体基因比例低于 ${mtMax ?? '未记录'}% 的细胞。`,
      en: `Cells were retained if they had at least ${nFeature ?? 'not recorded'} detected genes, at least ${nCount ?? 'not recorded'} counts and a mitochondrial fraction below ${mtMax ?? 'not recorded'}%.`
    })
  }

  if (byStep.has(3)) {
    const p = byStep.get(3) ?? {}
    const npcs = p['nPcs'] as number | undefined
    const harmony = p['harmony'] === true
    paragraphs.push({
      zh: `数据经 LogNormalize 标准化后选取 ${npcs ?? '未记录'} 个主成分进行降维${harmony ? '，并使用 harmony 按样本校正批次效应' : ''}。`,
      en: `Data were normalized with LogNormalize, and the top ${npcs ?? 'not recorded'} principal components were retained${harmony ? '; batch effects were corrected across samples with harmony' : ''}.`
    })
  }

  if (byStep.has(4)) {
    const p = byStep.get(4) ?? {}
    const resolution = p['resolution'] as number | undefined
    const dims = p['dims'] as number | undefined
    paragraphs.push({
      zh: `细胞聚类采用共享最近邻图（FindNeighbors，前 ${dims ?? '未记录'} 个主成分），Louvain 算法分辨率为 ${resolution ?? '未记录'}；降维可视化使用 UMAP 与 t-SNE。`,
      en: `Cells were clustered on a shared nearest-neighbour graph (FindNeighbors, first ${dims ?? 'not recorded'} principal components) with the Louvain algorithm at resolution ${resolution ?? 'not recorded'}; UMAP and t-SNE were used for visualization.`
    })
  }

  if (byStep.has(5)) {
    const p = byStep.get(5) ?? {}
    const logfc = p['logfcThreshold'] as number | undefined
    const minPct = p['minPct'] as number | undefined
    paragraphs.push({
      zh: `各簇标记基因使用 Wilcoxon 秩和检验鉴定（logfc.threshold = ${logfc ?? '未记录'}，min.pct = ${minPct ?? '未记录'}），P 值采用 Bonferroni 校正。`,
      en: `Cluster markers were identified with the Wilcoxon rank-sum test (logfc.threshold = ${logfc ?? 'not recorded'}, min.pct = ${minPct ?? 'not recorded'}) and Bonferroni-adjusted P values.`
    })
  }

  if (byStep.has(6)) {
    const p = byStep.get(6) ?? {}
    const mode = p['mode'] as string | undefined
    paragraphs.push({
      zh: `细胞类型注释${mode === 'singleR' ? '采用 SingleR 参考集自动注释' : mode === 'table' ? '依据人工整理的簇-类型对照表完成' : '由人工依据标记基因表达完成'}。`,
      en: `Cell types were annotated ${mode === 'singleR' ? 'automatically with SingleR against a reference dataset' : mode === 'table' ? 'using a curated cluster-to-cell-type mapping table' : 'manually based on marker gene expression'}.`
    })
  }

  if (byStep.has(7)) {
    const p = byStep.get(7) ?? {}
    const partsZh: string[] = []
    const partsEn: string[] = []
    if (p['cytoTrace'] === true) {
      partsZh.push('分化潜能使用 CytoTRACE 评分')
      partsEn.push('differentiation potential was scored with CytoTRACE')
    }
    if (p['aucell'] === true) {
      const gmt = p['gmtName'] as string | undefined
      partsZh.push(`基因集活性使用 AUCell 评分${gmt ? `（基因集：${gmt}）` : ''}`)
      partsEn.push(`gene-set activity was scored with AUCell${gmt ? ` (gene set: ${gmt})` : ''}`)
    }
    if (partsZh.length > 0) {
      paragraphs.push({
        zh: `下游分析中，${partsZh.join('，')}。`,
        en: `In downstream analyses, ${partsEn.join('; ')}.`
      })
    }
  }

  return {
    moduleId: 'scrna',
    title: { zh: '单细胞转录组分析', en: 'Single-cell RNA-seq analysis' },
    paragraphs,
    missing
  }
}
