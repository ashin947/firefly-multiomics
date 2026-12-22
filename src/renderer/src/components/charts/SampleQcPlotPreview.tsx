import { useEffect, useRef, useState } from 'react'
import Box from '@mui/material/Box'
import CircularProgress from '@mui/material/CircularProgress'
import Typography from '@mui/material/Typography'
import type { SampleQcPlotRequest } from '@shared/types/ipc-contract'
import { call, normalizeError } from '../../utils/ipc'

export function SampleQcPlotPreview({ request, title }: { request: SampleQcPlotRequest; title: string }): JSX.Element {
  const [dataUrl, setDataUrl] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const sequence = useRef(0)

  useEffect(() => {
    const current = ++sequence.current
    const timer = setTimeout(() => {
      setLoading(true)
      void call(window.deg.plot.sampleQc({ ...request, preview: true, format: 'png' }))
        .then((result) => {
          if (current === sequence.current && 'dataUrl' in result) {
            setDataUrl(result.dataUrl)
            setError('')
          }
        })
        .catch((err: unknown) => {
          if (current === sequence.current) setError(normalizeError(err).message)
        })
        .finally(() => {
          if (current === sequence.current) setLoading(false)
        })
    }, 250)
    return () => clearTimeout(timer)
  }, [request])

  return <Box sx={{ height: 300, minWidth: 0, position: 'relative', overflow: 'hidden' }}>
    {dataUrl ? <Box component="img" src={dataUrl} alt={`${title}预览`} sx={{ width: '100%', height: '100%', objectFit: 'contain', display: 'block' }} /> :
      <Box sx={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', color: 'text.secondary' }}>
        {loading ? <CircularProgress size={20} /> : <Typography variant="caption">正在用 R 渲染…</Typography>}
      </Box>}
    {loading && dataUrl && <CircularProgress size={18} sx={{ position: 'absolute', top: 8, right: 8 }} />}
    {error && <Typography role="alert" variant="caption" color="error" sx={{ position: 'absolute', left: 8, bottom: 8, p: 0.5, bgcolor: 'background.paper' }}>预览失败：{error}</Typography>}
  </Box>
}
