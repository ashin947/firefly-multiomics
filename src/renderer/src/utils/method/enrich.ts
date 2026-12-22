/** 富集分析（GO / KEGG / GSEA）的方法段落。 */
import type { MethodContext, MethodRun, MethodSection } from './types'
import { pick, speciesText, version } from './types'

export function buildEnrichSection(run: MethodRun, ctx: MethodContext): MethodSection {
  const missing: string[] = []
  const sources = (pick<string[]>(run.config, 'sources', missing, '富集库（GO / KEGG）') ?? []) as string[]
  const species = speciesText(pick<string>(run.config, 'species', missing, '物种') ?? ctx.project.species)
  const geneIdType = pick<string>(run.config, 'geneIdType', missing, '基因 ID 类型') ?? 'SYMBOL'
  const ontology = (run.config['goOntology'] as string[] | undefined) ?? []
  const background = pick<string>(run.config, 'background', missing, '背景基因集') ?? 'builtin'
  const mode = (run.config['input'] as { mode?: string } | undefined)?.mode ?? 'degs'
  const adjust = (run.config['adjust'] as { method?: string; pThreshold?: number; qThreshold?: number } | undefined) ?? {}
  const pCut = adjust.pThreshold ?? (run.config['pThreshold'] as number | undefined)
  const qCut = adjust.qThreshold ?? (run.config['qThreshold'] as number | undefined)
  if (pCut === undefined) missing.push('显著性阈值（P）')
  if (qCut === undefined) missing.push('显著性阈值（Q）')

  const goList = ontology.length > 0 ? ontology.join('/') : 'BP/CC/MF'
  const usesGo = sources.includes('go')
  const usesKegg = sources.includes('kegg')
  const sourceTextZh = [usesGo ? `GO（${goList}）` : '', usesKegg ? 'KEGG' : ''].filter(Boolean).join(' 与 ') || '未记录'
  const sourceTextEn = [usesGo ? `Gene Ontology (${goList})` : '', usesKegg ? 'KEGG' : ''].filter(Boolean).join(' and ') || 'not recorded'
  const bgZh = background === 'builtin' ? '内置物种注释库' : '用户提供的自定义注释文件'
  const bgEn = background === 'builtin' ? 'the built-in species annotation' : 'a user-supplied custom annotation file'
  const inputZh = mode === 'degs' ? '差异表达基因' : mode === 'gmt' ? '基因集文件（GMT）' : '手工输入的基因列表'
  const inputEn = mode === 'degs' ? 'differentially expressed genes' : mode === 'gmt' ? 'gene sets provided as a GMT file' : 'a manually curated gene list'
  const testZh = sources.includes('kegg') && mode === 'gmt' ? 'GSEA（fgsea）' : '超几何检验（ORA）'
  const testEn = sources.includes('kegg') && mode === 'gmt' ? 'gene set enrichment analysis (fgsea)' : 'hypergeometric over-representation analysis'

  const zh = `以${species.zh}${inputZh}为输入，使用 ${version(ctx, 'clusterProfiler')} 进行${testZh}。富集背景为${bgZh}，基因 ID 类型为 ${geneIdType}，检验的数据库为 ${sourceTextZh}。显著性阈值为 P < ${pCut ?? '未记录'} 且 Q < ${qCut ?? '未记录'}。`
  const en = `${species.en} ${inputEn} were tested using ${version(ctx, 'clusterProfiler')} with ${testEn}. The background was ${bgEn}; gene identifiers were ${geneIdType}; the databases tested were ${sourceTextEn}. Terms were considered significant at P < ${pCut ?? 'not recorded'} and Q < ${qCut ?? 'not recorded'}.`

  return {
    moduleId: 'transcriptome',
    title: { zh: '功能富集分析', en: 'Functional enrichment analysis' },
    paragraphs: [{ zh, en }],
    missing
  }
}

/** WGCNA：软阈值、最小模块基因数、合并高度、TOM */
export function buildWgcnaSection(run: MethodRun, ctx: MethodContext): MethodSection {
  const missing: string[] = []
  const power = pick<number>(run.config, 'softPower', missing, '软阈值 power')
  const minModuleSize = pick<number>(run.config, 'minModuleSize', missing, '最小模块基因数')
  const mergeHeight = pick<number>(run.config, 'mergeHeight', missing, '模块合并高度')
  const varianceFilter = (run.config['varianceFilter'] as { kind?: string; value?: number } | undefined) ?? {}
  const transform = (run.config['transform'] as { kind?: string } | undefined) ?? {}
  const hasTraits = Boolean(run.config['traitPath'])

  const zh = `加权基因共表达网络分析（WGCNA，${version(ctx, 'WGCNA')}）在${transform.kind === 'log2' ? 'log2 转换后的' : ''}表达矩阵上进行。基因按${varianceFilter.kind === 'top' ? `方差最大的前 ${varianceFilter.value ?? '未记录'} 个` : varianceFilter.kind === 'mad' ? '中位绝对偏差（MAD）' : '表达量'}过滤。软阈值功效选定为 β = ${power ?? '未记录'}，邻接矩阵按无符号拓扑重叠（TOM）构建。模块由动态树剪切识别，最小模块基因数为 ${minModuleSize ?? '未记录'}，模块特征基因在高度 ${mergeHeight ?? '未记录'} 处合并。${hasTraits ? '模块特征基因与样本性状计算 Pearson 相关性。' : '未提供性状表，未进行模块-性状关联分析。'}`
  const en = `Weighted gene co-expression network analysis (WGCNA, ${version(ctx, 'WGCNA')}) was performed on the ${transform.kind === 'log2' ? 'log2-transformed ' : ''}expression matrix. Genes were filtered by ${varianceFilter.kind === 'top' ? `the top ${varianceFilter.value ?? 'not recorded'} most variable genes` : varianceFilter.kind === 'mad' ? 'median absolute deviation (MAD)' : 'expression level'}. The soft-thresholding power was set to β = ${power ?? 'not recorded'}, and an unsigned topological overlap matrix (TOM) was constructed. Modules were identified by dynamic tree cutting with a minimum module size of ${minModuleSize ?? 'not recorded'} genes, and module eigengenes were merged at a height of ${mergeHeight ?? 'not recorded'}. ${hasTraits ? 'Module eigengenes were correlated with sample traits using Pearson correlation.' : 'No trait table was supplied, so module-trait correlation was not performed.'}`

  return { moduleId: 'transcriptome', title: { zh: '加权基因共表达网络分析', en: 'Weighted gene co-expression network analysis' }, paragraphs: [{ zh, en }], missing }
}
