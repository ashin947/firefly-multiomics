import type { ScrnaPlotImage } from './scrna'

export interface ScrnaAUCellRequest {
  objectPath: string
  gmtPath: string
  geneSet: string
  assay: string
  layer: string
  reduction: string
  labelColumn: string
  pointSize: number
}

export interface ScrnaAUCellResult {
  geneSet: string
  geneSetNames: string[]
  assay: string
  layer: string
  reduction: string
  labelColumn: string
  nCells: number
  nGenes: number
  nSetGenes: number
  nMatchedGenes: number
  aucMaxRank: number
  scoreMin: number
  scoreMedian: number
  scoreMean: number
  scoreMax: number
  groupSummary: { group: string; cells: number; mean: number; se: number }[]
  plots: ScrnaPlotImage[]
  scoresCsvPath: string
  durationMs: number
}
