import { useState } from 'react'
import Table from '@mui/material/Table'
import TableBody from '@mui/material/TableBody'
import TableCell from '@mui/material/TableCell'
import TableContainer from '@mui/material/TableContainer'
import TableHead from '@mui/material/TableHead'
import TableRow from '@mui/material/TableRow'
import Alert from '@mui/material/Alert'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import Card from '@mui/material/Card'
import CircularProgress from '@mui/material/CircularProgress'
import MenuItem from '@mui/material/MenuItem'
import Stack from '@mui/material/Stack'
import TextField from '@mui/material/TextField'
import Typography from '@mui/material/Typography'
import FolderOpenIcon from '@mui/icons-material/FolderOpen'
import PlayArrowIcon from '@mui/icons-material/PlayArrow'
import DownloadIcon from '@mui/icons-material/Download'
import type { ScrnaAUCellRequest, ScrnaAUCellResult } from '@shared/types/scrna-aucell'
import { call } from '../../utils/ipc'
import { useRPackageStatus } from '../../hooks/useRPackageStatus'
import { toUiError, type UiError } from '../common/ErrorAlert'
import { FigureImage } from '../common/FigureImage'

interface Props {
  progress: { pct: number; msg: string } | null
  beginRun: () => void
  endRun: () => void
  onError: (error: UiError | null) => void
}

export function StepAUCell({ progress, beginRun, endRun, onError }: Props): JSX.Element {
  const [objectPath, setObjectPath] = useState('')
  const [gmtPath, setGmtPath] = useState('')
  const [input, setInput] = useState<Record<string, unknown> | null>(null)
  const [result, setResult] = useState<ScrnaAUCellResult | null>(null)
  const [geneSet, setGeneSet] = useState('')
  const [assay, setAssay] = useState('RNA')
  const [layer, setLayer] = useState('data')
  const [reduction, setReduction] = useState('umap')
  const [labelColumn, setLabelColumn] = useState('')
  const [busy, setBusy] = useState(false)

  const pick = async (kind: 'object' | 'gmt'): Promise<void> => {
    try {
      const paths = await call(window.deg.system.pickFile({
        filters: kind === 'object'
          ? [{ name: 'Seurat RDS', extensions: ['rds'] }]
          : [{ name: 'GMT gene sets', extensions: ['gmt'] }],
        multi: false
      }))
      const selected = paths[0]
      if (!selected) return
      if (kind === 'object') setObjectPath(selected)
      else setGmtPath(selected)
      setInput(null)
      setResult(null)
      if (kind === 'object' && gmtPath || kind === 'gmt' && objectPath) {
        const loaded = kind === 'object' ? selected : objectPath
        const gmt = kind === 'gmt' ? selected : gmtPath
        const info = await call(window.deg.scrna.aucellInspect({ objectPath: loaded, gmtPath: gmt }))
        setInput(info)
        const geneSets = Array.isArray(info.geneSetNames) ? info.geneSetNames.map(String) : []
        setGeneSet(geneSets[0] ?? '')
        const assays = Array.isArray(info.assays) ? info.assays as { name: string; layers: string[] }[] : []
        const chosen = assays.find((item) => item.name === 'RNA') ?? assays[0]
        if (chosen) {
          setAssay(chosen.name)
          setLayer(chosen.layers.includes('data') ? 'data' : chosen.layers[0] ?? 'data')
        }
        const reductions = Array.isArray(info.reductions) ? info.reductions.map(String) : []
        setReduction(reductions.includes('umap') ? 'umap' : reductions[0] ?? '')
      }
    } catch (err) { onError(toUiError(err)) }
  }

  const run = async (): Promise<void> => {
    if (!input || !objectPath || !gmtPath || !geneSet) return
    setBusy(true); beginRun(); onError(null)
    try {
      const request: ScrnaAUCellRequest = { objectPath, gmtPath, geneSet, assay, layer, reduction, labelColumn, pointSize: 0.35 }
      setResult(await call(window.deg.scrna.aucell(request)))
    } catch (err) { onError(toUiError(err)) }
    finally { endRun(); setBusy(false) }
  }

  const exportScores = async (): Promise<void> => {
    if (!result) return
    try {
      const outPath = await call(window.deg.system.saveFile({ defaultName: 'aucell_scores.csv', filters: [{ name: 'CSV', extensions: ['csv'] }] }))
      if (outPath) {
        await call(window.deg.scrna.exportAUCellScores({ scoresCsvPath: result.scoresCsvPath, outPath }))
        await call(window.deg.system.revealPath({ path: outPath }))
      }
    } catch (err) { onError(toUiError(err)) }
  }

  /*
   * ★ AUCell 的可用性走共享 hook（与 CytoTRACE 同一套判定）。
   *
   * 移植包只带过来 AUCell / GSEABase / R.utils / R.oo / R.methodsS3 五个包，
   * 但 GSEABase 的 Depends 里有 `annotate`（只在 Bioconductor）没带 —— 于是
   * `library(AUCell)` 直接失败，报的还是「找不到 annotate」，不是「找不到 AUCell」。
   * 卡片上要写清缺哪个依赖，否则用户会去重装 AUCell，然后一无所获。
   */
  const aucell = useRPackageStatus(['AUCell', 'GSEABase'], 'AUCell')
  const aucellReady = aucell.ready
  const aucellBlockedReason = aucell.reason

  const choices = (key: string): string[] => Array.isArray(input?.[key]) ? (input?.[key] as string[]).map(String) : []
  const geneSets = choices('geneSetNames')
  const assayItems = Array.isArray(input?.assays) ? input?.assays as { name: string; layers: string[] }[] : []
  const layers = assayItems.find((item) => item.name === assay)?.layers ?? []
  const columns = choices('metadataColumns')
  const reductions = choices('reductions')

  return <Stack spacing={2}>
    <Card variant="outlined" sx={{ p: 2 }}>
      <Typography variant="h3" sx={{ mb: 1 }}>AUCell 基因集活性</Typography>
      {!aucellReady && <Alert severity="warning" sx={{ mb: 1.25, fontSize: 11.5 }}>{aucellBlockedReason}</Alert>}
      <Stack spacing={1.25}>
        <Stack direction="row" spacing={1} alignItems="center"><Button startIcon={<FolderOpenIcon />} variant="outlined" size="small" onClick={() => void pick('object')}>选择 Seurat 对象</Button><Typography variant="caption" sx={{ wordBreak: 'break-all' }}>{objectPath || '未选择'}</Typography></Stack>
        <Stack direction="row" spacing={1} alignItems="center"><Button startIcon={<FolderOpenIcon />} variant="outlined" size="small" onClick={() => void pick('gmt')}>选择 GMT</Button><Typography variant="caption" sx={{ wordBreak: 'break-all' }}>{gmtPath || '未选择'}</Typography></Stack>
        {input && <Stack direction="row" spacing={1} useFlexGap flexWrap="wrap">
          <TextField select size="small" label="Gene set" value={geneSet} onChange={(e) => setGeneSet(e.target.value)} sx={{ minWidth: 220 }}>{geneSets.map((name) => <MenuItem key={name} value={name}>{name}</MenuItem>)}</TextField>
          <TextField select size="small" label="Assay" value={assay} onChange={(e) => setAssay(e.target.value)} sx={{ minWidth: 110 }}>{assayItems.map((item) => <MenuItem key={item.name} value={item.name}>{item.name}</MenuItem>)}</TextField>
          <TextField select size="small" label="Layer" value={layer} onChange={(e) => setLayer(e.target.value)} sx={{ minWidth: 110 }}>{layers.map((name) => <MenuItem key={name} value={name}>{name}</MenuItem>)}</TextField>
          <TextField select size="small" label="Reduction" value={reduction} onChange={(e) => setReduction(e.target.value)} sx={{ minWidth: 120 }}>{reductions.map((name) => <MenuItem key={name} value={name}>{name}</MenuItem>)}</TextField>
          <TextField select size="small" label="标签列" value={labelColumn} onChange={(e) => setLabelColumn(e.target.value)} sx={{ minWidth: 150 }}><MenuItem value="">无</MenuItem>{columns.map((name) => <MenuItem key={name} value={name}>{name}</MenuItem>)}</TextField>
          <Button variant="contained" size="small" startIcon={<PlayArrowIcon />} disabled={busy || !geneSet || !reduction || !aucellReady} title={aucellReady ? undefined : aucellBlockedReason} onClick={() => void run()}>{busy ? '运行中' : '运行 AUCell'}</Button>
          {result && <Button variant="outlined" size="small" startIcon={<DownloadIcon />} onClick={() => void exportScores()}>导出分数 CSV</Button>}
        </Stack>}
      </Stack>
      {busy && <Box sx={{ mt: 1.5 }}><CircularProgress size={16} /><Typography variant="caption" sx={{ ml: 1 }}>{progress?.msg ?? 'AUCell 计算中'}</Typography></Box>}
      {!input && <Alert severity="info" sx={{ mt: 1.5 }}>选择 Seurat RDS 和 GMT 文件以读取可用参数。</Alert>}
      {input && <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1 }}>对象细胞数：{String(input.nCells ?? '-')} · GMT 基因集：{geneSets.length}</Typography>}
      {result && <Typography variant="body2" sx={{ mt: 1 }}>匹配基因 {result.nMatchedGenes}/{result.nSetGenes} · AUC 中位数 {result.scoreMedian.toFixed(4)} · 均值 {result.scoreMean.toFixed(4)}</Typography>}
      {result && result.groupSummary.length > 0 && <Box sx={{ mt: 1.5, maxWidth: 720 }}>
        <Typography variant="subtitle2" sx={{ mb: 0.5 }}>{'\u5206\u7ec4 AUCell \u5747\u503c (SE)'}</Typography>
        <TableContainer><Table size="small"><TableHead><TableRow><TableCell>{'\u5206\u7ec4'}</TableCell><TableCell align="right">{'\u7ec6\u80de\u6570'}</TableCell><TableCell align="right">{'\u5747\u503c AUC'}</TableCell><TableCell align="right">SE</TableCell></TableRow></TableHead><TableBody>{result.groupSummary.map((row) => <TableRow key={row.group}><TableCell>{row.group}</TableCell><TableCell align="right">{row.cells}</TableCell><TableCell align="right">{row.mean.toFixed(4)}</TableCell><TableCell align="right">{row.se.toFixed(4)}</TableCell></TableRow>)}</TableBody></Table></TableContainer>
      </Box>}
    </Card>
    {result?.plots.map((plot) => plot.dataUrl && <FigureImage key={plot.id} src={plot.dataUrl} alt={plot.caption} file={plot.file} />)}
  </Stack>
}
