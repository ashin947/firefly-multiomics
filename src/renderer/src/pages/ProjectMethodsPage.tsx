/**
 * 项目级「方法汇总」页 —— 论文 Methods 的完整形态。
 *
 * ## 为什么要有这一页
 *
 * 结果页的方法卡只覆盖「那一次运行」。写论文时用户要的是**整个项目**的方法：
 * 转录组差异 + 富集 + 单细胞 + 代谢组，按分析顺序串成一段。
 * 让他自己复制粘贴拼，迟早会漏掉一节或顺序错乱。
 *
 * ## 参数来源（硬规则）
 *
 * 只读项目里**已落盘**的运行记录（`project.json` 的 `analyses` / `enrichRuns`），
 * 不读界面状态。所以「把方法下拉框改成 DESeq2 但不运行」不会影响这里。
 *
 * ★ 诚实的边界：即时分析（单细胞流水线、时序、代谢组）目前**不写 project.json**，
 *   所以它们不会出现在这一页里。页面上明说了这一点，而不是假装"全都覆盖"。
 */
import { useEffect, useMemo, useState } from 'react'
import Alert from '@mui/material/Alert'
import Box from '@mui/material/Box'
import Button from '@mui/material/Button'
import Card from '@mui/material/Card'
import Checkbox from '@mui/material/Checkbox'
import Divider from '@mui/material/Divider'
import FormControlLabel from '@mui/material/FormControlLabel'
import FormGroup from '@mui/material/FormGroup'
import MenuItem from '@mui/material/MenuItem'
import Select from '@mui/material/Select'
import Radio from '@mui/material/Radio'
import RadioGroup from '@mui/material/RadioGroup'
import Stack from '@mui/material/Stack'
import Typography from '@mui/material/Typography'
import ContentCopyIcon from '@mui/icons-material/ContentCopy'
import SaveIcon from '@mui/icons-material/Save'
import dayjs from 'dayjs'
import {
  buildProjectMethods,
  bilingualText,
  flowToText,
  mergeInstantRuns,
  runFromAnalysis,
  runFromEnrich,
  sectionsToText,
  type MethodContext,
  type MethodSection
} from '../utils/method'
import { useRuntimeStore } from '../store/runtimeStore'
import { useProjectStore } from '../store/projectStore'
import { call, normalizeError } from '../utils/ipc'

/** 让用户一眼看出这次运行的关键参数（切历史时靠它分辨） */
function describeRun(run: { analysisId: string; config: Record<string, unknown> }): string {
  const config = run.config as Record<string, unknown>
  const steps = config['steps'] as { step: number; params: Record<string, unknown> }[] | undefined
  if (steps && steps.length > 0) {
    const embed = steps.find((item) => item.step === 4)?.params
    return embed?.['resolution'] !== undefined ? `resolution ${String(embed['resolution'])}` : `${steps.length} 步`
  }
  const keys = ['method', 'numeratorGroup', 'pThreshold', 'nperm', 'pathwayId', 'softPower']
  for (const key of keys) if (config[key] !== undefined) return `${key} ${String(config[key])}`
  return run.analysisId
}

export function ProjectMethodsPage(): JSX.Element {
  const meta = useProjectStore((state) => state.meta)
  const resync = useProjectStore((state) => state.resync)
  const runtime = useRuntimeStore((state) => state.info)
  const [excluded, setExcluded] = useState<Set<string>>(new Set())
  const [lang, setLang] = useState<'en' | 'zh' | 'both'>('en')
  const [view, setView] = useState<'flow' | 'sections'>('flow')
  const [message, setMessage] = useState('')

  /*
   * 进页面时从 project.json 重新同步一次。
   * store 里的 meta 可能是**跑分析之前**的那份（跑完只往磁盘写，前端不一定刷新），
   * 直接读它会漏掉刚跑的这次 —— 实测过一次：结果页有方法卡、汇总页却 0/0。
   */
  useEffect(() => {
    void resync()
  }, [resync])

  const software = useMemo(() => {
    const map: Record<string, string> = {}
    for (const pkg of runtime?.packages ?? []) if (pkg.ok && pkg.version) map[pkg.name] = pkg.version
    return map
  }, [runtime])

  const context: MethodContext = useMemo(
    () => ({
      project: { species: meta?.species, dataType: meta?.dataType, sampleCount: meta?.dataset?.sampleCount },
      software
    }),
    [meta, software]
  )

  /*
   * 运行来源有三处：
   *   analyses     转录组 DE（可回访结果页）
   *   enrichRuns   富集
   *   instantRuns  单细胞 / 代谢组 / 时序（即时分析，跑完没结果页，但要进方法）
   * 前两类是「一次运行一条」，instantRuns 需要合并（单细胞 1–7 步是 7 条记录、一个流程）。
   */
  const allRuns = useMemo(() => {
    if (!meta) return []
    return [
      ...meta.analyses.map((snapshot) => runFromAnalysis(snapshot)),
      ...meta.enrichRuns.map((snapshot) => runFromEnrich(snapshot)),
      ...mergeInstantRuns(meta.instantRuns ?? [])
    ].sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  }, [meta])

  /*
   * 同一分析的多次运行：默认取**最后一次成功**，并允许切到历史。
   * 规则写死在这里，是因为「两个参数拼进一段」是这套东西最容易犯的硬伤
   * （会出现 "resolution 0.1 且 0.25" 这种鬼话）。
   */
  const groups = useMemo(() => {
    const byKey = new Map<string, typeof allRuns>()
    for (const run of allRuns) {
      const key = `${run.moduleId}/${run.analysisId}`
      byKey.set(key, [...(byKey.get(key) ?? []), run])
    }
    return [...byKey.entries()].map(([key, list]) => ({
      key,
      /** 默认选最后一次（list 已按时间升序） */
      runs: [...list].sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
      title: list[0].title
    }))
  }, [allRuns])

  const [chosen, setChosen] = useState<Record<string, string>>({})
  /** 每个分析项取「用户选的那次」，没选就取最后一次成功（list 已按时间升序） */
  const selected = groups
    .filter((group) => !excluded.has(group.key))
    .map((group) => group.runs.find((run) => run.id === chosen[group.key]) ?? group.runs[group.runs.length - 1])
  const { sections, missing } = useMemo(() => buildProjectMethods(selected, context), [selected, context])
  const text = lang === 'both' ? bilingualText(sections) : flowToText(sections, lang)

  const toggle = (id: string): void => {
    setExcluded((previous) => {
      const next = new Set(previous)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text)
      setMessage('已复制到剪贴板。')
    } catch (error) {
      setMessage(normalizeError(error).message)
    }
  }

  const exportAs = async (kind: 'txt' | 'docx'): Promise<void> => {
    try {
      const outPath = await call(
        window.deg.system.saveFile({
          defaultName: kind === 'docx' ? 'methods.docx' : 'methods.txt',
          filters: kind === 'docx' ? [{ name: 'Word 文档', extensions: ['docx'] }] : [{ name: '文本文件', extensions: ['txt'] }]
        })
      )
      if (!outPath) return
      if (kind === 'docx') await call(window.deg.export.methodDocx({ outPath, text }))
      else await call(window.deg.export.methodText({ outPath, text }))
      setMessage(`已导出：${outPath}`)
    } catch (error) {
      setMessage(normalizeError(error).message)
    }
  }

  if (!meta) {
    return <Box sx={{ p: 4 }}><Alert severity="info">还没有打开项目。先在「工作台」打开或新建一个项目。</Alert></Box>
  }

  return (
    <Box sx={{ p: { xs: 2, md: 3 }, maxWidth: 1440, mx: 'auto' }}>
      <Stack direction="row" alignItems="flex-end" justifyContent="space-between" sx={{ mb: 2 }}>
        <Box>
          <Typography variant="h5" fontWeight={650}>方法汇总（论文 Methods）</Typography>
          <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
            参数来自每次运行的记录，不取界面当前设置；软件版本取自 R 探测结果。
          </Typography>
        </Box>
        <RadioGroup row value={lang} onChange={(event) => setLang(event.target.value as 'en' | 'zh' | 'both')}>
          <FormControlLabel value="en" control={<Radio size="small" />} label="English" />
          <FormControlLabel value="zh" control={<Radio size="small" />} label="中文" />
          <FormControlLabel value="both" control={<Radio size="small" />} label="中英对照" />
        </RadioGroup>
      </Stack>

      {missing.length > 0 && (
        <Alert severity="warning" sx={{ mb: 2, fontSize: 11.5 }}>
          以下参数在这些运行记录里缺失，文本中显示为「未记录」：{missing.join('、')}。
          请回到对应分析重新运行一次（**不会**用默认值填充）。
        </Alert>
      )}
      {message && <Alert severity="info" onClose={() => setMessage('')} sx={{ mb: 2 }}>{message}</Alert>}

      <Box sx={{ display: 'grid', gridTemplateColumns: { xs: '1fr', lg: '320px minmax(0, 1fr)' }, gap: 2 }}>
        <Card variant="outlined" sx={{ p: 2, alignSelf: 'start' }}>
          <Typography variant="subtitle2" sx={{ mb: 1 }}>纳入的运行（{selected.length}/{allRuns.length}）</Typography>
          <FormGroup>
            {groups.map((group) => {
              const active = group.runs.find((run) => run.id === chosen[group.key]) ?? group.runs[group.runs.length - 1]
              return (
                <Box key={group.key} sx={{ mb: 1 }}>
                  <FormControlLabel
                    control={
                      <Checkbox size="small" checked={!excluded.has(group.key)} onChange={() => toggle(group.key)} />
                    }
                    label={<Typography sx={{ fontSize: 12 }}>{group.title}</Typography>}
                  />
                  {/* 同一分析跑过多次：只显示一条「已选」，旁边可切历史 —— 绝不把两次参数拼进一段 */}
                  {group.runs.length > 1 ? (
                    <Stack direction="row" spacing={0.5} alignItems="center" sx={{ pl: 4 }}>
                      <Typography sx={{ fontSize: 10.5, color: 'text.secondary' }}>已选：</Typography>
                      <Select
                        size="small"
                        value={active.id}
                        onChange={(event) => setChosen((previous) => ({ ...previous, [group.key]: event.target.value }))}
                        sx={{ fontSize: 10.5, height: 26, minWidth: 210 }}
                      >
                        {[...group.runs].reverse().map((run) => (
                          <MenuItem key={run.id} value={run.id} sx={{ fontSize: 11 }}>
                            {dayjs(run.createdAt).format('MM-DD HH:mm')} · {describeRun(run)}
                          </MenuItem>
                        ))}
                      </Select>
                    </Stack>
                  ) : (
                    <Typography sx={{ fontSize: 10.5, color: 'text.secondary', pl: 4 }}>
                      已选：{dayjs(active.createdAt).format('YYYY-MM-DD HH:mm')} · {describeRun(active)}
                    </Typography>
                  )}
                </Box>
              )
            })}
          </FormGroup>
          {allRuns.length === 0 && (
            <Typography variant="body2" color="text.secondary" sx={{ fontSize: 11.5 }}>
              这个项目还没有已落盘的运行记录。
            </Typography>
          )}
          <Divider sx={{ my: 1.5 }} />
          <Typography variant="caption" color="text.secondary">
            单细胞、时序、代谢组目前是即时分析，不写进 project.json，因此不会出现在这里 —— 这是已知限制，不是漏做。
          </Typography>
        </Card>

        <Card variant="outlined" sx={{ p: 2 }}>
          <Stack direction="row" alignItems="center" justifyContent="space-between" sx={{ mb: 1 }}>
            <RadioGroup row value={view} onChange={(event) => setView(event.target.value as 'flow' | 'sections')}>
              <FormControlLabel value="flow" control={<Radio size="small" />} label="连贯段落" />
              <FormControlLabel value="sections" control={<Radio size="small" />} label="分模块小节" />
            </RadioGroup>
            <Stack direction="row" spacing={0.5}>
              <Button size="small" startIcon={<ContentCopyIcon />} onClick={() => void copy()}>复制</Button>
              <Button size="small" startIcon={<SaveIcon />} onClick={() => void exportAs('txt')}>导出 .txt</Button>
              <Button size="small" startIcon={<SaveIcon />} onClick={() => void exportAs('docx')}>导出 .docx</Button>
            </Stack>
          </Stack>
          {sections.length === 0 ? (
            <Alert severity="info">没有可写入方法部分的运行。先跑一次差异表达分析。</Alert>
          ) : view === 'flow' ? (
            <Typography variant="body2" sx={{ lineHeight: 1.9, fontSize: 13 }}>{text}</Typography>
          ) : (
            <Stack spacing={2}>
              {sections.map((section: MethodSection, index) => (
                <Box key={`${section.moduleId}-${index}`}>
                  <Typography variant="subtitle2" sx={{ mb: 0.5 }}>{section.title[lang === 'zh' ? 'zh' : 'en']}</Typography>
                  <Typography variant="body2" sx={{ lineHeight: 1.8, fontSize: 12.5 }}>
                    {sectionsToText([section], lang === 'zh' ? 'zh' : 'en').split('\n').slice(1).join(' ')}
                  </Typography>
                </Box>
              ))}
            </Stack>
          )}
        </Card>
      </Box>
    </Box>
  )
}
