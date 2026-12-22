/** 通路图（pathview）的方法段落。 */
import type { MethodContext, MethodRun, MethodSection } from './types'
import { version } from './types'

export function buildPathwaySection(run: MethodRun, ctx: MethodContext): MethodSection {
  const missing: string[] = []
  const species = (run.config['species'] as string | undefined) ?? 'hsa'
  const pathwayId = (run.config['pathwayId'] as string | undefined) ?? ''
  if (!pathwayId) missing.push('通路编号')
  const genes = (run.config['genes'] as unknown[] | undefined) ?? []
  const metabolites = (run.config['metabolites'] as unknown[] | undefined) ?? []
  const low = run.config['low'] as number | undefined
  const high = run.config['high'] as number | undefined
  const source = (run.config['imageSource'] as string | undefined) ?? 'unknown'

  const zh = `通路图使用 ${version(ctx, 'pathview')} 绘制，物种代码 ${species}，通路 ${species}${pathwayId || '未记录'}。${genes.length > 0 ? `基因表达值按 Entrez ID 映射到通路节点（${genes.length} 个基因），` : '未提供基因表达值，' }${metabolites.length > 0 ? `代谢物按 KEGG 化合物编号映射（${metabolites.length} 个化合物）。` : '未提供代谢物数据。'}颜色按${low !== undefined && high !== undefined ? `数值范围 ${low} 至 ${high}` : '数据的最小值与最大值'}线性映射（绿色至红色表示基因表达下调至上调，蓝色至黄色表示代谢物降低至升高）。通路底图来源：${source === 'bundled' ? '随软件内置（离线可用）' : source === 'cache' ? '本地缓存' : '本次从 KEGG 在线下载'}。`
  const en = `Pathway diagrams were rendered with ${version(ctx, 'pathview')} for species ${species}, pathway ${species}${pathwayId || 'not recorded'}. ${genes.length > 0 ? `${genes.length} genes were mapped to pathway nodes by Entrez ID, ` : 'No gene expression values were supplied, '}${metabolites.length > 0 ? `and ${metabolites.length} metabolites were mapped by KEGG compound identifier.` : 'and no metabolite data were supplied.'} Colours were scaled ${low !== undefined && high !== undefined ? `from ${low} to ${high}` : 'between the minimum and maximum of the supplied values'} (green to red for down- to up-regulated genes; blue to yellow for decreased to increased metabolites). Pathway images were ${source === 'bundled' ? 'shipped with the software (offline)' : source === 'cache' ? 'taken from the local cache' : 'downloaded from KEGG during this run'}.`

  return { moduleId: 'metabolomics', title: { zh: '通路图绘制', en: 'Pathway diagram rendering' }, paragraphs: [{ zh, en }], missing }
}
