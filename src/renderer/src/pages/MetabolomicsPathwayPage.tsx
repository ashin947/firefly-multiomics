/**
 * 代谢组 · 通路图（Pathview）。
 *
 * ## 这一页最容易让人失望的地方，先说清楚
 *
 * KEGG 通路图只认 **KEGG 自己的 ID**：基因要 Entrez、化合物要 C 号。
 * 用户粘进来的一列基因名（TP53）或代谢物名（Dulcisisoflavone）大部分对不上，
 * 结果就是"出图成功但图上啥也没有"。所以：
 *
 *   · 图上方常驻一行提示：化合物按 KEGG C 号映射，名称需能对上 KEGG 化合物名；
 *   · 图下明确写「本次映射上 N/M」；有失败项时可展开看清单；
 *   · 一条都没映射上时后端直接报 E_PATHWAY_NO_MAPPING，不出白图。
 *
 * ## 底图来源要说出来
 *
 * 内置（离线可用）/ 本地缓存 / 本次联网下载 —— 客户的机器可能没有外网，
 * 让他知道这张图是哪来的，比让他猜"为什么别人能画我不能"有用得多。
 */
import { useEffect, useMemo, useState } from 'react'
import Alert from '@mui/material/Alert'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import Card from '@mui/material/Card'
import Divider from '@mui/material/Divider'
import FormControl from '@mui/material/FormControl'
import FormControlLabel from '@mui/material/FormControlLabel'
import InputLabel from '@mui/material/InputLabel'
import MenuItem from '@mui/material/MenuItem'
import Select from '@mui/material/Select'
import Stack from '@mui/material/Stack'
import Switch from '@mui/material/Switch'
import TextField from '@mui/material/TextField'
import Typography from '@mui/material/Typography'
import PlayArrowIcon from '@mui/icons-material/PlayArrow'
import type { PathwayEntryItem, PathwayResult, PathwaySummaryEntry } from '@shared/types/pathway'
import { call } from '../utils/ipc'

const SPECIES = [
  { id: 'hsa', name: '人类 (hsa)' },
  { id: 'mmu', name: '小鼠 (mmu)' },
  { id: 'osa', name: '水稻 (osa)' }
]

/** 解析「两列文本」：`ID<TAB或逗号或空格>数值`，没有数值默认 1 */
function parsePairs(text: string): { items: PathwayEntryItem[]; bad: string[] } {
  const items: PathwayEntryItem[] = []
  const bad: string[] = []
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (!line) continue
    const cells = line.split(/[\t,;]+|\s{2,}/).map((cell) => cell.trim()).filter(Boolean)
    const id = cells[0]
    if (!id) continue
    const value = cells.length > 1 ? Number(cells[1]) : 1
    if (!Number.isFinite(value)) {
      bad.push(line)
      continue
    }
    items.push({ id, value })
  }
  return { items, bad }
}

export function MetabolomicsPathwayPage(): JSX.Element {
  const [species, setSpecies] = useState('hsa')
  const [pathways, setPathways] = useState<PathwaySummaryEntry[]>([])
  const [pathwayId, setPathwayId] = useState('00010')
  const [geneText, setGeneText] = useState('')
  const [cpdText, setCpdText] = useState('')
  const [geneIdType, setGeneIdType] = useState<'entrez' | 'symbol'>('entrez')
  const [cpdIdType, setCpdIdType] = useState<'kegg' | 'name'>('kegg')
  const [allowDownload, setAllowDownload] = useState(true)
  const [result, setResult] = useState<PathwayResult | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [showMapping, setShowMapping] = useState(false)
  const [importNote, setImportNote] = useState('')

  useEffect(() => {
    void (async () => {
      try {
        setPathways(await call(window.deg.metabolomics.listPathways()))
      } catch {
        // 清单读不到不影响手填通路号，界面上会提示"可手动输入"
        setPathways([])
      }
    })()
  }, [])

  const builtIn = useMemo(() => pathways.filter((item) => item.species === species), [pathways, species])
  const genes = useMemo(() => parsePairs(geneText), [geneText])
  const metabolites = useMemo(() => parsePairs(cpdText), [cpdText])

  /**
   * 从差异结果导入。
   *
   * ★ 只导入**显著**的行（DE 按该次运行的 |logFC| 阈值、代谢组按 Trend≠ns），
   *   并且把来源写出来 —— 用户需要知道"这两列数是从哪次分析来的"。
   *   符号/名称映射不上的不在这里丢弃，交给后端统一列进失败清单。
   */
  const importFromResult = async (kind: 'gene' | 'cpd'): Promise<void> => {
    setError('')
    setImportNote('')
    try {
      const data =
        kind === 'gene'
          ? await call(window.deg.metabolomics.pathwayGeneCandidates())
          : await call(window.deg.metabolomics.pathwayMetaboliteCandidates())
      if (data.items.length === 0) {
        setError(kind === 'gene' ? '最近一次差异表达结果里没有达阈值的基因。' : '最近一次代谢组差异结果里没有显著的代谢物。')
        return
      }
      const text = data.items.map((item) => `${item.id}\t${item.value}`).join('\n')
      if (kind === 'gene') {
        setGeneText(text)
        setGeneIdType('symbol')
      } else {
        setCpdText(text)
        setCpdIdType('name')
      }
      setImportNote(`已从 ${data.source} 导入 ${data.items.length} 行（跳过 ${data.skipped} 行）`)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }

  /** 上传两列 CSV/TXT（id + value，可带表头） */
  const upload = async (kind: 'gene' | 'cpd'): Promise<void> => {
    setError('')
    try {
      const picked = await call(window.deg.system.pickFile({ filters: [{ name: '两列表格', extensions: ['csv', 'txt', 'tsv'] }] }))
      const file = picked[0]
      if (!file) return
      const rows = await call(window.deg.system.readTextFile({ path: file }))
      const lines = rows.replace(/\r\n/g, '\n').split('\n').filter((line) => line.trim())
      // 首行若是表头（第二列不是数字）就跳过
      const first = lines[0]?.split(/[\t,]/) ?? []
      const hasHeader = first.length > 1 && !Number.isFinite(Number(first[1]))
      const body = hasHeader ? lines.slice(1) : lines
      const parsed = body.map((line) => {
        const cells = line.split(/[\t,]/)
        const value = Number(cells[1])
        return `${cells[0].trim()}\t${Number.isFinite(value) ? value : 1}`
      })
      if (kind === 'gene') setGeneText(parsed.join('\n'))
      else setCpdText(parsed.join('\n'))
      setImportNote(`已上传 ${parsed.length} 行`)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }

  const run = async (): Promise<void> => {
    setError('')
    setResult(null)
    setBusy(true)
    try {
      const data = await call(
        window.deg.metabolomics.runPathway({
          species,
          pathwayId,
          genes: genes.items,
          metabolites: metabolites.items,
          geneIdType,
          cpdIdType,
          allowDownload
        })
      )
      setResult(data)
      setShowMapping(false)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  const failed = result?.mapping.filter((row) => !row.ok) ?? []
  const canRun = Boolean(pathwayId) && !busy

  return (
    <Stack spacing={2.5} sx={{ p: { xs: 2, md: 3 }, maxWidth: 1440, mx: 'auto', width: '100%' }}>
      <Box>
        <Typography variant="h5" fontWeight={650}>通路图（Pathview）</Typography>
        <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
          把基因表达与代谢物丰度画到 KEGG 通路图上 · 核心通路已随软件内置，可离线使用
        </Typography>
      </Box>

      <Card variant="outlined" sx={{ p: 2 }}>
        <Stack spacing={1.5}>
          <Stack direction={{ xs: 'column', lg: 'row' }} spacing={1.5} alignItems={{ lg: 'center' }}>
            <FormControl size="small" sx={{ minWidth: 160 }}>
              <InputLabel>物种</InputLabel>
              <Select value={species} label="物种" onChange={(event) => setSpecies(event.target.value)}>
                {SPECIES.map((item) => (
                  <MenuItem key={item.id} value={item.id}>{item.name}</MenuItem>
                ))}
              </Select>
            </FormControl>
            <FormControl size="small" sx={{ minWidth: 320 }} disabled={builtIn.length === 0}>
              <InputLabel>内置通路</InputLabel>
              <Select
                value={builtIn.some((item) => item.pathwayId === pathwayId) ? pathwayId : ''}
                label="内置通路"
                onChange={(event) => setPathwayId(event.target.value)}
                displayEmpty
              >
                {builtIn.length === 0 && <MenuItem value="">该物种没有内置清单，请手动填通路号</MenuItem>}
                {builtIn.map((item) => (
                  <MenuItem key={item.id} value={item.pathwayId}>
                    {item.id} · {item.name}
                  </MenuItem>
                ))}
              </Select>
            </FormControl>
            <TextField
              size="small"
              label="通路号（5 位）"
              value={pathwayId}
              onChange={(event) => setPathwayId(event.target.value.replace(/\D/g, '').slice(0, 5))}
              sx={{ width: 150 }}
              helperText={`完整编号：${species}${pathwayId}`}
            />
            <FormControlLabel
              control={<Switch size="small" checked={allowDownload} onChange={(event) => setAllowDownload(event.target.checked)} />}
              label={<Typography sx={{ fontSize: 11.5 }}>允许联网下载未内置的底图</Typography>}
            />
          </Stack>

          <Typography variant="caption" color="text.secondary">
            化合物按 KEGG C 号映射；名称需能对上 KEGG 化合物名，未匹配的不会出现在图上。
          </Typography>

          <Stack direction={{ xs: 'column', lg: 'row' }} spacing={2}>
            <Box sx={{ flex: 1 }}>
              <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 0.5 }}>
                <Typography variant="subtitle2">基因（可空）</Typography>
                <FormControl size="small" sx={{ minWidth: 120 }}>
                  <Select value={geneIdType} onChange={(event) => setGeneIdType(event.target.value as 'entrez' | 'symbol')}>
                    <MenuItem value="entrez">Entrez ID</MenuItem>
                    <MenuItem value="symbol">Symbol</MenuItem>
                  </Select>
                </FormControl>
                {genes.items.length > 0 && <Typography variant="caption" color="text.secondary">{genes.items.length} 行</Typography>}
                <Button size="small" onClick={() => void importFromResult('gene')}>从差异结果导入</Button>
                <Button size="small" onClick={() => void upload('gene')}>上传 CSV</Button>
              </Stack>
              <TextField
                multiline
                minRows={5}
                fullWidth
                placeholder={'3098\t1.5\n5213\t2.0\n（每行：ID + 数值，缺数值按 1）'}
                value={geneText}
                onChange={(event) => setGeneText(event.target.value)}
                sx={{ '& textarea': { fontFamily: 'monospace', fontSize: 12 } }}
              />
              {genes.bad.length > 0 && (
                <Typography variant="caption" color="error" sx={{ display: 'block', mt: 0.5 }}>
                  {genes.bad.length} 行数值解析失败（已忽略）：{genes.bad.slice(0, 3).join(' / ')}
                </Typography>
              )}
            </Box>
            <Box sx={{ flex: 1 }}>
              <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 0.5 }}>
                <Typography variant="subtitle2">代谢物（可空）</Typography>
                <FormControl size="small" sx={{ minWidth: 130 }}>
                  <Select value={cpdIdType} onChange={(event) => setCpdIdType(event.target.value as 'kegg' | 'name')}>
                    <MenuItem value="kegg">KEGG C 号</MenuItem>
                    <MenuItem value="name">化合物名称</MenuItem>
                  </Select>
                </FormControl>
                {metabolites.items.length > 0 && (
                  <Typography variant="caption" color="text.secondary">{metabolites.items.length} 行</Typography>
                )}
                <Button size="small" onClick={() => void importFromResult('cpd')}>从差异结果导入</Button>
                <Button size="small" onClick={() => void upload('cpd')}>上传 CSV</Button>
              </Stack>
              <TextField
                multiline
                minRows={5}
                fullWidth
                placeholder={'C00031\t1.2\nC00022\t-1.1\n（C 号或 KEGG 化合物名）'}
                value={cpdText}
                onChange={(event) => setCpdText(event.target.value)}
                sx={{ '& textarea': { fontFamily: 'monospace', fontSize: 12 } }}
              />
              {metabolites.bad.length > 0 && (
                <Typography variant="caption" color="error" sx={{ display: 'block', mt: 0.5 }}>
                  {metabolites.bad.length} 行数值解析失败（已忽略）
                </Typography>
              )}
            </Box>
          </Stack>

          <Stack direction="row" spacing={1.5} alignItems="center">
            <Button variant="contained" startIcon={<PlayArrowIcon />} onClick={() => void run()} disabled={!canRun}>
              {busy ? '绘制中…' : '绘制通路图'}
            </Button>
            <Typography variant="caption" color="text.secondary">
              基因与代谢物都为空时不建议运行（图会全白）
            </Typography>
          </Stack>
        </Stack>
      </Card>

      {importNote && <Alert severity="info" onClose={() => setImportNote('')}>{importNote}</Alert>}
      {error && <Alert severity="error">{error}</Alert>}
      {result?.warnings.map((warning) => (
        <Alert severity="warning" key={warning}>{warning}</Alert>
      ))}

      {result && (
        <Card variant="outlined" sx={{ p: 2 }}>
          <Stack direction="row" alignItems="center" justifyContent="space-between" sx={{ mb: 1 }}>
            <Typography variant="subtitle2">
              {result.pathwayId} · 基因 {result.nGenesMapped}/{result.nGenesIn} · 代谢物 {result.nMetabolitesMapped}/{result.nMetabolitesIn}
            </Typography>
            <Typography variant="caption" color="text.secondary">
              图片来源：{result.imageSource === 'local' ? '内置 / 本地缓存（离线可用）' : '本次联网下载'}
            </Typography>
          </Stack>
          {result.nMetabolitesIn > 0 && result.nMetabolitesMapped < result.nMetabolitesIn && (
            <Alert severity="warning" sx={{ mb: 1, fontSize: 11.5 }}>
              本次只映射上 {result.nMetabolitesMapped}/{result.nMetabolitesIn} 个代谢物 —— 没对上的不会出现在图上。
            </Alert>
          )}
          {result.image ? (
            <Box component="img" src={result.image} alt={result.pathwayId} sx={{ width: '100%', height: 'auto', border: '1px solid #E5E7EB' }} />
          ) : (
            <Alert severity="info">图未生成，详见运行日志。</Alert>
          )}
          <Divider sx={{ my: 1.5 }} />
          <Stack direction="row" spacing={1} alignItems="center">
            <Typography variant="caption" color="text.secondary">
              映射成功 {result.mapping.filter((row) => row.ok).length} / {result.mapping.length}
              {failed.length > 0 ? `，失败 ${failed.length}` : ''}
            </Typography>
            {failed.length > 0 && (
              <Button size="small" onClick={() => setShowMapping((value) => !value)}>
                {showMapping ? '收起失败清单' : '查看失败清单'}
              </Button>
            )}
          </Stack>
          {showMapping && (
            <Box sx={{ mt: 1, maxHeight: 220, overflow: 'auto' }}>
              {failed.map((row) => (
                <Typography key={`${row.type}-${row.input}`} sx={{ fontSize: 11, fontFamily: 'monospace' }}>
                  {row.type === 'gene' ? '基因' : '代谢物'} {row.input} —— 未映射
                </Typography>
              ))}
            </Box>
          )}
        </Card>
      )}
    </Stack>
  )
}
