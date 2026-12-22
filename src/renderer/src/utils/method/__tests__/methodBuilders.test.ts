/**
 * 方法学 builder 的单测。
 *
 * 断言口径：**关键参数必须出现在文本里**（软件版本、阈值、对比方向、分辨率……），
 * 以及**缺参数时必须写「未记录」且登记到 missing** —— 这两条就是这套东西存在的理由：
 * 论文 Methods 写错参数比不写更糟。
 */
import { describe, expect, it } from 'vitest'
import { buildAnalysisMethods, buildProjectMethods, flowToText, mergeInstantRuns, runFromAnalysis } from '../index'
import type { MethodContext, MethodRun } from '../types'
import type { AnalysisSnapshot } from '@shared/types/project'

const ctx: MethodContext = {
  project: { species: 'human', dataType: 'counts', sampleCount: 24 },
  software: {
    limma: '3.58.1',
    DESeq2: '1.42.1',
    edgeR: '4.0.16',
    clusterProfiler: '4.10.0',
    Seurat: '5.2.1',
    WGCNA: '1.72-5',
    samr: '3.0',
    pathview: '1.42.0'
  }
}

const run = (
  moduleId: string,
  analysisId: string,
  config: Record<string, unknown>,
  summary?: Record<string, unknown>
): MethodRun => ({
  id: `run-${moduleId}-${analysisId}`,
  moduleId,
  analysisId,
  title: 'test',
  createdAt: '2026-11-30T10:00:00.000Z',
  config,
  summary
})

describe('DE builder', () => {
  const config = {
    method: 'limma-voom',
    dataType: 'counts',
    contrast: { numerator: 'Tumor', denominator: 'Normal' },
    filter: { enabled: true, mode: 'filterByExpr' },
    fdrMethod: 'BH',
    thresholds: { logFC: 1, fdr: 0.05 }
  }

  it('英文文本含软件版本、对比方向、阈值、过滤后基因数', () => {
    const section = buildAnalysisMethods(run('transcriptome', 'de', config, { genesAfterFilter: 2835 }), ctx)
    expect(section).not.toBeNull()
    const en = flowToText([section!], 'en')
    expect(en).toContain('limma v3.58.1')
    expect(en).toContain('Tumor versus Normal')
    expect(en).toContain('|log2FC| >= 1')
    expect(en).toContain('FDR < 0.05')
    expect(en).toContain('2835 genes were included')
    expect(en).toContain('Benjamini-Hochberg')
    // 只写方法，不写结论
    expect(en.toLowerCase()).not.toContain('significant upregulation')
    expect(en).not.toContain('revealed that')
  })

  it('缺参数写「未记录」并登记，不用默认值填充', () => {
    const section = buildAnalysisMethods(run('transcriptome', 'de', { method: 'deseq2' }), ctx)!
    expect(section.missing).toContain('对比组（分子）')
    expect(section.missing).toContain('多重检验校正方法')
    expect(flowToText([section], 'zh')).toContain('未记录')
  })

  it('快照适配器把 thresholds 一起带上（阈值只在 snapshot 上，不在 config 里）', () => {
    const snapshot = {
      id: 'a1',
      method: 'limma-voom',
      label: 'limma · Tumor vs Normal',
      config: {
        method: 'limma-voom',
        dataType: 'counts',
        contrast: { numerator: 'Tumor', denominator: 'Normal' },
        filter: { enabled: true, mode: 'filterByExpr' },
        fdrMethod: 'BH'
      },
      resultPath: 'results/de/x.csv',
      stats: { totalGenesAfterFilter: 100, upCount: 60, downCount: 40, nsCount: 0, filteredOutCount: 0 },
      thresholds: { logFC: 0.58, fdr: 0.01 },
      durationMs: 1,
      createdAt: '2026-11-30T10:00:00.000Z',
      rLogPath: 'logs/x.log'
    } as unknown as AnalysisSnapshot
    const section = buildAnalysisMethods(runFromAnalysis(snapshot), ctx)!
    const en = flowToText([section], 'en')
    expect(en).toContain('|log2FC| >= 0.58')
    expect(en).toContain('FDR < 0.01')
  })
})

describe('其它模块 builder', () => {
  it('富集：库、阈值、背景都在', () => {
    const section = buildAnalysisMethods(
      run('transcriptome', 'enrich', {
        sources: ['go', 'kegg'],
        species: 'human',
        geneIdType: 'SYMBOL',
        goOntology: ['BP'],
        background: 'builtin',
        input: { mode: 'degs' },
        adjust: { method: 'BH', pThreshold: 0.05, qThreshold: 0.2 }
      }),
      ctx
    )!
    const en = flowToText([section], 'en')
    expect(en).toContain('clusterProfiler v4.10.0')
    expect(en).toContain('KEGG')
    expect(en).toContain('P < 0.05')
    expect(en).toContain('Q < 0.2')
  })

  it('WGCNA：power / 最小模块 / 合并高度', () => {
    const section = buildAnalysisMethods(
      run('transcriptome', 'wgcna', {
        softPower: 12,
        minModuleSize: 100,
        mergeHeight: 0.25,
        varianceFilter: { kind: 'mad', value: 0.3 },
        transform: { kind: 'log2' }
      }),
      ctx
    )!
    const en = flowToText([section], 'en')
    expect(en).toContain('β = 12')
    expect(en).toContain('minimum module size of 100')
    expect(en).toContain('height of 0.25')
  })

  it('时序 SAM：置换次数与阈值', () => {
    const section = buildAnalysisMethods(
      run('transcriptome', 'timeseries', {
        mode: 'sam',
        nperm: 200,
        fdr: 0.05,
        absD: 2,
        log2: true,
        samples: [
          { name: 'A1', time: 'A' },
          { name: 'B1', time: 'B' }
        ]
      }),
      ctx
    )!
    const en = flowToText([section], 'en')
    expect(en).toContain('200 label permutations')
    expect(en).toContain('FDR threshold of 0.05')
    expect(en).toContain('|Score(d)| threshold of 2')
  })

  it('单细胞：只写跑过的步骤，第 7 步写 CytoTRACE/AUCell', () => {
    const section = buildAnalysisMethods(
      run('scrna', 'pipeline', {
        steps: [
          { step: 1, params: { minCells: 3 } },
          { step: 4, params: { resolution: 0.25, dims: 20 } },
          { step: 7, params: { cytoTrace: true, aucell: true, gmtName: 'rice_test_random' } }
        ]
      }),
      ctx
    )!
    const en = flowToText([section], 'en')
    expect(en).toContain('Seurat v5.2.1')
    expect(en).toContain('resolution 0.25')
    expect(en).toContain('CytoTRACE')
    expect(en).toContain('AUCell')
    expect(en).toContain('rice_test_random')
    // 没跑过第 6 步就不许出现注释方法
    expect(en).not.toContain('SingleR')
  })

  it('代谢组差异：P 阈值、log2FC 阈值、QC 排除数、口径', () => {
    const section = buildAnalysisMethods(
      run(
        'metabolomics',
        'differential',
        { numeratorGroup: 'EsQM', denominatorGroup: 'EsBM', pThreshold: 0.05, log2fcThreshold: 1, logfcMethod: 'ratio' },
        { nFeatures: 1106, excludedQc: 3 }
      ),
      ctx
    )!
    const en = flowToText([section], 'en')
    expect(en).toContain('EsQM')
    expect(en).toContain('EsBM')
    expect(en).toContain('excluding 3 QC samples')
    expect(en).toContain('1106 metabolites')
    expect(en).toContain('log2 ratio of the two group means')
  })

  it('通路图：物种/通路号/基因数/化合物数', () => {
    const section = buildAnalysisMethods(
      run('metabolomics', 'pathway', {
        species: 'hsa',
        pathwayId: '00010',
        genes: [{ id: '1', value: 1 }],
        metabolites: [{ id: 'C00031', value: 1 }],
        low: -1,
        high: 1,
        imageSource: 'bundled'
      }),
      ctx
    )!
    const en = flowToText([section], 'en')
    expect(en).toContain('pathview v1.42.0')
    expect(en).toContain('hsa00010')
    expect(en).toContain('1 genes were mapped')
    expect(en).toContain('1 metabolites were mapped')
    expect(en).toContain('shipped with the software')
  })
})

describe('项目级汇总', () => {
  it('按分析流程排序（DE 在富集前），且能拼成一段', () => {
    const runs = [
      run('transcriptome', 'enrich', {
        sources: ['go'],
        species: 'human',
        geneIdType: 'SYMBOL',
        goOntology: ['BP'],
        background: 'builtin',
        input: { mode: 'degs' },
        adjust: { pThreshold: 0.05, qThreshold: 0.2 }
      }),
      run(
        'transcriptome',
        'de',
        {
          method: 'limma-voom',
          dataType: 'counts',
          contrast: { numerator: 'T', denominator: 'N' },
          filter: { enabled: false },
          fdrMethod: 'BH',
          thresholds: { logFC: 1, fdr: 0.05 }
        },
        { genesAfterFilter: 10 }
      )
    ]
    const { sections } = buildProjectMethods(runs, ctx)
    expect(sections).toHaveLength(2)
    expect(sections[0].title.en).toContain('Differential expression')
    expect(flowToText(sections, 'en')).not.toContain('\n')
  })
})

describe('即时分析记录合并（mergeInstantRuns）', () => {
  const instant = (analysisId: string, finishedAt: string, params: Record<string, unknown>) => ({
    runId: `r-${analysisId}-${finishedAt}`,
    moduleId: 'scrna',
    analysisId,
    params,
    status: 'succeeded' as const,
    startedAt: finishedAt,
    finishedAt,
    appVersion: '1.0.0'
  })

  it('乱序的 7 条步骤记录 → 合成一条 pipeline，段落顺序 1→7 且不重复', () => {
    const entries = [
      instant('step5-markers', '2026-12-03T10:05:00.000Z', { logfcThreshold: 0.25, minPct: 0.1 }),
      instant('step3-prep', '2026-12-03T10:03:00.000Z', { nPcs: 20 }),
      instant('step7-aucell', '2026-12-03T10:07:00.000Z', { aucell: true, gmtName: 'gmt' }),
      instant('step1-import', '2026-12-03T10:01:00.000Z', { minCells: 3 }),
      instant('step4-embed', '2026-12-03T10:04:00.000Z', { resolution: 0.25, dims: 20 }),
      instant('step6-annotate', '2026-12-03T10:06:00.000Z', { mode: 'table' }),
      instant('step2-qc', '2026-12-03T10:02:00.000Z', { nFeatureMin: 200 })
    ]
    const runs = mergeInstantRuns(entries)
    expect(runs).toHaveLength(1)
    const steps = (runs[0].config['steps'] as { step: number }[]).map((item) => item.step)
    expect(steps).toEqual([1, 2, 3, 4, 5, 6, 7])

    const en = flowToText([buildAnalysisMethods(runs[0], ctx)!], 'en')
    // 段落按步骤先后出现，且每段只出现一次
    const order = [
      'Raw 10x Genomics matrices',
      'Cells were retained if they had at least 200',
      'LogNormalize',
      'resolution 0.25',
      'Wilcoxon rank-sum test',
      'curated cluster-to-cell-type mapping table',
      'AUCell'
    ]
    let cursor = -1
    for (const marker of order) {
      const index = en.indexOf(marker)
      expect(index, marker).toBeGreaterThan(cursor)
      cursor = index
      expect(en.split(marker).length - 1, `${marker} 出现次数`).toBe(1)
    }
  })

  it('失败记录不参与合并（方法里不能出现没跑成的那次参数）', () => {
    const failed = { ...instant('step4-embed', '2026-12-03T10:04:00.000Z', { resolution: 0.1 }), status: 'failed' as const }
    const ok = instant('step4-embed', '2026-12-03T10:09:00.000Z', { resolution: 0.25 })
    const runs = mergeInstantRuns([failed, ok])
    const en = flowToText([buildAnalysisMethods(runs[0], ctx)!], 'en')
    expect(en).toContain('resolution 0.25')
    expect(en).not.toContain('resolution 0.1')
  })
})
