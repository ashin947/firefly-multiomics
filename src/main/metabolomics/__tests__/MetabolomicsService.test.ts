import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import * as XLSX from 'xlsx'
import { afterEach, describe, expect, it } from 'vitest'
import { MetabolomicsService } from '../MetabolomicsService'

const tempFiles: string[] = []

function workbookFile(rows: unknown[][]): string {
  const filePath = path.join(os.tmpdir(), `metabolomics-${Date.now()}-${Math.random().toString(16).slice(2)}.xlsx`)
  const workbook = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(rows), 'Sheet1')
  XLSX.writeFile(workbook, filePath)
  tempFiles.push(filePath)
  return filePath
}

afterEach(() => {
  for (const filePath of tempFiles.splice(0)) fs.rmSync(filePath, { force: true })
})

describe('MetabolomicsService', () => {
  it('detects QC groups and returns centered, orthogonal PCA scores', () => {
    const filePath = workbookFile([
      ['Feature', 'QC01', 'QC02', 'QC03', 'EsBM_01', 'EsBM_02', 'EsLM_01'],
      ['f1', 10, 11, 9, 15, 16, 30],
      ['f2', 20, 19, 21, 10, 11, 40],
      ['f3', 40, 42, 39, 60, 62, 20],
      ['f4', 80, 78, 82, 40, 42, 10],
      ['f5', 5, 6, 5, 8, 9, 15]
    ])
    const result = new MetabolomicsService().runQcPca({
      filePath,
      sheet: 'Sheet1',
      qcPattern: '^QC',
      groupPattern: '^([^_]+)'
    })
    const meanPc1 = result.pca.reduce((sum, sample) => sum + sample.pc1, 0) / result.nSamples
    const meanPc2 = result.pca.reduce((sum, sample) => sum + sample.pc2, 0) / result.nSamples
    const meanPc3 = result.pca.reduce((sum, sample) => sum + sample.pc3, 0) / result.nSamples
    const dot = result.pca.reduce((sum, sample) => sum + sample.pc1 * sample.pc2, 0)
    const dot13 = result.pca.reduce((sum, sample) => sum + sample.pc1 * sample.pc3, 0)
    const dot23 = result.pca.reduce((sum, sample) => sum + sample.pc2 * sample.pc3, 0)

    expect(result.nFeatures).toBe(5)
    expect(result.nSamples).toBe(6)
    expect(result.nQc).toBe(3)
    expect(result.nExperimental).toBe(3)
    expect(result.samples.find((sample) => sample.sample === 'EsBM_01')?.group).toBe('EsBM')
    expect(result.groupCvSummary.map((entry) => entry.group)).toEqual(['EsBM', 'EsLM'])
    expect(result.groupCvDistribution).toHaveLength(10)
    expect(result.groupCvDistribution.some((entry) => entry.group === 'EsBM')).toBe(true)
    expect(result.pca.every((sample) => Number.isFinite(sample.pc1) && Number.isFinite(sample.pc2))).toBe(true)
    expect(meanPc1).toBeCloseTo(0, 10)
    expect(meanPc2).toBeCloseTo(0, 10)
    expect(meanPc3).toBeCloseTo(0, 10)
    expect(dot).toBeCloseTo(0, 8)
    expect(dot13).toBeCloseTo(0, 8)
    expect(dot23).toBeCloseTo(0, 8)
    expect(result.varianceExplained[0]).toBeGreaterThanOrEqual(result.varianceExplained[1])
    expect(result.varianceExplained[1]).toBeGreaterThanOrEqual(result.varianceExplained[2])
    expect(result.varianceExplained.reduce((sum, value) => sum + value, 0)).toBeLessThanOrEqual(1 + 1e-10)
  })

  it('drops incomplete metabolite rows instead of treating missing values as zero', () => {
    const filePath = workbookFile([
      ['Feature', 'QC01', 'QC02', 'QC03', 'G1_01', 'G1_02'],
      ['complete1', 10, 11, 9, 15, 16],
      ['missing', 20, null, 21, 10, 11],
      ['complete2', 40, 42, 39, 60, 62]
    ])
    const result = new MetabolomicsService().runQcPca({
      filePath,
      sheet: 'Sheet1',
      qcPattern: '^QC',
      groupPattern: '^([^_]+)'
    })

    expect(result.nFeatures).toBe(2)
    expect(result.warnings).toContain('1 行因代谢物名称为空、缺失值、非数值或负值而跳过。')
  })

  it('preserves sample positions when a header cell is blank', () => {
    const filePath = workbookFile([
      ['Feature', 'QC01', '', 'QC02', 'G1_01', 'G1_02'],
      ['f1', 10, null, 11, 15, 16],
      ['f2', 20, null, 19, 10, 11],
      ['f3', 40, null, 42, 60, 62]
    ])
    const result = new MetabolomicsService().runQcPca({ filePath, sheet: 'Sheet1', qcPattern: '^QC', groupPattern: '^([^_]+)' })
    expect(result.nSamples).toBe(4)
    expect(result.samples.map((sample) => sample.sample)).toEqual(['QC01', 'QC02', 'G1_01', 'G1_02'])
    expect(result.pca.every((sample) => Number.isFinite(sample.pc3))).toBe(true)
    expect(result.peakAreaTrend).toHaveLength(4)
  })
  it('keeps PCA scores centered and orthogonal with a larger sample set', () => {
    const sampleNames = Array.from({ length: 80 }, (_, index) => `G${index % 4 + 1}_${String(index + 1).padStart(2, '0')}`)
    const rows: unknown[][] = [['Feature', ...sampleNames]]
    for (let feature = 0; feature < 30; feature += 1) {
      rows.push([`f${feature + 1}`, ...sampleNames.map((_, sample) => 20 + Math.abs(Math.sin((feature + 1) * (sample + 3))) * (feature + 2) + sample % 7)])
    }
    const result = new MetabolomicsService().runQcPca({ filePath: workbookFile(rows), sheet: 'Sheet1', qcPattern: '^QC', groupPattern: '^([^_]+)' })
    const meanPc1 = result.pca.reduce((sum, sample) => sum + sample.pc1, 0) / result.nSamples
    const meanPc2 = result.pca.reduce((sum, sample) => sum + sample.pc2, 0) / result.nSamples
    const dot = result.pca.reduce((sum, sample) => sum + sample.pc1 * sample.pc2, 0)
    expect(result.pca).toHaveLength(80)
    expect(result.pca.every((sample) => Number.isFinite(sample.pc1) && Number.isFinite(sample.pc2))).toBe(true)
    expect(meanPc1).toBeCloseTo(0, 8)
    expect(meanPc2).toBeCloseTo(0, 8)
    expect(dot).toBeCloseTo(0, 5)
    expect(result.varianceExplained[0] + result.varianceExplained[1]).toBeLessThanOrEqual(1 + 1e-10)
  })
})
  it('matches log2-centered PCA without feature scaling', () => {
    const result = new MetabolomicsService().runQcPca({
      filePath: workbookFile([
        ['Feature', 'S1', 'S2', 'S3'],
        ['wide-variance', 1, 2, 4],
        ['narrow-variance', 1, 4, 1]
      ]),
      sheet: 'Sheet1',
      qcPattern: '^QC',
      groupPattern: '^([^_]+)'
    })

    expect(result.varianceExplained[0]).toBeCloseTo(4 / 7, 10)
    expect(result.varianceExplained[1]).toBeCloseTo(3 / 7, 10)
    expect(result.varianceExplained[2]).toBeCloseTo(0, 10)
  })

