/** Bulk RNA-seq sample-level quality-control results. */
export type SampleQcRequest = Record<string, never>

export interface SampleQcSample {
  sample: string
  group: string
  librarySize: number
  detectedGenes: number
  medianExpression: number
  zeroFraction: number
  missingFraction: number
}

export interface SampleQcResult {
  dataType: 'counts' | 'normalized'
  samples: SampleQcSample[]
  correlations: number[][]
  pca: { sample: string; group: string; pc1: number; pc2: number }[]
  varianceExplained: [number, number]
  warnings: string[]
}
