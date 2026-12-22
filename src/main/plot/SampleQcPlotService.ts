import fs from 'node:fs'
import path from 'node:path'
import { toAppError } from '@shared/errors'
import type { SampleQcPlotRequest, SampleQcPlotResult } from '@shared/types/ipc-contract'
import type { PathService } from '../paths'
import type { RRunner } from '../process/RProcessRunner'

export interface SampleQcPlotServiceDeps {
  runner: RRunner
  paths: Pick<PathService, 'getTempDir'>
}

export class SampleQcPlotService {
  constructor(private readonly deps: SampleQcPlotServiceDeps) {}

  async render(req: SampleQcPlotRequest): Promise<SampleQcPlotResult> {
    const n = req.samples.length
    if (n < 2 || n > 500 || req.pca.length !== n || req.correlations.length !== n || req.correlations.some((row) => row.length !== n)) {
      throw toAppError('E_VALIDATION', { message: 'QC 绘图数据维度不正确。' })
    }
    if (![req.widthIn, req.heightIn].every((v) => Number.isFinite(v) && v > 0 && v <= 30)) {
      throw toAppError('E_VALIDATION', { message: '图像尺寸必须在 0 到 30 英寸之间。' })
    }
    const runId = `qcplot-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
    const runDir = path.join(this.deps.paths.getTempDir(), runId)
    try {
      fs.mkdirSync(runDir, { recursive: true })
      const format = req.preview ? 'png' : req.format
      if (!req.preview && (!req.outPath || !format)) {
        throw toAppError('E_VALIDATION', { message: '导出 QC 图片时必须指定保存路径和格式。' })
      }
      const outPath = req.preview ? path.join(runDir, 'preview.png') : req.outPath!
      const result = await this.deps.runner.run({
        runId,
        scriptRelPath: 'plot/qc.R',
        requiredPackages: ['ggplot2', 'ragg'],
        config: {
          runId,
          runDir,
          projectRoot: runDir,
          params: { kind: req.kind, samples: req.samples, pca: req.pca, correlations: req.correlations, varianceExplained: req.varianceExplained, outPath, format, widthIn: req.widthIn, heightIn: req.heightIn, dpi: req.preview ? 140 : req.dpi, skipFonts: req.preview }
        },
        runDir,
        timeoutMs: 120_000
      })
      if (!result.ok || !fs.existsSync(outPath)) {
        throw result.error ?? toAppError('E_R_GENERIC', { message: 'R 绘制样本 QC 图失败。', detail: result.stderr })
      }
      const buffer = fs.readFileSync(outPath)
      return req.preview
        ? { dataUrl: `data:image/png;base64,${buffer.toString('base64')}`, bytes: buffer.length }
        : { outPath, bytes: buffer.length }
    } finally {
      try { fs.rmSync(runDir, { recursive: true, force: true }) } catch { /* temporary rendering files are best-effort cleanup */ }
    }
  }
}
