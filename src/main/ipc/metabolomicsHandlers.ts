import { z } from 'zod'
import { IPC } from '@shared/ipc'
import { defineHandler, type AppContext } from './registerHandlers'
import { summarizeValue, withInstantRun } from '../project/InstantRunRecorder'
import type { MetabolomicsDifferentialRequest } from '@shared/types/metabolomics'

const inspectSchema = z.object({ filePath: z.string().min(1) })
const runSchema = z.object({
  filePath: z.string().min(1),
  sheet: z.string().default(''),
  qcPattern: z.string().default('^QC'),
  groupPattern: z.string().default('^([^_]+)')
})
/**
 * 差异分析入参。
 *
 * 与客户脚本对齐的三点：分子/分母**显式传**（不靠"分组表第一行/最后一行"）、
 * 火山图阈值是 **PValue**（不是 FDR）、log2FC 阈值默认 1。
 */
const runDifferentialSchema = z.object({
  matrixPath: z.string().min(1),
  sheet: z.string().min(1).optional(),
  qcPattern: z.string().default('^QC'),
  groupPattern: z.string().default('^([^_]+)'),
  numeratorGroup: z.string().min(1),
  denominatorGroup: z.string().min(1),
  annotationPath: z.string().min(1).optional(),
  annotationSheet: z.string().min(1).optional(),
  keggLibraryPath: z.string().min(1).optional(),
  pThreshold: z.number().gt(0).max(1).default(0.05),
  log2fcThreshold: z.number().min(0).max(10).default(1),
  // 默认 ratio = 客户脚本口径；改默认值会让历史结论对不上
  logfcMethod: z.enum(['ratio', 'difference']).default('ratio')
})

const pathwaySchema = z.object({
  species: z.string().min(2).max(8),
  pathwayId: z.string().min(1).max(12),
  genes: z.array(z.object({ id: z.string().min(1), value: z.number() })).max(2000).optional(),
  metabolites: z.array(z.object({ id: z.string().min(1), value: z.number() })).max(2000).optional(),
  geneIdType: z.enum(['entrez', 'symbol']).optional(),
  cpdIdType: z.enum(['kegg', 'name']).optional(),
  low: z.number().optional(),
  high: z.number().optional(),
  allowDownload: z.boolean().optional()
})

export function registerMetabolomicsHandlers(ctx: AppContext): void {
  defineHandler(ctx, IPC.metabolomics.listPathways, null, (_req, app) => app.pathwayService.listPathways())
  defineHandler(ctx, IPC.metabolomics.runPathway, pathwaySchema, (req, app) => app.pathwayService.render(req))
  defineHandler(ctx, IPC.metabolomics.pathwayGeneCandidates, null, (_req, app) =>
    app.pathwayService.loadGeneCandidates()
  )
  defineHandler(ctx, IPC.metabolomics.pathwayMetaboliteCandidates, null, (_req, app) =>
    app.pathwayService.loadMetaboliteCandidates()
  )
  defineHandler(ctx, IPC.metabolomics.inspectWorkbook, inspectSchema, (req, app) =>
    app.metabolomicsService.inspectWorkbook(req.filePath)
  )
  defineHandler(ctx, IPC.metabolomics.matrixSamples, z.object({ filePath: z.string().min(1), sheet: z.string().min(1) }), (req, app) =>
    app.metabolomicsService.matrixSamples(req.filePath, req.sheet)
  )
  defineHandler(ctx, IPC.metabolomics.runQcPca, runSchema, async (req, app) =>
    (
      await withInstantRun(
        ctx.projectService,
        { moduleId: 'metabolomics', analysisId: 'qc-pca', params: { ...req } },
        () => Promise.resolve(app.metabolomicsService.runQcPca(req)),
        summarizeValue
      )
    ).value
  )
  defineHandler(ctx, IPC.metabolomics.runDifferential, runDifferentialSchema, async (req, app) =>
    (
      await withInstantRun(
        ctx.projectService,
        { moduleId: 'metabolomics', analysisId: 'differential', params: { ...req } },
        () => app.metabolomicsDifferentialService.runDifferential(req as MetabolomicsDifferentialRequest),
        (result) => ({
          nFeatures: result.nFeatures,
          nSamples: result.nSamples,
          nUp: result.nUp,
          nDown: result.nDown,
          nSig: result.nSig,
          excludedQc: result.excludedQc,
          logfcMethod: result.logfcMethod
        })
      )
    ).value
  )
}
