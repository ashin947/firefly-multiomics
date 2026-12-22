/** 通路图（pathview）的请求/结果类型。 */

export interface PathwayEntryItem {
  id: string
  value: number
}

export interface PathwayRequest {
  /** KEGG 物种代码：hsa / mmu / osa … */
  species: string
  /** 5 位通路号，例如 00010 */
  pathwayId: string
  genes?: PathwayEntryItem[]
  metabolites?: PathwayEntryItem[]
  /** 基因 ID 类型：entrez（默认）/ symbol（会用内置基因表反查） */
  geneIdType?: 'entrez' | 'symbol'
  /** 化合物 ID 类型：kegg（C 号）/ name（会用内置名称表匹配） */
  cpdIdType?: 'kegg' | 'name'
  low?: number
  high?: number
  /** 是否允许联网下载底图（内网机器可关掉，失败时报 E_PATHWAY_OFFLINE） */
  allowDownload?: boolean
}

export interface PathwayMappingRow {
  type: 'gene' | 'cpd'
  input: string
  /** 映射到的 KEGG ID；失败为空串 */
  mapped: string
  ok: boolean
  value: number
}

export interface PathwayResult {
  runId: string
  runDir: string
  /** 带物种前缀的完整编号，如 hsa00010 */
  pathwayId: string
  species: string
  /** local = 内置/缓存命中；download = 本次联网下载 */
  imageSource: 'local' | 'download'
  nGenesIn: number
  nGenesMapped: number
  nMetabolitesIn: number
  nMetabolitesMapped: number
  mapping: PathwayMappingRow[]
  warnings: string[]
  imagePath: string
  /** data:image/png;base64,...（图没生成时为 null） */
  image: string | null
}

/** 内置通路清单条目（resources/pathview/pathways.json） */
export interface PathwaySummaryEntry {
  species: string
  pathwayId: string
  id: string
  name: string
  available: boolean
}

/** 「从差异结果导入」返回的候选（id 是基因符号或代谢物名，value 是 logFC/log2FC） */
export interface PathwayCandidates {
  items: PathwayEntryItem[]
  /** 来源描述（给界面显示：用了哪次运行、哪个文件） */
  source: string
  /** 被过滤掉的行数（阈值未达标 / 缺列） */
  skipped: number
}
