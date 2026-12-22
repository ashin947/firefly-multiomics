/**
 * 代谢组差异分析页（按客户脚本 run_metab.R 的产物组织）。
 *
 * ## 页面顺序 = 用户实际的思考顺序
 *
 *   选矩阵 → 选工作表 → 确认分组/对比 → （可选）注释表 + KEGG 库 → 跑 → 看结果
 *
 * ## 两个必须让用户看见的前提
 *
 *  1. **QC 样本不进检验**：卡片上直接写出"已排除 N 个 QC 样本"，
 *     否则客户会以为 QC 被当成了实验组（他们的 QC01–03 混在样本列里）。
 *  2. **火山图按 PValue，不是 FDR**：这是客户脚本的行为，界面上把阈值写在
 *     图下注释里，避免有人拿 FDR 去解释这张图。
 *
 * ## 分组从哪来
 *
 * 不给用户输入分组表：样本名本身就带分组（`EsQM_02` → `EsQM`），
 * 按正则截取即可（与「样本质控与 PCA」同一套规则）。用户只需要**选两个组**。
 */
import { useMemo, useState } from 'react'
import Alert from '@mui/material/Alert'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import Chip from '@mui/material/Chip'
import CircularProgress from '@mui/material/CircularProgress'
import FormControl from '@mui/material/FormControl'
import InputLabel from '@mui/material/InputLabel'
import MenuItem from '@mui/material/MenuItem'
import Paper from '@mui/material/Paper'
import Select from '@mui/material/Select'
import Stack from '@mui/material/Stack'
import Tab from '@mui/material/Tab'
import Table from '@mui/material/Table'
import TableBody from '@mui/material/TableBody'
import TableCell from '@mui/material/TableCell'
import TableHead from '@mui/material/TableHead'
import TableRow from '@mui/material/TableRow'
import Tabs from '@mui/material/Tabs'
import TextField from '@mui/material/TextField'
import Typography from '@mui/material/Typography'
import SwapHorizIcon from '@mui/icons-material/SwapHoriz'
import FormControlLabel from '@mui/material/FormControlLabel'
import Radio from '@mui/material/Radio'
import RadioGroup from '@mui/material/RadioGroup'
import PlayArrowIcon from '@mui/icons-material/PlayArrow'
import type { IpcResult } from '@shared/errors'
import type {
  MetabolomicsDifferentialResult,
  MetabolomicsWorkbookInfo
} from '@shared/types/metabolomics'

function call<T>(promise: Promise<IpcResult<T>>): Promise<T> {
  return promise.then((result) => {
    if (!result.ok) throw new Error(result.error.message)
    return result.data
  })
}

const number = (value: number, digits = 4): string =>
  Number.isFinite(value) ? value.toLocaleString(undefined, { maximumFractionDigits: digits }) : 'NA'

/** 从样本名推分组：与 QC-PCA 同一套默认正则 */
function groupsOf(samples: string[], pattern: string, qcPattern: string): string[] {
  let groupRe: RegExp
  let qcRe: RegExp
  try {
    groupRe = new RegExp(pattern || '^([^_]+)')
    qcRe = new RegExp(qcPattern || '^QC', 'i')
  } catch {
    return []
  }
  const found = new Set<string>()
  for (const sample of samples) {
    if (qcRe.test(sample)) continue
    groupRe.lastIndex = 0
    const match = groupRe.exec(sample)
    if (match?.[1]) found.add(match[1])
  }
  return [...found]
}

export function MetabolomicsDifferentialPage(): JSX.Element {
  const [matrixPath, setMatrixPath] = useState('')
  const [workbook, setWorkbook] = useState<MetabolomicsWorkbookInfo | null>(null)
  const [sheet, setSheet] = useState('')
  const [samples, setSamples] = useState<string[]>([])
  const [groupPattern, setGroupPattern] = useState('^([^_]+)')
  const [qcPattern, setQcPattern] = useState('^QC')
  const [numerator, setNumerator] = useState('')
  const [denominator, setDenominator] = useState('')
  const [annotationPath, setAnnotationPath] = useState('')
  const [annotationSheets, setAnnotationSheets] = useState<string[]>([])
  const [annotationSheet, setAnnotationSheet] = useState('')
  const [keggPath, setKeggPath] = useState('')
  const [pThreshold, setPThreshold] = useState(0.05)
  const [log2fcThreshold, setLog2fcThreshold] = useState(1)
  const [logfcMethod, setLogfcMethod] = useState<'ratio' | 'difference'>('ratio')
  const [result, setResult] = useState<MetabolomicsDifferentialResult | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [tab, setTab] = useState(0)

  const groups = useMemo(() => groupsOf(samples, groupPattern, qcPattern), [samples, groupPattern, qcPattern])

  async function chooseMatrix(): Promise<void> {
    setError('')
    try {
      const paths = await call(window.deg.system.pickFile({ filters: [{ name: 'Excel 工作簿', extensions: ['xlsx', 'xls'] }] }))
      const file = paths[0]
      if (!file) return
      setBusy(true)
      const info = await call(window.deg.metabolomics.inspectWorkbook({ filePath: file }))
      setMatrixPath(info.filePath)
      setWorkbook(info)
      const best = info.recommendedSheet || info.sheets[0]?.name || ''
      setSheet(best)
      await refreshSamples(file, best)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  /** 用 QC-PCA 的 inspectWorkbook 拿不到样本名，这里单独走一次「读表头」的通道 */
  async function refreshSamples(file: string, sheetName: string): Promise<void> {
    const header = await call(window.deg.metabolomics.matrixSamples({ filePath: file, sheet: sheetName }))
    setSamples(header.samples)
    const found = groupsOf(header.samples, groupPattern, qcPattern)
    setNumerator((prev) => (prev && found.includes(prev) ? prev : (found[0] ?? '')))
    setDenominator((prev) => (prev && found.includes(prev) ? prev : (found[1] ?? '')))
  }

  async function chooseAnnotation(): Promise<void> {
    setError('')
    try {
      const paths = await call(window.deg.system.pickFile({ filters: [{ name: 'Excel 工作簿', extensions: ['xlsx', 'xls'] }] }))
      const file = paths[0]
      if (!file) return
      const info = await call(window.deg.metabolomics.inspectWorkbook({ filePath: file }))
      setAnnotationPath(file)
      setAnnotationSheets(info.sheets.map((item) => item.name))
      setAnnotationSheet(info.sheets[0]?.name ?? '')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }

  async function chooseKegg(): Promise<void> {
    setError('')
    try {
      const paths = await call(window.deg.system.pickFile({ filters: [{ name: 'KEGG 库', extensions: ['txt', 'tsv', 'csv'] }] }))
      const file = paths[0]
      if (!file) return
      setKeggPath(file)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }

  async function run(): Promise<void> {
    setError('')
    setResult(null)
    setBusy(true)
    try {
      const data = await call(
        window.deg.metabolomics.runDifferential({
          matrixPath,
          sheet,
          qcPattern,
          groupPattern,
          numeratorGroup: numerator,
          denominatorGroup: denominator,
          ...(annotationPath ? { annotationPath, annotationSheet } : {}),
          ...(keggPath ? { keggLibraryPath: keggPath } : {}),
          pThreshold,
          log2fcThreshold,
          logfcMethod
        })
      )
      setResult(data)
      setTab(0)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  const canRun = Boolean(matrixPath && sheet && numerator && denominator && numerator !== denominator && !busy)
  const tableRows = result?.rows ?? []

  return (
    <Stack spacing={2.5} sx={{ p: { xs: 2, md: 3 }, maxWidth: 1440, mx: 'auto', width: '100%' }}>
      <Box>
        <Typography variant="h5" fontWeight={650}>代谢组差异分析</Typography>
        <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
          逐代谢物 t 检验 + BH 校正 · 火山图按 P 值 · class 统计与 KEGG 富集
        </Typography>
      </Box>

      <Paper variant="outlined" sx={{ p: 2, borderRadius: 1 }}>
        <Stack spacing={1.5}>
          <Stack direction={{ xs: 'column', lg: 'row' }} spacing={1.5} alignItems={{ lg: 'center' }}>
            <Button variant="outlined" onClick={() => void chooseMatrix()} disabled={busy} sx={{ minWidth: 170 }}>
              选择 Excel 文件
            </Button>
            <Typography variant="body2" sx={{ flex: 1, overflowWrap: 'anywhere' }}>
              {matrixPath || '尚未选择文件'}
            </Typography>
            {workbook && (
              <FormControl size="small" sx={{ minWidth: 190 }} disabled={busy}>
                <InputLabel>工作表</InputLabel>
                <Select
                  value={sheet}
                  label="工作表"
                  onChange={(event) => {
                    setSheet(event.target.value)
                    if (matrixPath) void refreshSamples(matrixPath, event.target.value)
                  }}
                >
                  {workbook.sheets.map((item) => (
                    <MenuItem key={item.name} value={item.name}>
                      {item.name} ({item.rows} × {item.columns})
                    </MenuItem>
                  ))}
                </Select>
              </FormControl>
            )}
          </Stack>

          <Stack direction={{ xs: 'column', lg: 'row' }} spacing={1.5} alignItems={{ lg: 'center' }}>
            <TextField
              size="small"
              label="分组正则"
              value={groupPattern}
              onChange={(event) => setGroupPattern(event.target.value)}
              sx={{ minWidth: 170 }}
              disabled={busy}
            />
            <TextField
              size="small"
              label="QC 名称正则（不参与检验）"
              value={qcPattern}
              onChange={(event) => setQcPattern(event.target.value)}
              sx={{ minWidth: 210 }}
              disabled={busy}
            />
            <Typography variant="caption" color="text.secondary">
              识别到 {groups.length} 组：{groups.join('、') || '—'}
              {samples.length > 0 ? `（共 ${samples.length} 个样本列）` : ''}
            </Typography>
          </Stack>

          <Stack direction={{ xs: 'column', lg: 'row' }} spacing={1.5} alignItems={{ lg: 'center' }}>
            <FormControl size="small" sx={{ minWidth: 150 }} disabled={busy || groups.length === 0}>
              <InputLabel>分子组（log2FC &gt; 0）</InputLabel>
              <Select value={numerator} label="分子组（log2FC > 0）" onChange={(event) => setNumerator(event.target.value)}>
                {groups.map((group) => (
                  <MenuItem key={group} value={group}>{group}</MenuItem>
                ))}
              </Select>
            </FormControl>
            <Button
              size="small"
              startIcon={<SwapHorizIcon />}
              onClick={() => {
                setNumerator(denominator)
                setDenominator(numerator)
              }}
              disabled={busy || !numerator || !denominator}
            >
              交换
            </Button>
            <FormControl size="small" sx={{ minWidth: 150 }} disabled={busy || groups.length === 0}>
              <InputLabel>分母组</InputLabel>
              <Select value={denominator} label="分母组" onChange={(event) => setDenominator(event.target.value)}>
                {groups.map((group) => (
                  <MenuItem key={group} value={group}>{group}</MenuItem>
                ))}
              </Select>
            </FormControl>
            <TextField
              size="small"
              label="P 值阈值（火山图）"
              type="number"
              value={pThreshold}
              onChange={(event) => setPThreshold(Number(event.target.value))}
              sx={{ width: 160 }}
              disabled={busy}
            />
            <TextField
              size="small"
              label="|log2FC| 阈值"
              type="number"
              value={log2fcThreshold}
              onChange={(event) => setLog2fcThreshold(Number(event.target.value))}
              sx={{ width: 140 }}
              disabled={busy}
            />
          </Stack>

          <Stack direction={{ xs: 'column', lg: 'row' }} spacing={1.5} alignItems={{ lg: 'center' }}>
            <Typography variant="caption" color="text.secondary" sx={{ minWidth: 90 }}>
              log2FC 算法
            </Typography>
            <RadioGroup
              row
              value={logfcMethod}
              onChange={(event) => setLogfcMethod(event.target.value as 'ratio' | 'difference')}
            >
              <FormControlLabel value="ratio" control={<Radio size="small" />} label="ratio（与客户脚本一致）" disabled={busy} />
              <FormControlLabel value="difference" control={<Radio size="small" />} label="difference（标准 logFC）" disabled={busy} />
            </RadioGroup>
            <Typography variant="caption" color="text.secondary">
              ratio = log2(两组原始均值之比)；difference = 对 log 值先取均值再相减。两种都存进差异表（log2FC / log2FC_alt）。
            </Typography>
          </Stack>

          <Stack direction={{ xs: 'column', lg: 'row' }} spacing={1.5} alignItems={{ lg: 'center' }}>
            <Button variant="outlined" size="small" onClick={() => void chooseAnnotation()} disabled={busy}>
              选择注释表（可选）
            </Button>
            <Typography variant="caption" sx={{ flex: 1, overflowWrap: 'anywhere' }}>
              {annotationPath || '不给注释表就只出差异表 / 火山 / PCA'}
            </Typography>
            {annotationSheets.length > 0 && (
              <FormControl size="small" sx={{ minWidth: 160 }} disabled={busy}>
                <InputLabel>注释表工作表</InputLabel>
                <Select value={annotationSheet} label="注释表工作表" onChange={(event) => setAnnotationSheet(event.target.value)}>
                  {annotationSheets.map((name) => (
                    <MenuItem key={name} value={name}>{name}</MenuItem>
                  ))}
                </Select>
              </FormControl>
            )}
            <Button variant="outlined" size="small" onClick={() => void chooseKegg()} disabled={busy}>
              选择 KEGG 库（可选）
            </Button>
            <Typography variant="caption" sx={{ flex: 1, overflowWrap: 'anywhere' }}>
              {keggPath || '不给 KEGG 库就跳过富集'}
            </Typography>
            <Button variant="contained" startIcon={<PlayArrowIcon />} onClick={() => void run()} disabled={!canRun}>
              {busy ? '运行中…' : '运行差异分析'}
            </Button>
            {busy && <CircularProgress size={16} />}
          </Stack>
        </Stack>
      </Paper>

      {error && <Alert severity="error">{error}</Alert>}
      {result && result.ignoredGroups.length > 0 && (
        <Alert severity="info">
          本次只比较 {result.numeratorGroup} 与 {result.denominatorGroup}；
          文件里还有 {result.ignoredGroups.join('、')}，未参与检验。
        </Alert>
      )}
      {result?.warnings.map((warning) => (
        <Alert severity="warning" key={warning}>{warning}</Alert>
      ))}

      {result && (
        <>
          <Stack direction="row" spacing={1} useFlexGap flexWrap="wrap">
            {[
              ['对比', `${result.numeratorGroup} vs ${result.denominatorGroup}`],
              ['代谢物', result.nFeatures],
              ['参与检验样本', result.nSamples],
              ['上调', result.nUp],
              ['下调', result.nDown],
              ['已排除 QC', result.excludedQc]
            ].map(([label, value]) => (
              <Paper key={String(label)} variant="outlined" sx={{ px: 1.5, py: 1, minWidth: 120, borderRadius: 1 }}>
                <Typography variant="caption" color="text.secondary">{label}</Typography>
                <Typography fontWeight={650}>{String(value)}</Typography>
              </Paper>
            ))}
          </Stack>

          <Tabs value={tab} onChange={(_, value: number) => setTab(value)} sx={{ minHeight: 32 }}>
            <Tab label="差异表" sx={{ minHeight: 32, fontSize: 11.5 }} />
            <Tab label="火山图" sx={{ minHeight: 32, fontSize: 11.5 }} />
            <Tab label="PCA" sx={{ minHeight: 32, fontSize: 11.5 }} />
            <Tab label="Class 统计" sx={{ minHeight: 32, fontSize: 11.5 }} />
            <Tab label="KEGG 富集" sx={{ minHeight: 32, fontSize: 11.5 }} />
          </Tabs>

          {tab === 0 && (
            <Paper variant="outlined" sx={{ borderRadius: 1, overflow: 'hidden' }}>
              <Box sx={{ overflowX: 'auto' }}>
                <Table size="small">
                  <TableHead>
                    <TableRow>
                      {['代谢物', `均值 ${result.numeratorGroup}`, `均值 ${result.denominatorGroup}`, `log2FC(${result.logfcMethod})`, 'log2FC(另一口径)', '口径', 'P 值', 'FDR', '变化'].map((head) => (
                        <TableCell key={head}>{head}</TableCell>
                      ))}
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {tableRows.slice(0, 200).map((row) => (
                      <TableRow key={row.id} hover>
                        <TableCell>{row.id}</TableCell>
                        <TableCell>{number(row.meanNumerator)}</TableCell>
                        <TableCell>{number(row.meanDenominator)}</TableCell>
                        <TableCell>{number(row.log2FC)}</TableCell>
                        <TableCell sx={{ color: 'text.secondary' }}>{number(row.log2FCAlt)}</TableCell>
                        <TableCell>
                          {row.log2FCMethod === 'difference_fallback' ? (
                            <Chip size="small" variant="outlined" color="warning" sx={{ height: 20, fontSize: 10 }} label="回退 difference" />
                          ) : (
                            <Typography variant="caption" color="text.secondary">{row.log2FCMethod}</Typography>
                          )}
                        </TableCell>
                        <TableCell>{row.pValue < 1e-4 ? row.pValue.toExponential(2) : number(row.pValue)}</TableCell>
                        <TableCell>{row.fdr < 1e-4 ? row.fdr.toExponential(2) : number(row.fdr)}</TableCell>
                        <TableCell>
                          <Chip
                            size="small"
                            label={row.trend === 'up' ? '上调' : row.trend === 'down' ? '下调' : '不显著'}
                            sx={{ height: 20, fontSize: 10.5 }}
                            color={row.trend === 'up' ? 'error' : row.trend === 'down' ? 'info' : 'default'}
                            variant={row.trend === 'ns' ? 'outlined' : 'filled'}
                          />
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </Box>
              <Typography variant="caption" color="text.secondary" sx={{ display: 'block', p: 1 }}>
                共 {result.nFeatures} 行（界面显示前 200 行），全量见 {result.tablePath}
                {result.nRatioFallback > 0 && (
                  <>
                    {' '}· 其中 <b>{result.nRatioFallback}</b> 行因分母组原始均值为 0、ratio 无定义，
                    标为「回退 difference」（见「口径」列）——这些行的 log2FC 与其余行不是同一公式算的。
                  </>
                )}
              </Typography>
            </Paper>
          )}

          {tab > 0 && (
            <Box>
              {tab === 1 && (
                <PlotBlock
                  result={result}
                  id="p03_volcano"
                  note={
                    `火山图阈值：P 值 < ${result.pThreshold} 且 |log2FC| > ${result.log2fcThreshold}` +
                    `（按 P 值判显著，与客户脚本一致）· log2FC 口径：${result.logfcMethod}` +
                    `（实际范围 ${result.log2fcRange[0].toFixed(1)} ~ ${result.log2fcRange[1].toFixed(1)}）`
                  }
                />
              )}
              {tab === 2 && (
                <Stack spacing={2}>
                  <PlotBlock result={result} id="p01_pca_2d" note={`PCA 前处理：log2(x + 0.001)、中心化、不缩放（PC1 ${(result.pca.pc1 * 100).toFixed(1)}% / PC2 ${(result.pca.pc2 * 100).toFixed(1)}%）`} />
                  <PlotBlock result={result} id="p02_pca_3d" note="3D 散点（PC1–PC3），轴含义与 2D 一致" />
                </Stack>
              )}
              {tab === 3 && (
                <Stack spacing={2}>
                  {result.classSummary.length === 0 ? (
                    <Alert severity="info">没有注释表（或没有匹配上的显著代谢物），class 统计已跳过。</Alert>
                  ) : (
                    <>
                      <PlotBlock result={result} id="p04_class_bar" note={`按 up/(down+0.001) 降序：${result.classSummary.slice(0, 5).map((item) => `${item.mainclass}(${item.up}/${item.down})`).join('、')}`} />
                      <Stack direction={{ xs: 'column', md: 'row' }} spacing={2}>
                        <Box sx={{ flex: 1 }}><PlotBlock result={result} id="p05_pie_mainclass" note="mainclass 分布" /></Box>
                        <Box sx={{ flex: 1 }}><PlotBlock result={result} id="p06_pie_subclass" note="subclass 分布" /></Box>
                      </Stack>
                    </>
                  )}
                </Stack>
              )}
              {tab === 4 && (
                result.keggRows.length === 0 ? (
                  <Alert severity="info">没有 KEGG 库（或没有能映射到通路的显著代谢物），富集已跳过。</Alert>
                ) : (
                  <Stack spacing={2}>
                    <PlotBlock result={result} id="p07_kegg_dotplot" note="输入集 = FDR < 0.05 且 |log2FC| > 阈值的代谢物（客户脚本口径）" />
                    <Paper variant="outlined" sx={{ borderRadius: 1, overflow: 'hidden' }}>
                      <Table size="small">
                        <TableHead>
                          <TableRow>{['通路', 'P 值', 'Q 值', '命中数', '代谢物'].map((head) => <TableCell key={head}>{head}</TableCell>)}</TableRow>
                        </TableHead>
                        <TableBody>
                          {result.keggRows.map((row) => (
                            <TableRow key={row.pathway} hover>
                              <TableCell>{row.pathway}</TableCell>
                              <TableCell>{number(row.pvalue)}</TableCell>
                              <TableCell>{number(row.qvalue)}</TableCell>
                              <TableCell>{row.count}</TableCell>
                              <TableCell sx={{ maxWidth: 420, overflowWrap: 'anywhere' }}>{row.metabolites}</TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </Paper>
                  </Stack>
                )
              )}
            </Box>
          )}
        </>
      )}
    </Stack>
  )
}

/** 一段图 + 图下注释（图没生成就明确说"未生成"，不渲染空白框） */
function PlotBlock({ result, id, note }: { result: MetabolomicsDifferentialResult; id: string; note: string }): JSX.Element {
  const plot = result.plots.find((item) => item.id === id)
  if (!plot?.dataUrl) {
    return <Alert severity="info">{id} 未生成（缺少依赖包或数据不足），详见运行日志。</Alert>
  }
  return (
    <Paper variant="outlined" sx={{ p: 1.5, borderRadius: 1 }}>
      <Typography variant="subtitle2" sx={{ mb: 1 }}>{plot.caption}</Typography>
      <Box component="img" src={plot.dataUrl} alt={plot.caption} sx={{ width: '100%', height: 'auto' }} />
      <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1 }}>{note}</Typography>
    </Paper>
  )
}
