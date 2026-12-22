/**
 * @vitest-environment jsdom
 *
 * QC/PCA 页面从选择工作簿到结果展示的用户流程测试。
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MetabolomicsQcPcaPage } from '../MetabolomicsQcPcaPage'

vi.mock('../../components/charts/ChartHost', () => ({
  ChartHost: ({ option }: { option: { series?: unknown[]; xAxis?: unknown; yAxis?: unknown } }) => (
    <div data-testid="chart-host" data-series-count={option.series?.length ?? 0}>
      {JSON.stringify([option.xAxis, option.yAxis, option.series])}
    </div>
  )
}))

const result = {
  filePath: 'F:/0708/螃蟹代谢组/非靶代谢/00.data/螃蟹代谢.xlsx',
  sheet: 'Sheet3',
  featureColumn: 'Name',
  nFeatures: 1106,
  nSamples: 15,
  nQc: 3,
  nExperimental: 12,
  samples: [{ sample: 'QC01', kind: 'QC' as const, group: 'QC', mean: 1, sd: 0.1, cv: 0.1, missing: 0, totalSignal: 10 }],
  qcCorrelation: [{ sample1: 'QC01', sample2: 'QC02', correlation: 0.9787 }],
  qcCvSummary: [{ group: 'QC', features: 1106, meanCv: 0.148, medianCv: 0.0774, pass: true }],
  qcCvDistribution: [{ cv: 0.0774 }, { cv: 0.148 }],
  groupCvSummary: [{ group: 'R1', features: 2, meanCv: 0.1, medianCv: 0.1 }, { group: 'R2', features: 2, meanCv: 0.12, medianCv: 0.12 }],
  groupCvDistribution: [{ group: 'R1', cv: 0.08 }, { group: 'R1', cv: 0.12 }, { group: 'R2', cv: 0.1 }, { group: 'R2', cv: 0.14 }],
  pca: [{ sample: 'QC01', kind: 'QC', group: 'QC', pc1: 1, pc2: 2 }],
  peakAreaTrend: [{ sample: 'QC01', kind: 'QC' as const, group: 'QC', meanArea: 1, mean: 1, lower: 0.8, upper: 1.2 }],
  varianceExplained: [0.3994, 0.26, 0.14] as [number, number, number],
  warnings: [],
  durationMs: 286
}

afterEach(() => {
  cleanup()
  delete (window as unknown as { deg?: unknown }).deg
})

describe('MetabolomicsQcPcaPage', () => {
  it('selects a workbook, runs the chosen sheet, and displays QC/PCA outputs', async () => {
    const inspectWorkbook = vi.fn().mockResolvedValue({
      ok: true,
      data: {
        filePath: result.filePath,
        sheets: [{ name: 'Sheet1', rows: 20, columns: 5 }, { name: 'Sheet3', rows: 1107, columns: 16 }]
      }
    })
    const runQcPca = vi.fn().mockResolvedValue({ ok: true, data: result })
    const fakeDeg = window as unknown as { deg: unknown }
    fakeDeg.deg = {
      system: { pickFile: vi.fn().mockResolvedValue({ ok: true, data: [result.filePath] }) },
      metabolomics: { inspectWorkbook, runQcPca }
    }

    render(<MetabolomicsQcPcaPage />)
    fireEvent.click(screen.getByRole('button', { name: '选择 Excel 文件' }))
    await waitFor(() => expect(inspectWorkbook).toHaveBeenCalledWith({ filePath: result.filePath }))

    fireEvent.mouseDown(screen.getByRole('combobox'))
    fireEvent.click(await screen.findByRole('option', { name: /Sheet3/ }))
    fireEvent.click(screen.getByRole('button', { name: '运行质控与 PCA' }))

    await waitFor(() => expect(runQcPca).toHaveBeenCalledWith({
      filePath: result.filePath,
      sheet: 'Sheet3',
      qcPattern: '^QC',
      groupPattern: '^([^_]+)'
    }))
    expect(await screen.findByText(/1106/)).toBeTruthy()
    expect(screen.getByText('14.80%')).toBeTruthy()
    const chartHosts = screen.getAllByTestId('chart-host')
    expect(chartHosts).toHaveLength(3)
    expect(chartHosts[0].textContent).toContain('39.94%')
    expect(chartHosts[0].textContent).toContain('26.00%')
    fireEvent.mouseDown(screen.getAllByRole('combobox')[1])
    fireEvent.click(await screen.findByRole('option', { name: 'PC3' }))
    expect(screen.getAllByTestId('chart-host')[0].textContent).toContain('PC3')
    fireEvent.click(screen.getByRole('button', { name: '实验组内' }))
    expect(screen.getAllByTestId('chart-host')[1].getAttribute('data-series-count')).toBe('2')
    expect(screen.getByText('QC Spearman 相关性')).toBeTruthy()
    expect(screen.getByText('CV 累积分布')).toBeTruthy()
    expect(screen.getByText('进样顺序峰面积趋势')).toBeTruthy()
  })

  it('surfaces backend analysis errors to the user', async () => {
    (window as unknown as { deg: unknown }).deg = {
      system: { pickFile: vi.fn().mockResolvedValue({ ok: true, data: [result.filePath] }) },
      metabolomics: {
        inspectWorkbook: vi.fn().mockResolvedValue({ ok: true, data: { filePath: result.filePath, sheets: [{ name: 'Sheet3', rows: 10, columns: 4 }] } }),
        runQcPca: vi.fn().mockResolvedValue({ ok: false, error: { message: '无法计算 PCA' } })
      }
    }

    render(<MetabolomicsQcPcaPage />)
    fireEvent.click(screen.getByRole('button', { name: '选择 Excel 文件' }))
    fireEvent.click(await screen.findByRole('button', { name: '运行质控与 PCA' }))
    expect(await screen.findByText('无法计算 PCA')).toBeTruthy()
  })
})



