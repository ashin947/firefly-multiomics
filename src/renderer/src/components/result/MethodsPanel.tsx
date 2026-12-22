/**
 * 结果页的「方法描述」卡片。
 *
 * 数据来源只有一个：**该次运行的快照**（`AnalysisSnapshot`），不是界面当前的下拉框。
 * 用户跑完 limma 再改成 DESeq2 但没点运行，这里必须仍然是 limma —— 否则就是给论文
 * 写了个没跑过的方法。软件版本取自 R 探测结果（`RRuntimeInfo.packages` 的 version，
 * 来自 `packageVersion()`），不硬编码。
 */
import { useMemo, useState } from 'react'
import ContentCopyOutlinedIcon from '@mui/icons-material/ContentCopyOutlined'
import SaveOutlinedIcon from '@mui/icons-material/SaveOutlined'
import Alert from '@mui/material/Alert'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import Card from '@mui/material/Card'
import Stack from '@mui/material/Stack'
import Typography from '@mui/material/Typography'
import type { AnalysisSnapshot, ProjectMeta } from '@shared/types/project'
import { buildAnalysisMethods, runFromAnalysis, sectionsToText, type MethodContext } from '../../utils/method'
import { useRuntimeStore } from '../../store/runtimeStore'
import { call, normalizeError } from '../../utils/ipc'

/** R 包版本：来自运行时探测（`packageVersion`），不是写死的 */
function softwareVersions(info: { packages?: { name: string; version?: string | null; ok: boolean }[] } | null): Record<string, string> {
  const map: Record<string, string> = {}
  for (const pkg of info?.packages ?? []) {
    if (pkg.ok && pkg.version) map[pkg.name] = pkg.version
  }
  return map
}

export function MethodsPanel({ snapshot, meta }: { snapshot: AnalysisSnapshot | null; meta: ProjectMeta | null }): JSX.Element | null {
  const runtime = useRuntimeStore((state) => state.info)
  const [message, setMessage] = useState('')

  const section = useMemo(() => {
    if (!snapshot) return null
    const context: MethodContext = {
      project: {
        species: meta?.species,
        dataType: meta?.dataType,
        sampleCount: meta?.dataset?.sampleCount
      },
      software: softwareVersions(runtime)
    }
    return buildAnalysisMethods(runFromAnalysis(snapshot), context)
  }, [snapshot, meta, runtime])

  if (!section) return null
  const chinese = sectionsToText([section], 'zh').split('\n').slice(1).join(' ')
  const english = sectionsToText([section], 'en').split('\n').slice(1).join(' ')

  const copy = async (value: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(value)
      setMessage('已复制到剪贴板。')
    } catch (error) {
      setMessage(normalizeError(error).message || '复制失败。')
    }
  }
  const save = async (): Promise<void> => {
    try {
      const outPath = await call(
        window.deg.system.saveFile({ defaultName: 'methods-bilingual.txt', filters: [{ name: '文本文件', extensions: ['txt'] }] })
      )
      if (!outPath) return
      const saved = await call(window.deg.export.methodText({ outPath, text: `中文\n${chinese}\n\nEnglish\n${english}` }))
      setMessage(`已保存：${saved.outPath}`)
    } catch (error) {
      setMessage(normalizeError(error).message)
    }
  }

  return (
    <Card variant="outlined" sx={{ p: 2, mb: 2 }}>
      <Stack direction="row" alignItems="center" justifyContent="space-between" sx={{ mb: 1 }}>
        <Typography variant="h3">{section.title.zh}</Typography>
        <Stack direction="row" spacing={0.5}>
          <Button size="small" startIcon={<ContentCopyOutlinedIcon />} onClick={() => void copy(chinese)}>复制中文</Button>
          <Button size="small" startIcon={<ContentCopyOutlinedIcon />} onClick={() => void copy(english)}>Copy English</Button>
          <Button size="small" startIcon={<SaveOutlinedIcon />} onClick={() => void save()}>保存中英对照</Button>
        </Stack>
      </Stack>
      {section.missing.length > 0 && (
        <Alert severity="warning" sx={{ mb: 1, fontSize: 11.5 }}>
          该次运行缺少参数：{section.missing.join('、')} —— 方法描述的对应位置显示为「未记录」。
          这些参数不会被默认值填充（论文里写错参数比不写更糟）。
        </Alert>
      )}
      {message && <Alert severity="info" onClose={() => setMessage('')} sx={{ mb: 1 }}>{message}</Alert>}
      <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 2 }}>
        <Box>
          <Typography variant="subtitle2" sx={{ mb: 0.5 }}>中文</Typography>
          <Typography variant="body2" sx={{ lineHeight: 1.7 }}>{chinese}</Typography>
        </Box>
        <Box>
          <Typography variant="subtitle2" sx={{ mb: 0.5 }}>English</Typography>
          <Typography variant="body2" sx={{ lineHeight: 1.7 }}>{english}</Typography>
        </Box>
      </Box>
    </Card>
  )
}
