import fs from 'node:fs'
import path from 'node:path'
import { PROJECT_FILES } from '@shared/constants'
import { toAppError } from '@shared/errors'
import type { SampleQcResult } from '@shared/types/sampleQc'
import type { ProjectStore } from '../project/ProjectStore'
import type { RRunner } from '../process/RProcessRunner'
import { ServiceError } from '../project/ProjectService'
import { createRunId } from '../util/id'

export class SampleQcService {
  constructor(
    private readonly runner: RRunner,
    private readonly projectStore: ProjectStore
  ) {}

  async run(): Promise<SampleQcResult & { qcId: string }> {
    const root = this.projectStore.getRoot()
    const meta = this.projectStore.get()
    if (!root || !meta?.dataset) {
      throw new ServiceError(toAppError('E_VALIDATION', { message: '请先打开包含表达矩阵的项目。' }))
    }
    const matrixPath = path.join(root, meta.dataset.matrixPath || PROJECT_FILES.cleanMatrix)
    const groupsPath = path.join(root, PROJECT_FILES.groups)
    if (!fs.existsSync(matrixPath) || !fs.existsSync(groupsPath)) {
      throw new ServiceError(toAppError('E_DATA_EMPTY', { message: '表达矩阵或分组文件缺失，请重新导入数据。' }))
    }
    const qcId = createRunId()
    const runDir = path.join(root, 'results', 'qc', qcId)
    const result = await this.runner.run({
      runId: qcId,
      scriptRelPath: 'qc/run_sample_qc.R',
      requiredPackages: ['data.table'],
      config: { runId: qcId, projectRoot: root, runDir, params: { matrixPath, groupsPath, dataType: meta.dataType } },
      runDir,
      logFile: path.join(root, 'logs', `${qcId}.log`),
      timeoutMs: 10 * 60 * 1000
    })
    if (!result.ok) {
      throw new ServiceError(result.error ?? toAppError('E_R_GENERIC', { message: '样本 QC 运行失败。', detail: result.stderr }))
    }
    const summary = result.summary as Omit<SampleQcResult, 'qcId'> | undefined
    if (!summary || !Array.isArray(summary.samples) || !Array.isArray(summary.correlations)) {
      throw new ServiceError(toAppError('E_RESULT_INVALID', { message: '样本 QC 返回结果格式无效。' }))
    }
    return { ...summary, qcId }
  }

  export(qcId: string, outPath: string): { outPath: string; bytes: number } {
    if (!/^[\w-]+$/.test(qcId)) throw new ServiceError(toAppError('E_VALIDATION', { message: 'QC 编号无效。' }))
    const root = this.projectStore.getRoot()
    if (!root) throw new ServiceError(toAppError('E_VALIDATION', { message: '当前没有打开的项目。' }))
    const source = path.join(root, 'results', 'qc', qcId, 'sample_qc.csv')
    if (!fs.existsSync(source)) throw new ServiceError(toAppError('E_DATA_EMPTY', { message: '找不到该次 QC 表格。' }))
    fs.copyFileSync(source, outPath)
    return { outPath, bytes: fs.statSync(outPath).size }
  }
}
