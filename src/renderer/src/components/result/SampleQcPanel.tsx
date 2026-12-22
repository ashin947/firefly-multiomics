import { useMemo, useState } from 'react'
import DownloadIcon from '@mui/icons-material/FileDownloadOutlined'
import Alert from '@mui/material/Alert'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import Card from '@mui/material/Card'
import IconButton from '@mui/material/IconButton'
import Stack from '@mui/material/Stack'
import Tooltip from '@mui/material/Tooltip'
import Typography from '@mui/material/Typography'
import { SampleQcPlotPreview } from '../charts/SampleQcPlotPreview'
import { PlotExportDialog, type ExportFormat } from './PlotExportDialog'
import type { ExportSize } from '../charts/ChartHost'
import type { SampleQcResult } from '@shared/types/sampleQc'
import type { SampleQcPlotRequest } from '@shared/types/ipc-contract'
import { call, normalizeError } from '../../utils/ipc'

export function SampleQcPanel(): JSX.Element {
  const [result, setResult] = useState<(SampleQcResult & { qcId: string }) | null>(null)
  const [busy, setBusy] = useState(false)
  const [exportBusy, setExportBusy] = useState(false)
  const [exportOpen, setExportOpen] = useState(false)
  const [exportKind, setExportKind] = useState<SampleQcPlotRequest['kind']>('pca')
  const [error, setError] = useState('')
  const [toast, setToast] = useState('')

  const run = async (): Promise<void> => {
    setBusy(true)
    setError('')
    try { setResult(await call(window.deg.data.sampleQc())) }
    catch (e) { setError(normalizeError(e).message) }
    finally { setBusy(false) }
  }

  const exportCsv = async (): Promise<void> => {
    if (!result) return
    try {
      const outPath = await call(window.deg.system.saveFile({ defaultName: 'sample_qc.csv', filters: [{ name: 'CSV 表格', extensions: ['csv'] }] }))
      if (!outPath) return
      await call(window.deg.data.exportSampleQc({ qcId: result.qcId, outPath }))
      setToast(`已导出：${outPath}`)
    } catch (e) { setError(normalizeError(e).message) }
  }

  const plotRequest = useMemo(() => result ? (kind: SampleQcPlotRequest['kind'], size = { widthIn: 7, heightIn: 4.5, dpi: 300 }): SampleQcPlotRequest => ({
    kind,
    samples: result.samples.map(({ sample, group }) => ({ sample, group })),
    pca: result.pca,
    correlations: result.correlations,
    varianceExplained: result.varianceExplained,
    ...size,
    preview: true
  }) : null, [result])

  const exportPlot = async (format: ExportFormat, size: ExportSize): Promise<void> => {
    if (!plotRequest) return
    setExportBusy(true)
    setError('')
    try {
      const name = `sample-qc-${exportKind}-${new Date().toISOString().slice(0, 10)}.${format}`
      const outPath = await call(window.deg.system.saveFile({
        defaultName: name,
        filters: [{ name: format === 'pdf' ? 'PDF 矢量图' : 'PNG 图片', extensions: [format] }]
      }))
      if (!outPath) return
      const exported = await call(window.deg.plot.sampleQc({ ...plotRequest(exportKind, size), preview: false, format, outPath }))
      if ('outPath' in exported) setToast(`已导出：${exported.outPath}`)
    } catch (e) { setError(normalizeError(e).message) }
    finally { setExportBusy(false); setExportOpen(false) }
  }

  const samples = result?.samples ?? []
  return <Card variant="outlined" sx={{ p: 2, mb: 2 }}>
    <Stack direction="row" justifyContent="space-between" alignItems="center" sx={{ mb: 1 }}>
      <Box><Typography variant="h3">样本 QC</Typography><Typography variant="body2" color="text.secondary">样本质量指标、PCA 与样本相关性</Typography></Box>
      <Stack direction="row" spacing={1}><Button size="small" variant="outlined" disabled={busy} onClick={() => void run()}>{busy ? '运行中…' : result ? '重新运行' : '运行 QC'}</Button>{result && <Button size="small" disabled={busy} onClick={() => void exportCsv()}>导出 QC 表</Button>}</Stack>
    </Stack>
    {error && <Alert severity="error" sx={{ mb: 1 }}>{error}</Alert>}{toast && <Alert severity="success" onClose={() => setToast('')} sx={{ mb: 1, wordBreak: 'break-all' }}>{toast}</Alert>}
    {result && <>
      {result.warnings.map((warning) => <Alert key={warning} severity="warning" sx={{ mb: 1 }}>{warning}</Alert>)}
      <Box sx={{ overflowX: 'auto', mb: 1 }}><table style={{ borderCollapse: 'collapse', width: '100%', fontSize: 12 }}><thead><tr>{['样本','分组','文库大小','检出基因','表达中位数','零值比例','缺失比例'].map((h) => <th key={h} style={{ textAlign: 'left', padding: 7, borderBottom: '1px solid #ddd' }}>{h}</th>)}</tr></thead><tbody>{samples.map((s) => <tr key={s.sample}>{[s.sample,s.group,result.dataType === 'counts' ? s.librarySize.toLocaleString() : '不适用',s.detectedGenes.toLocaleString(),s.medianExpression.toPrecision(4),`${(s.zeroFraction*100).toFixed(1)}%`,`${(s.missingFraction*100).toFixed(1)}%`].map((v,i) => <td key={i} style={{ padding: 7, borderBottom: '1px solid #eee' }}>{v}</td>)}</tr>)}</tbody></table></Box>
      {plotRequest && <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 320px), 1fr))', gap: 1 }}>
        {([['pca', 'PCA'], ['correlation', '样本相关性']] as const).map(([kind, title]) => <Box key={kind} sx={{ minWidth: 0 }}>
          <Stack direction="row" alignItems="center" justifyContent="space-between"><Typography variant="subtitle2">{title}</Typography><Tooltip title={`导出${title}图为 PNG 或矢量 PDF`}><span><IconButton size="small" aria-label={`导出${title}图`} disabled={exportBusy || samples.length < 2} onClick={() => { setExportKind(kind); setExportOpen(true) }}><DownloadIcon fontSize="small" /></IconButton></span></Tooltip></Stack>
          <SampleQcPlotPreview request={plotRequest(kind)} title={title} />
        </Box>)}
      </Box>}
    </>}
    <PlotExportDialog open={exportOpen} busy={exportBusy} onClose={() => setExportOpen(false)} onConfirm={(format, size) => void exportPlot(format, size)} />
  </Card>
}
