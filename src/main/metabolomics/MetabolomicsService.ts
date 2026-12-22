/**
 * 代谢组 QC / PCA 服务（已实现，界面已接）。
 *
 * ★ 文件末尾那几个 `export function`（welchPValue / adjustBh / mulberry32 / plsdaVip）
 *   目前**没有调用点** —— 它们是差异分析（PLS-DA + Welch t + BH）要用的统计核，
 *   在 `MetabolomicsDifferentialService` 里还有一份同款实现（那份未完成）。
 *   先 export 出去是因为 `noUnusedLocals` 会把未使用的顶层函数判成错误；
 *   等差异分析收口时应**合并成一份**，别留着两份同款实现（两份迟早算出不同的 p 值）。
 *
 * ## 工作表选择：不能默认第一个
 *
 * 客户的工作簿里 Sheet1 是**注释表**（class / 分子式 / m/z / RT 占 39 列），
 * 真正的定量矩阵在 Sheet3（1106 行 × 15 样本）。默认取第一个 sheet 不会报错，
 * 而是把 m/z 当丰度做出一张看起来正常的垃圾 PCA —— 这是本次移植最需要防的一种错。
 *
 * 所以：
 *   · `inspectWorkbook()` 给每张表算出「数值列数」，并给出 `recommendedSheet`；
 *   · `runQcPca()` 先校验所选表的数值列 ≥ 3，否则抛 `E_DATA_NON_NUMERIC` 并点名建议；
 *   · 界面默认选中 `recommendedSheet`，而不是第一张。
 */
import fs from 'node:fs'
import * as XLSX from 'xlsx'
import { toAppError } from '@shared/errors'
import type { MetabolomicsQcPcaRequest, MetabolomicsQcPcaResult, MetabolomicsSample, MetabolomicsWorkbookInfo } from '@shared/types/metabolomics'

const mean = (x: number[]): number => x.length ? x.reduce((a, b) => a + b, 0) / x.length : 0
const sd = (x: number[]): number => x.length < 2 ? 0 : Math.sqrt(x.reduce((s, v) => s + (v - mean(x)) ** 2, 0) / (x.length - 1))
const median = (x: number[]): number => { const a = [...x].sort((p, q) => p - q), m = Math.floor(a.length / 2); return a.length ? a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2 : 0 }
function ranks(x: number[]): number[] {
  const order = x.map((value, index) => ({ value, index })).sort((a, b) => a.value - b.value), result = Array<number>(x.length)
  for (let i = 0; i < order.length;) { let j = i + 1; while (j < order.length && order[j].value === order[i].value) j++; for (let k = i; k < j; k++) result[order[k].index] = (i + 1 + j) / 2; i = j }
  return result
}
function correlation(x: number[], y: number[]): number {
  const mx = mean(x), my = mean(y), numerator = x.reduce((s, v, i) => s + (v - mx) * (y[i] - my), 0)
  const denominator = Math.sqrt(x.reduce((s, v) => s + (v - mx) ** 2, 0) * y.reduce((s, v) => s + (v - my) ** 2, 0))
  return denominator ? numerator / denominator : 0
}
function eigenSymmetric(input: number[][]): { values: number[]; vectors: number[][] } {
  const n = input.length, a = input.map((r) => [...r]), v = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => +(i === j)))
  for (let iter = 0; iter < Math.max(1, n * n * 20); iter++) {
    let p = 0, q = 0, max = 0
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) if (Math.abs(a[i][j]) > max) { max = Math.abs(a[i][j]); p = i; q = j }
    if (max < 1e-12) break
    const theta = 0.5 * Math.atan2(2 * a[p][q], a[q][q] - a[p][p]), c = Math.cos(theta), s = Math.sin(theta), app = a[p][p], aqq = a[q][q], apq = a[p][q]
    a[p][p] = c*c*app - 2*s*c*apq + s*s*aqq; a[q][q] = s*s*app + 2*s*c*apq + c*c*aqq; a[p][q] = a[q][p] = 0
    for (let k = 0; k < n; k++) if (k !== p && k !== q) { const x = a[k][p], y = a[k][q]; a[p][k] = a[k][p] = c*x-s*y; a[q][k] = a[k][q] = s*x+c*y }
    for (let k = 0; k < n; k++) { const x = v[k][p], y = v[k][q]; v[k][p] = c*x-s*y; v[k][q] = s*x+c*y }
  }
  const order = a.map((r, i) => ({ value: r[i], i })).sort((x, y) => y.value - x.value)
  return { values: order.map((x) => Math.max(0, x.value)), vectors: order.map((x) => v.map((r) => r[x.i])) }
}

/**
 * 一列是不是「数值列」：抽样前 `limit` 个数据行，能转成有限数的比例 ≥ 80%。
 *
 * 为什么允许 20% 非数值：真实矩阵里偶尔有 `<LOD`、`nd`、空单元格；
 * 一刀切要求 100% 会把能用的表判死。但低于 80% 基本就是注释列（class / 分子式）。
 */
function isNumericColumn(rows: unknown[][], column: number, limit = 50): boolean {
  const sample = rows.slice(0, limit).map((row) => row[column])
  if (sample.length === 0) return false
  const numeric = sample.filter((cell) => {
    if (cell === null || cell === undefined || cell === '') return false
    const value = Number(cell)
    return Number.isFinite(value)
  }).length
  return numeric / sample.length >= 0.8
}

/** 一张表的「数值列数」与行列数（`quality` 用来给界面排优先级） */
interface SheetProfile {
  name: string
  rows: number
  columns: number
  /** 除去首列（代谢物名）之外，判定为数值的列数 */
  numericColumns: number
  /** 数值列占「非首列」的比例（注释表会明显偏低，如 0.63 vs 矩阵 1.00） */
  numericRatio: number
  /** 适合做定量矩阵：数值列 ≥ 3 且占比 ≥ 80% */
  isMatrix: boolean
}

function profileSheet(wb: XLSX.WorkBook, name: string): SheetProfile {
  const sheet = wb.Sheets[name]
  const ref = sheet?.['!ref']
  const range = ref ? XLSX.utils.decode_range(ref) : null
  const rows = range ? XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: null, raw: true }) : []
  // 首列视为「代谢物名/ID」，不参与数值列计数
  let numericColumns = 0
  if (rows.length > 1) {
    for (let column = 1; column < (range?.e.c ?? 0) + 1; column += 1) {
      if (isNumericColumn(rows.slice(1), column)) numericColumns += 1
    }
  }
  const dataColumns = Math.max(0, (range ? range.e.c - range.s.c : 0))
  return {
    name,
    rows: range ? range.e.r - range.s.r + 1 : 0,
    columns: range ? range.e.c - range.s.c + 1 : 0,
    numericColumns,
    numericRatio: dataColumns > 0 ? numericColumns / dataColumns : 0,
    /*
     * 「能当定量矩阵」= 数值列 ≥ 3 **且** 占比 ≥ 80%。
     *
     * 只看「≥3 个数值列」不够：客户那份 Sheet1 有 24 个数值列（m/z、RT、score…），
     * 占比只有 0.63 —— 它是注释表。按占比判 Sheet1=false、Sheet3=1.00，
     * 才能把「推荐表」和「选错要报错」同时做对。
     */
    isMatrix: numericColumns >= 3 && dataColumns > 0 && numericColumns / dataColumns >= 0.8
  }
}

export class MetabolomicsService {
  inspectWorkbook(filePath: string): MetabolomicsWorkbookInfo {
    if (!fs.existsSync(filePath)) throw new Error(`文件不存在：${filePath}`)
    const wb = XLSX.readFile(filePath)
    const profiles = wb.SheetNames.map((name) => profileSheet(wb, name))
    // 建议的矩阵表 = 数值列最多的那张（并列时行数多的优先）；一张都没有 → 空串
    const best = profiles
      .filter((p) => p.isMatrix)
      .sort((a, b) => b.numericRatio - a.numericRatio || b.numericColumns - a.numericColumns || b.rows - a.rows)[0]
    return {
      filePath,
      sheets: profiles.map((p) => ({ name: p.name, rows: p.rows, columns: p.columns, numericColumns: p.numericColumns, isMatrix: p.isMatrix })),
      recommendedSheet: best?.name ?? ''
    }
  }
  /**
   * 只读表头：某一工作表的样本列名。
   *
   * 差异分析要知道「有哪些组」才能让用户选分子/分母；样本名就在表头里，
   * 不必让用户再传一份分组表（他们的样本名本身就带分组：EsQM_02 → EsQM）。
   */
  matrixSamples(filePath: string, sheetName: string): { samples: string[] } {
    if (!fs.existsSync(filePath)) throw new Error(`文件不存在：${filePath}`)
    const wb = XLSX.readFile(filePath)
    const sheet = wb.Sheets[sheetName]
    if (!sheet) throw new Error(`找不到工作表：${sheetName}`)
    const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: null, raw: true })
    const header = (rows[0] ?? []).map((cell) => String(cell ?? '').trim())
    return { samples: header.slice(1).filter((name) => name.length > 0) }
  }

  runQcPca(request: MetabolomicsQcPcaRequest): MetabolomicsQcPcaResult {
    const started = Date.now()
    if (!fs.existsSync(request.filePath)) throw new Error(`文件不存在：${request.filePath}`)
    const wb = XLSX.readFile(request.filePath)
    const profiles = wb.SheetNames.map((name) => profileSheet(wb, name))
    const matrixSheets = profiles
      .filter((p) => p.isMatrix)
      .sort((a, b) => b.numericRatio - a.numericRatio || b.numericColumns - a.numericColumns || b.rows - a.rows)
    // 没指定工作表时**不默认第一个**：客户的工作簿第一个是注释表
    const sheetName = request.sheet || matrixSheets[0]?.name || wb.SheetNames[0]
    const sheet = wb.Sheets[sheetName]
    if (!sheet) throw new Error(`找不到工作表：${sheetName}`)
    /*
     * ★ 选错表要**立刻明确报错**，不能硬算。
     *
     * Sheet1 那种注释表里也有数值列（m/z、RT），硬算不会崩 —— 会得到一张
     * 「PC1 = 分子量」的图。用户看不出这是错的，只觉得「PCA 毫无意义」。
     * 所以门槛设在「≥3 个数值列」，并且提示里直接点名哪张表能用。
     */
    const chosen = profiles.find((p) => p.name === sheetName)
    if (chosen && !chosen.isMatrix) {
      throw toAppError('E_DATA_NON_NUMERIC', {
        message: `工作表「${sheetName}」不是定量矩阵（数值列 ${chosen.numericColumns} 个，仅占 ${(chosen.numericRatio * 100).toFixed(0)}%）。`,
        suggestion:
          matrixSheets.length > 0
            ? `请选择数据表：${matrixSheets.map((p) => `${p.name}（${p.rows} 行 × ${p.numericColumns} 样本）`).join('、')}。`
            : '这个工作簿里没有找到数值列 ≥ 3 的表；请确认文件是「代谢物 × 样本」的定量矩阵。'
      })
    }
    const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: null, raw: true })
    if (rows.length < 2) throw new Error('工作表没有可分析的数据行。')
    const header = rows[0].map((x) => String(x ?? '').trim()), found = header.findIndex((x) => /^(name|feature|metabolite|代谢物|化合物)$/i.test(x)), featureCol = found >= 0 ? found : 0
    const cols = header.map((name, index) => ({ name, index })).filter((x) => x.index !== featureCol && x.name)
    const duplicateNames = cols.map((column) => column.name).filter((name, index, all) => all.indexOf(name) !== index)
    if (duplicateNames.length) throw new Error(`样本名称重复：${[...new Set(duplicateNames)].join(', ')}`)
    if (!cols.length) throw new Error('未找到有效样本列，请检查表头。')
    try {
      new RegExp(request.qcPattern || '^QC')
      new RegExp(request.groupPattern || '^([^_]+)')
    } catch {
      throw new Error('QC 或分组名称正则表达式无效。')
    }
    const qcRe = new RegExp(request.qcPattern || '^QC', 'i'), groupRe = new RegExp(request.groupPattern || '^([^_]+)')
    const samples = cols.map(({ name }) => { qcRe.lastIndex=0; const qc=qcRe.test(name); groupRe.lastIndex=0; const match=groupRe.exec(name); return {name,kind:(qc?'QC':'sample') as 'QC'|'sample',group:qc?'QC':match?.[1]||name} })
    const matrix: number[][]=[]; let skipped=0
    for(const row of rows.slice(1)){
      const label=String(row[featureCol]??'').trim(), raw=cols.map(c=>row[c.index]), values=raw.map(Number)
      if(!label||raw.some(x=>x===null||x===undefined||x==='')||values.some(x=>!Number.isFinite(x)||x<0)){skipped++;continue}
      matrix.push(values)
    }
    /*
     * 行级兜底：即便列判定放过了，只要**过半的数据行**被跳过，就说明这张表的
     * 所谓「样本列」里混进了文本（典型就是注释表）。这时不要硬算 —— 200 行里
     * 剩 3 行也能算出 PCA，但那是垃圾。直接报错并点名可用的表。
     */
    const dataRows = rows.length - 1
    if (dataRows > 0 && skipped / dataRows > 0.5) {
      throw toAppError('E_DATA_NON_NUMERIC', {
        message: `工作表「${sheetName}」有 ${skipped}/${dataRows} 行不是纯数值，可能选到了注释表。`,
        suggestion:
          matrixSheets.length > 0
            ? `请选择数据表：${matrixSheets.map((p) => `${p.name}（${p.rows - 1} 行 × ${p.numericColumns} 样本）`).join('、')}。`
            : '请确认文件是「代谢物 × 样本」的定量矩阵（首列代谢物名，其余列全为数值）。'
      })
    }
    if(matrix.length<2)throw new Error('有效代谢物少于 2 行，无法进行 PCA。')
    const warnings=skipped?[`${skipped} 行因代谢物名称为空、缺失值、非数值或负值而跳过。`]:[]
    const qi=samples.map((s,i)=>s.kind==='QC'?i:-1).filter(i=>i>=0),ei=samples.map((s,i)=>s.kind==='sample'?i:-1).filter(i=>i>=0)
    if(qi.length<2)warnings.push('识别到的 QC 样本少于 2 个，相关性和 CV 质控能力有限。')
    if(!ei.length)warnings.push('未识别到实验样本，请检查 QC 名称正则。')
    const sampleStats:MetabolomicsSample[]=samples.map((s,i)=>{const x=matrix.map(r=>r[i]),m=mean(x),d=sd(x);return{sample:s.name,kind:s.kind,group:s.group,mean:m,sd:d,cv:m?d/Math.abs(m):0,missing:0,totalSignal:x.reduce((a,b)=>a+b,0)}})
    const qcCorrelation:MetabolomicsQcPcaResult['qcCorrelation']=[]
    for(let a=0;a<qi.length;a++)for(let b=a+1;b<qi.length;b++)qcCorrelation.push({sample1:samples[qi[a]].name,sample2:samples[qi[b]].name,correlation:correlation(ranks(matrix.map(r=>r[qi[a]])),ranks(matrix.map(r=>r[qi[b]])))})
    const cvs=matrix.map(r=>{const x=qi.map(i=>r[i]),m=mean(x);return m?sd(x)/Math.abs(m):0}).filter(Number.isFinite)
    const qcCvSummary=[{group:'QC',features:cvs.length,meanCv:mean(cvs),medianCv:median(cvs),pass:cvs.length>0&&median(cvs)<=.3}]
    const groupNames=[...new Set(samples.filter(s=>s.kind==='sample').map(s=>s.group))]
    const groupCvDistribution=groupNames.flatMap(group=>{
      const indexes=samples.map((s,i)=>s.kind==='sample'&&s.group===group?i:-1).filter(i=>i>=0)
      return matrix.map(row=>{const values=indexes.map(i=>row[i]),center=mean(values);return{group,cv:center?sd(values)/Math.abs(center):0}})
    }).filter(item=>Number.isFinite(item.cv))
    const groupCvSummary=groupNames.map(group=>{
      const values=groupCvDistribution.filter(item=>item.group===group).map(item=>item.cv)
      return{group,features:values.length,meanCv:mean(values),medianCv:median(values)}
    })
    const signal=samples.map((_,i)=>mean(matrix.map(r=>r[i]))),grand=mean(signal),spread=sd(signal)
    const peakAreaTrend=samples.map((s,i)=>({sample:s.name,kind:s.kind,group:s.group,meanArea:signal[i],mean:grand,lower:grand-2*spread,upper:grand+2*spread}))
    const n=samples.length,p=matrix.length,z=Array.from({length:n},(_,i)=>Array.from({length:p},(_,j)=>Math.log2(matrix[j][i]+1e-8)))
    for(let j=0;j<p;j++){const center=mean(z.map(row=>row[j]));for(let i=0;i<n;i++)z[i][j]-=center}
    const cov=Array.from({length:n},(_,i)=>Array.from({length:n},(_,j)=>z[i].reduce((s,x,k)=>s+x*z[j][k],0)/p)),eig=eigenSymmetric(cov),total=eig.values.reduce((a,b)=>a+b,0)||1
    const score=(i:number,k:number)=>{const c=Math.min(k,eig.values.length-1);return(eig.vectors[c]?.[i]??0)*Math.sqrt(Math.max(0,eig.values[c]*p))}
    const pca=samples.map((s,i)=>({sample:s.name,kind:s.kind,group:s.group,pc1:score(i,0),pc2:score(i,1),pc3:score(i,2)}))
    const varianceExplained=[0,1,2].map(i=>eig.values[Math.min(i,eig.values.length-1)]/total) as [number,number,number]
    // ★ PCA 的预处理写进结果里，由界面展示：5 个数量级的原始强度不 log 会被
    //   个别高丰度代谢物主导（PC1 只剩总离子流），所以这里固定 log2 后按特征中心化。
    const preprocessing = 'log2(x + 1e-8) 后按特征均值中心化（未做 Pareto/UV 缩放）'
    return{filePath:request.filePath,sheet:sheetName,preprocessing,featureColumn:header[featureCol]||`Column ${featureCol+1}`,nFeatures:p,nSamples:n,nQc:qi.length,nExperimental:ei.length,samples:sampleStats,peakAreaTrend,qcCorrelation,qcCvSummary,qcCvDistribution:cvs.map(cv=>({cv})),groupCvSummary,groupCvDistribution,pca,varianceExplained,warnings,durationMs:Date.now()-started}
  }
}
function betaContinuedFraction(a: number, b: number, x: number): number {
  const maxIterations = 200, epsilon = 3e-14, floor = 1e-300
  const qab = a + b, qap = a + 1, qam = a - 1
  let c = 1, d = 1 - qab * x / qap
  if (Math.abs(d) < floor) d = floor
  d = 1 / d
  let h = d
  for (let m = 1; m <= maxIterations; m += 1) {
    const m2 = 2 * m
    let aa = m * (b - m) * x / ((qam + m2) * (a + m2))
    d = 1 + aa * d; if (Math.abs(d) < floor) d = floor
    c = 1 + aa / c; if (Math.abs(c) < floor) c = floor
    d = 1 / d; h *= d * c
    aa = -(a + m) * (qab + m) * x / ((a + m2) * (qap + m2))
    d = 1 + aa * d; if (Math.abs(d) < floor) d = floor
    c = 1 + aa / c; if (Math.abs(c) < floor) c = floor
    d = 1 / d
    const delta = d * c
    h *= delta
    if (Math.abs(delta - 1) < epsilon) break
  }
  return h
}
function regularizedBeta(x: number, a: number, b: number): number {
  if (x <= 0) return 0
  if (x >= 1) return 1
  const logGamma = (z: number): number => {
    const coefficients = [676.5203681218851, -1259.1392167224028, 771.3234287776531, -176.6150291621406, 12.507343278686905, -0.13857109526572012, 9.984369578019572e-6, 1.5056327351493116e-7]
    if (z < 0.5) return Math.log(Math.PI) - Math.log(Math.sin(Math.PI * z)) - logGamma(1 - z)
    let value = 0.9999999999998099
    const shifted = z - 1
    coefficients.forEach((coefficient, index) => { value += coefficient / (shifted + index + 1) })
    const t = shifted + coefficients.length - 0.5
    return 0.9189385332046727 + (shifted + 0.5) * Math.log(t) - t + Math.log(value)
  }
  const bt = Math.exp(logGamma(a + b) - logGamma(a) - logGamma(b) + a * Math.log(x) + b * Math.log1p(-x))
  return x < (a + 1) / (a + b + 2) ? bt * betaContinuedFraction(a, b, x) / a : 1 - bt * betaContinuedFraction(b, a, 1 - x) / b
}
export function welchPValue(a: number[], b: number[]): number {
  if (a.length < 2 || b.length < 2) return 1
  const ma = mean(a), mb = mean(b), va = sd(a) ** 2, vb = sd(b) ** 2
  const aa = va / a.length, bb = vb / b.length, se2 = aa + bb
  if (se2 === 0) return ma === mb ? 1 : 0
  const degrees = se2 ** 2 / (aa ** 2 / (a.length - 1) + bb ** 2 / (b.length - 1))
  const t = Math.abs(ma - mb) / Math.sqrt(se2), x = degrees / (degrees + t * t)
  return Math.max(0, Math.min(1, regularizedBeta(x, degrees / 2, 0.5)))
}
export function adjustBh(values: number[]): number[] {
  const order = values.map((value, index) => ({ value, index })).sort((a, b) => a.value - b.value)
  const adjusted = Array<number>(values.length)
  let next = 1
  for (let rank = order.length; rank >= 1; rank -= 1) {
    next = Math.min(next, order[rank - 1].value * order.length / rank)
    adjusted[order[rank - 1].index] = Math.min(1, next)
  }
  return adjusted
}
export function mulberry32(seed: number): () => number {
  return () => { let t = seed += 0x6D2B79F5; t = Math.imul(t ^ t >>> 15, t | 1); t ^= t + Math.imul(t ^ t >>> 7, t | 61); return ((t ^ t >>> 14) >>> 0) / 4294967296 }
}
export function plsdaVip(xInput: number[][], yInput: number[]): { vip: number[]; predict: (x: number[]) => number; fitted: number[] } {
  const n = xInput.length
  const p = xInput[0]?.length ?? 0
  if (n < 3 || p === 0) throw new Error('PLS-DA 至少需要 3 个样本和 1 个有效代谢物。')
  const centers = Array.from({ length: p }, (_, j) => mean(xInput.map((row) => row[j])))
  const scales = Array.from({ length: p }, (_, j) => sd(xInput.map((row) => row[j])) || 1)
  const x = xInput.map((row) => row.map((value, j) => (value - centers[j]) / scales[j]))
  const yMean = mean(yInput)
  const yScale = sd(yInput) || 1
  let y = yInput.map((value) => (value - yMean) / yScale)
  const residual = x.map((row) => [...row])
  const weights: number[][] = []
  const loadings: number[][] = []
  const yLoadings: number[] = []
  const scoreVectors: number[][] = []
  const components = Math.min(2, n - 1, p)
  for (let component = 0; component < components; component += 1) {
    const covariance = Array.from({ length: p }, (_, j) => residual.reduce((sum, row, i) => sum + row[j] * y[i], 0))
    const norm = Math.sqrt(covariance.reduce((sum, value) => sum + value * value, 0))
    if (norm < 1e-10) break
    const weight = covariance.map((value) => value / norm)
    const score = residual.map((row) => row.reduce((sum, value, j) => sum + value * weight[j], 0))
    const scoreNorm = score.reduce((sum, value) => sum + value * value, 0)
    if (scoreNorm < 1e-10) break
    const loading = Array.from({ length: p }, (_, j) => residual.reduce((sum, row, i) => sum + row[j] * score[i], 0) / scoreNorm)
    const yLoading = score.reduce((sum, value, i) => sum + value * y[i], 0) / scoreNorm
    weights.push(weight)
    loadings.push(loading)
    yLoadings.push(yLoading)
    scoreVectors.push(score)
    residual.forEach((row, i) => row.forEach((value, j) => { residual[i][j] = value - score[i] * loading[j] }))
    y = y.map((value, i) => value - score[i] * yLoading)
  }
  if (!weights.length) throw new Error('PLS-DA 无法提取有效预测成分；请检查输入数据。')
  const scoreSquares = scoreVectors.map((scores, component) => scores.reduce((sum, value) => sum + value * value * yLoadings[component] ** 2, 0))
  const scoreTotal = scoreSquares.reduce((sum, value) => sum + value, 0) || 1
  const vip = Array.from({ length: p }, (_, j) => Math.sqrt(p * weights.reduce((sum, weight, component) => sum + scoreSquares[component] * weight[j] ** 2, 0) / scoreTotal))
  const predictValue = (row: number[]): number => {
    const residualRow = row.map((value, j) => (value - centers[j]) / scales[j])
    let prediction = yMean
    for (let component = 0; component < weights.length; component += 1) {
      const score = residualRow.reduce((sum, value, j) => sum + value * weights[component][j], 0)
      prediction += score * yLoadings[component] * yScale
      residualRow.forEach((value, j) => { residualRow[j] = value - score * loadings[component][j] })
    }
    return prediction
  }
  return { vip, predict: (row) => predictValue(row) >= 0.5 ? 1 : 0, fitted: xInput.map((row) => predictValue(row) >= 0.5 ? 1 : 0) }
}
