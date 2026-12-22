import { useMemo, useState } from 'react'
import Alert from '@mui/material/Alert'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import CircularProgress from '@mui/material/CircularProgress'
import ToggleButton from '@mui/material/ToggleButton'
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup'
import FormControl from '@mui/material/FormControl'
import InputLabel from '@mui/material/InputLabel'
import MenuItem from '@mui/material/MenuItem'
import Paper from '@mui/material/Paper'
import Select from '@mui/material/Select'
import Stack from '@mui/material/Stack'
import TextField from '@mui/material/TextField'
import Typography from '@mui/material/Typography'
import Table from '@mui/material/Table'
import TableBody from '@mui/material/TableBody'
import TableCell from '@mui/material/TableCell'
import TableHead from '@mui/material/TableHead'
import TableRow from '@mui/material/TableRow'
import { ChartHost } from '../components/charts/ChartHost'
import type { EChartsOption } from 'echarts'
import type { MetabolomicsQcPcaResult, MetabolomicsWorkbookInfo } from '@shared/types/metabolomics'
import type { IpcResult } from '@shared/errors'

function call<T>(promise: Promise<IpcResult<T>>): Promise<T> {
  return promise.then((result) => {
    if (!result.ok) throw new Error(result.error.message)
    return result.data
  })
}

const colors = ['#2878B5', '#D9534F', '#2A9D70', '#D69E2E', '#8064A2', '#43A6A8', '#E07A35']
const number = (value: number): string => Number.isFinite(value) ? value.toLocaleString(undefined, { maximumFractionDigits: 4 }) : 'NA'

export function MetabolomicsQcPcaPage(): JSX.Element {
  const [filePath, setFilePath] = useState('')
  const [workbook, setWorkbook] = useState<MetabolomicsWorkbookInfo | null>(null)
  const [sheet, setSheet] = useState('')
  const [qcPattern, setQcPattern] = useState('^QC')
  const [groupPattern, setGroupPattern] = useState('^([^_]+)')
  const [result, setResult] = useState<MetabolomicsQcPcaResult | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [pcaAxes, setPcaAxes] = useState<[number, number]>([0, 1])
  const [cvMode, setCvMode] = useState<'qc' | 'group'>('qc')

  const pcaOption = useMemo<EChartsOption>(() => {
    const componentKeys = ['pc1', 'pc2', 'pc3'] as const
    const xKey = componentKeys[pcaAxes[0]]
    const yKey = componentKeys[pcaAxes[1]]
    const groups = [...new Set((result?.pca ?? []).map((item) => item.kind === 'QC' ? 'QC' : item.group))]
    return {
      animation: false,
      color: groups.map((group, index) => group === 'QC' ? '#555B61' : colors[index % colors.length]),
      tooltip: { trigger: 'item', formatter: (params) => {
        const item = params as { data?: { name?: string; value?: number[]; group?: string } }
        const data = item.data
        return data ? `${data.name ?? ''}<br/>${data.group ?? ''}<br/>${xKey.toUpperCase()}: ${number(data.value?.[0] ?? NaN)}<br/>${yKey.toUpperCase()}: ${number(data.value?.[1] ?? NaN)}` : ''
      } },
      legend: { bottom: 0 },
      grid: { left: 64, right: 22, top: 22, bottom: 62 },
      xAxis: { name: `${xKey.toUpperCase()} (${((result?.varianceExplained[pcaAxes[0]] ?? 0) * 100).toFixed(2)}%)`, nameLocation: 'middle', nameGap: 34, splitLine: { lineStyle: { color: '#E5E7EB' } } },
      yAxis: { name: `${yKey.toUpperCase()} (${((result?.varianceExplained[pcaAxes[1]] ?? 0) * 100).toFixed(2)}%)`, nameLocation: 'middle', nameGap: 46, splitLine: { lineStyle: { color: '#E5E7EB' } } },
      series: groups.map((group) => ({
        name: group,
        type: 'scatter',
        // ★ QC 必须是**形状也不同**：只看颜色时，色弱用户/黑白打印会把 QC 当普通组。
        symbol: group === 'QC' ? 'triangle' : 'circle',
        symbolSize: group === 'QC' ? 14 : 11,
        data: (result?.pca ?? []).filter((item) => (item.kind === 'QC' ? 'QC' : item.group) === group).map((item) => ({ name: item.sample, group, value: [item[xKey], item[yKey]] })),
        label: { show: true, position: 'right', formatter: (params) => String((params.data as { name?: string }).name ?? ''), fontSize: 10 },
        emphasis: { focus: 'series', scale: 1.4 }
      }))
    }
  }, [result, pcaAxes])

  const peakAreaOption = useMemo<EChartsOption>(() => ({
    animation: false,
    grid: { left: 70, right: 24, top: 24, bottom: 70 },
    tooltip: { trigger: 'axis', valueFormatter: (value) => number(Number(value)) },
    xAxis: { type: 'category', data: (result?.peakAreaTrend ?? []).map((item) => item.sample), name: '进样顺序', nameLocation: 'middle', nameGap: 44, axisLabel: { rotate: 35 } },
    yAxis: { type: 'value', name: '平均峰面积', scale: true },
    series: [{ type: 'line', name: '平均峰面积', data: (result?.peakAreaTrend ?? []).map((item) => ({ value: item.meanArea, itemStyle: { color: item.kind === 'QC' ? '#555B61' : '#2878B5' } })), symbol: 'circle', symbolSize: 7, lineStyle: { color: '#2878B5' }, markLine: { symbol: 'none', data: [{ yAxis: result?.peakAreaTrend[0]?.mean ?? 0, name: '均值' }, { yAxis: result?.peakAreaTrend[0]?.upper ?? 0, name: '+2 SD' }, { yAxis: result?.peakAreaTrend[0]?.lower ?? 0, name: '-2 SD' }], label: { formatter: '{b}' } } }]
  }), [result])

  const cvOption = useMemo<EChartsOption>(() => {
    const distribution = cvMode === 'qc'
      ? (result?.qcCvDistribution ?? []).map((item) => ({ group: 'QC', cv: item.cv }))
      : (result?.groupCvDistribution ?? [])
    const groups = cvMode === 'qc' ? ['QC'] : [...new Set(distribution.map((item) => item.group))]
    const series: NonNullable<EChartsOption["series"]> = groups.map((group) => {
      const values = distribution.filter((item) => item.group === group).map((item) => item.cv).filter(Number.isFinite).sort((a, b) => a - b)
      return { name: group, type: 'line', showSymbol: false, step: 'end', data: values.map((value, index) => [value, (index + 1) / Math.max(1, values.length)]), lineStyle: { color: cvMode === 'qc' ? '#2878B5' : colors[groups.indexOf(group) % colors.length], width: 2 }, ...(cvMode === 'qc' ? { markLine: { symbol: 'none', data: [{ xAxis: 0.3 }], lineStyle: { color: '#D9534F', type: 'dashed' as const }, label: { formatter: 'CV 30%' } } } : {}) }
    })
    return {
      animation: false,
      grid: { left: 58, right: 20, top: 20, bottom: 52 },
      tooltip: { trigger: 'axis', valueFormatter: (value) => number(Number(value)) },
      legend: { show: cvMode === 'group', bottom: 0 },
      xAxis: { type: 'value', name: cvMode === 'qc' ? 'QC feature CV' : '组内 feature CV', nameLocation: 'middle', nameGap: 30, min: 0 },
      yAxis: { type: 'value', name: '累积比例', min: 0, max: 1, axisLabel: { formatter: (value: number) => `${Math.round(value * 100)}%` } },
      series
    }
  }, [result, cvMode])
  async function chooseFile(): Promise<void> {
    setError('')
    try {
      const paths = await call(window.deg.system.pickFile({ filters: [{ name: 'Excel 工作簿', extensions: ['xlsx', 'xls'] }] }))
      if (!paths.length) return
      setBusy(true)
      const info = await call(window.deg.metabolomics.inspectWorkbook({ filePath: paths[0] }))
      setFilePath(info.filePath)
      setWorkbook(info)
      // ★ 默认选服务端推荐的矩阵表（数值列最多），不是 sheets[0]
      setSheet(info.recommendedSheet || info.sheets[0]?.name || '')
      setResult(null)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  async function run(): Promise<void> {
    setError('')
    /*
     * ★ 先清掉上一次的结果：换一张表（或改正则）重跑失败时，
     *   旧结果留在页面上会让人以为「这张表也算出来了」——
     *   实测就有这种错觉：选到注释表 Sheet1 报错，但下面仍显示着 Sheet3 的 PCA。
     *   宁可让人看到「这次没算出来」，也不要留下对不上的结果。
     */
    setResult(null)
    setBusy(true)
    try {
      const data = await call(window.deg.metabolomics.runQcPca({ filePath, sheet, qcPattern, groupPattern }))
      setResult(data)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Stack spacing={2.5} sx={{ p: { xs: 2, md: 3 }, maxWidth: 1440, mx: 'auto', width: '100%' }}>
      <Box>
        <Typography variant="h5" fontWeight={650}>代谢组样本质控与 PCA</Typography>
        <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>Excel 定量矩阵 · QC 重复性 · 样本整体差异</Typography>
      </Box>
      <Paper variant="outlined" sx={{ p: 2, borderRadius: 1 }}>
        <Stack direction={{ xs: 'column', lg: 'row' }} spacing={1.5} alignItems={{ lg: 'center' }}>
          <Button variant="outlined" onClick={() => void chooseFile()} disabled={busy} sx={{ minWidth: 170 }}>选择 Excel 文件</Button>
          <Typography variant="body2" sx={{ flex: 1, overflowWrap: 'anywhere' }}>{filePath || '尚未选择文件'}</Typography>
          <FormControl size="small" sx={{ minWidth: 180 }} disabled={!workbook || busy}>
            <InputLabel>工作表</InputLabel>
            <Select value={sheet} label="工作表" onChange={(event) => setSheet(event.target.value)}>
              {(workbook?.sheets ?? []).map((item) => <MenuItem key={item.name} value={item.name}>{item.name} ({item.rows} × {item.columns})</MenuItem>)}
            </Select>
          </FormControl>
          <TextField size="small" label="QC 名称正则" value={qcPattern} onChange={(event) => setQcPattern(event.target.value)} sx={{ minWidth: 150 }} />
          <TextField size="small" label="分组正则" value={groupPattern} onChange={(event) => setGroupPattern(event.target.value)} sx={{ minWidth: 170 }} />
          <Button variant="contained" onClick={() => void run()} disabled={!filePath || !sheet || busy} startIcon={busy ? <CircularProgress size={16} color="inherit" /> : undefined}>运行质控与 PCA</Button>
        </Stack>
      </Paper>
      {error && <Alert severity="error">{error}</Alert>}
      {result && <>
        {result.warnings.map((warning) => <Alert severity="warning" key={warning}>{warning}</Alert>)}
        <Stack direction={{ xs: 'column', sm: 'row' }} spacing={1} useFlexGap flexWrap="wrap">
          {[['有效代谢物', result.nFeatures], ['样本', result.nSamples], ['QC', result.nQc], ['实验样本', result.nExperimental], ['QC 平均 CV', `${(result.qcCvSummary[0]?.meanCv * 100).toFixed(2)}%`], ['QC 相关配对', result.qcCorrelation.length]].map(([label, value]) => (
            <Paper key={String(label)} variant="outlined" sx={{ px: 1.5, py: 1, minWidth: 130, borderRadius: 1 }}>
              <Typography variant="caption" color="text.secondary">{label}</Typography><Typography fontWeight={650}>{value}</Typography>
            </Paper>
          ))}
        </Stack>
        <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', lg: '3fr 2fr' }, gap: 2 }}>
          <Paper variant="outlined" sx={{ p: 1.5, borderRadius: 1 }}>
            <Stack direction="row" justifyContent="space-between" alignItems="center" sx={{ px: 1, pt: 0.5 }}>
              <Typography variant="subtitle2">样本 PCA</Typography>
              <Stack direction="row" spacing={0.5} alignItems="center">
                <Typography variant="caption" color="text.secondary">X</Typography>
                <FormControl size="small" sx={{ minWidth: 82 }}><InputLabel id="pca-x-label">X</InputLabel><Select labelId="pca-x-label" label="X" value={pcaAxes[0]} onChange={(event) => { const next = Number(event.target.value); setPcaAxes([next, next === pcaAxes[1] ? (next + 1) % 3 : pcaAxes[1]]) }}>{['PC1', 'PC2', 'PC3'].map((label, index) => <MenuItem value={index} key={label}>{label}</MenuItem>)}</Select></FormControl>
                <Typography variant="caption" color="text.secondary">Y</Typography>
                <FormControl size="small" sx={{ minWidth: 82 }}><InputLabel id="pca-y-label">Y</InputLabel><Select labelId="pca-y-label" label="Y" value={pcaAxes[1]} onChange={(event) => { const next = Number(event.target.value); setPcaAxes([next === pcaAxes[0] ? (next + 1) % 3 : pcaAxes[0], next]) }}>{['PC1', 'PC2', 'PC3'].map((label, index) => <MenuItem value={index} key={label}>{label}</MenuItem>)}</Select></FormControl>
              </Stack>
            </Stack>
            <ChartHost option={pcaOption} height={350} />
            {/* 预处理写进图下注释：客户会拿这张图去投稿，必须知道纵横向差异是怎么来的 */}
            <Typography variant="caption" color="text.secondary" sx={{ display: 'block', px: 1, pt: 0.5 }}>
              预处理：{result?.preprocessing}。QC 为三角点、独立配色。
            </Typography>
          </Paper>
          <Paper variant="outlined" sx={{ p: 1.5, borderRadius: 1 }}>
            <Stack direction="row" justifyContent="space-between" alignItems="center" sx={{ px: 1, pt: 0.5 }}>
              <Typography variant="subtitle2">CV 累积分布</Typography>
              <ToggleButtonGroup size="small" exclusive value={cvMode} onChange={(_, value: 'qc' | 'group' | null) => { if (value) setCvMode(value) }} aria-label="CV 图表类型">
                <ToggleButton value="qc">QC 重复性</ToggleButton>
                <ToggleButton value="group">实验组内</ToggleButton>
              </ToggleButtonGroup>
            </Stack>
            <ChartHost option={cvOption} height={350} />
          </Paper>
          <Paper variant="outlined" sx={{ p: 1.5, borderRadius: 1, gridColumn: { lg: '1 / -1' } }}><Typography variant="subtitle2" sx={{ px: 1, pt: 0.5 }}>进样顺序峰面积趋势</Typography><ChartHost option={peakAreaOption} height={320} /></Paper>
        </Box>
        <Paper variant="outlined" sx={{ borderRadius: 1, overflow: 'hidden' }}>
          <Typography variant="subtitle2" sx={{ p: 1.5 }}>样本质控指标</Typography>
          <Box sx={{ overflowX: 'auto' }}><Table size="small"><TableHead><TableRow>{['样本', '类别', '分组', '均值', 'SD', 'CV', '总信号'].map((head) => <TableCell key={head}>{head}</TableCell>)}</TableRow></TableHead><TableBody>
            {result.samples.map((sample) => <TableRow key={sample.sample} hover><TableCell>{sample.sample}</TableCell><TableCell>{sample.kind === 'QC' ? 'QC' : '实验样本'}</TableCell><TableCell>{sample.group}</TableCell><TableCell>{number(sample.mean)}</TableCell><TableCell>{number(sample.sd)}</TableCell><TableCell>{(sample.cv * 100).toFixed(2)}%</TableCell><TableCell>{number(sample.totalSignal)}</TableCell></TableRow>)}
          </TableBody></Table></Box>
        </Paper>
        <Paper variant="outlined" sx={{ borderRadius: 1, overflow: 'hidden' }}>
          <Typography variant="subtitle2" sx={{ p: 1.5 }}>QC Spearman 相关性</Typography>
          <Box sx={{ overflowX: 'auto' }}><Table size="small"><TableHead><TableRow>{['QC 样本 1', 'QC 样本 2', 'Spearman ρ'].map((head) => <TableCell key={head}>{head}</TableCell>)}</TableRow></TableHead><TableBody>
            {result.qcCorrelation.map((pair) => <TableRow key={`${pair.sample1}-${pair.sample2}`}><TableCell>{pair.sample1}</TableCell><TableCell>{pair.sample2}</TableCell><TableCell>{pair.correlation.toFixed(4)}</TableCell></TableRow>)}
          </TableBody></Table></Box>
        </Paper>
      </>}
    </Stack>
  )
}





