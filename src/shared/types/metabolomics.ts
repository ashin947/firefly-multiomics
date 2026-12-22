export interface MetabolomicsWorkbookInfo {
  filePath: string
  sheets: {
    name: string
    rows: number
    columns: number
    /** 除首列外，抽样判定为数值的列数（用来识别「这张表能不能当定量矩阵」） */
    numericColumns?: number
    /** 数值列 ≥ 3 → 可作定量矩阵 */
    isMatrix?: boolean
  }[]
  /**
   * 建议的矩阵工作表（数值列最多的那张）。
   *
   * 界面**默认选它**，而不是 `sheets[0]`：客户的工作簿第一个 sheet 是注释表，
   * 默认第一个 = 把 m/z 当丰度做 PCA，不报错但结论全错。
   */
  recommendedSheet?: string
}

export interface MetabolomicsQcPcaRequest {
  filePath: string
  sheet: string
  qcPattern: string
  groupPattern: string
}

/** 单个样本的质控指标（QC 表用） */
export interface MetabolomicsSample {
  sample: string
  kind: 'QC' | 'sample'
  group: string
  mean: number
  sd: number
  cv: number
  missing: number
  totalSignal: number
}

export interface MetabolomicsDifferentialRequest {
  /** 定量矩阵工作簿（代谢物 × 样本，第一列是名称） */
  matrixPath: string
  /** 矩阵所在工作表；留空/不存在时用第一张 */
  sheet?: string
  /** QC 样本名正则（匹配到的**不进入**检验，只用于质控） */
  qcPattern?: string
  /** 从样本名截取分组的正则（默认第一个下划线之前） */
  groupPattern?: string
  /** 分子组（log2FC > 0 表示在该组更高） */
  numeratorGroup: string
  /** 分母组 */
  denominatorGroup: string
  /** 可选：注释表（第 1 列名称、第 2 列 mainclass、第 3 列 subclass、第 4 列 KEGG ID） */
  annotationPath?: string
  annotationSheet?: string
  /** 可选：KEGG 通路库（三列 tsv：Pathway / cpd_id / Description） */
  keggLibraryPath?: string
  /** 火山图判显著的 P 值阈值（客户脚本用 0.05，**不是** FDR） */
  pThreshold?: number
  /** |log2FC| 阈值 */
  log2fcThreshold?: number
  /**
   * log2FC 的算法：
   *   'ratio'      （默认）log2(两组**原始均值**之比) —— 客户脚本口径，火山图 x 轴到 ±20
   *   'difference' 对 log 值先取均值再相减 —— 标准 logFC
   * 两种都写进结果表（log2FC / log2FCAlt），火山图按所选那列画。
   */
  logfcMethod?: 'ratio' | 'difference'
}

export interface MetabolomicsDifferentialRow {
  id: string
  meanNumerator: number
  meanDenominator: number
  /** 按所选 logfcMethod 计算的那一列（火山图用它） */
  log2FC: number
  /** 这一行的 log2FC **实际**由哪个口径算出：ratio / difference / difference_fallback（分母均值为 0 时退回） */
  log2FCMethod: 'ratio' | 'difference' | 'difference_fallback'
  /** 另一种口径的 log2FC（ratio ↔ difference），便于核对 */
  log2FCAlt: number
  pValue: number
  fdr: number
  trend: 'up' | 'down' | 'ns'
}

export interface MetabolomicsDifferentialPlot {
  id: string
  caption: string
  file: string
  dataUrl: string | null
}

export interface MetabolomicsDifferentialResult {
  runId: string
  runDir: string
  sheet: string
  numeratorGroup: string
  denominatorGroup: string
  nFeatures: number
  nSamples: number
  nUp: number
  nDown: number
  nSig: number
  /** 被排除的 QC 样本数（QC01/02/03 只做质控，不参与检验） */
  excludedQc: number
  /** 文件里存在、但本次没参与比较的组（三组数据只比两组时的提示） */
  ignoredGroups: string[]
  /** 因名称为空/缺失/非数值而跳过的行数 */
  skippedRows: number
  pThreshold: number
  log2fcThreshold: number
  /** 实际使用的 log2FC 口径 */
  logfcMethod: 'ratio' | 'difference'
  /** 所选口径下 log2FC 的实际范围（界面上显示，方便判断口径是否合理） */
  log2fcRange: [number, number]
  /** ratio 口径下因分母组原始均值为 0 而退回 difference 的代谢物数 */
  nRatioFallback: number
  pca: { pc1: number; pc2: number; pc3: number; nGenes: number }
  /** 按 up/(down+0.001) 降序的 class 统计（需要注释表） */
  classSummary: { mainclass: string; up: number; down: number; ratio: number }[]
  /** KEGG 富集结果（需要 KEGG 库；没有就是空数组） */
  keggRows: { pathway: string; pvalue: number; qvalue: number; count: number; metabolites: string }[]
  rows: MetabolomicsDifferentialRow[]
  plots: MetabolomicsDifferentialPlot[]
  warnings: string[]
  tablePath: string
  durationMs: number
}

export interface MetabolomicsQcPcaResult {
  /** PCA 前的预处理说明（界面直接显示，别在前端另写一份文案） */
  preprocessing: string
  filePath: string
  sheet: string
  featureColumn: string
  nFeatures: number
  nSamples: number
  nQc: number
  nExperimental: number
  samples: MetabolomicsSample[]
  peakAreaTrend: { sample: string; kind: 'QC' | 'sample'; group: string; meanArea: number; mean: number; lower: number; upper: number }[]
  qcCorrelation: { sample1: string; sample2: string; correlation: number }[]
  qcCvSummary: { group: string; features: number; meanCv: number; medianCv: number; pass: boolean }[]
  qcCvDistribution: { cv: number }[]
  groupCvSummary: { group: string; features: number; meanCv: number; medianCv: number }[]
  groupCvDistribution: { group: string; cv: number }[]
  pca: { sample: string; kind: string; group: string; pc1: number; pc2: number; pc3: number }[]
  varianceExplained: [number, number, number]
  warnings: string[]
  durationMs: number
}
