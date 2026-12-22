#!/usr/bin/env node
/**
 * 准备 Pathview 的离线资源（网络一次，之后可离线用）。
 *
 * ## 产出（都在 resources/ 下，随包分发）
 *
 *   pathview/cpd_names.tsv            KEGG 化合物：C00031 \t D-Glucose（名称→C 号映射用）
 *   pathview/pathways.json            内置通路清单（界面下拉的数据源）
 *   pathview-cache/<species>/<sp><id>.xml|.png   pathview 直接读的底图（KGML + PNG）
 *
 * ## 为什么必须内置一部分
 *
 * 客户机器不一定能上网。pathview 在 `kegg.dir` 里找不到 `<sp><id>.xml/png` 时会**联网下载**，
 * 离线环境下这一步会失败并抛 R 的原始错误。内置核心通路 = 最常见的代谢通路不用联网。
 *
 * 用法：node scripts/prepare-pathview-cache.mjs
 */
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const KEGG = 'https://rest.kegg.jp'
const KEGG_IMG = 'https://www.kegg.jp/kegg/pathway'

/** 核心代谢通路（KEGG map id → 名称）。挑的是教科书级主通路，跨物种通用 */
const CORE_PATHWAYS = [
  ['00010', 'Glycolysis / Gluconeogenesis'],
  ['00020', 'Citrate cycle (TCA cycle)'],
  ['00030', 'Pentose phosphate pathway'],
  ['00190', 'Oxidative phosphorylation'],
  ['00230', 'Purine metabolism'],
  ['00240', 'Pyrimidine metabolism'],
  ['00250', 'Alanine, aspartate and glutamate metabolism'],
  ['00260', 'Glycine, serine and threonine metabolism'],
  ['00270', 'Cysteine and methionine metabolism'],
  ['00280', 'Valine, leucine and isoleucine degradation'],
  ['00300', 'Lysine biosynthesis'],
  ['00330', 'Arginine and proline metabolism'],
  ['00350', 'Tyrosine metabolism'],
  ['00360', 'Phenylalanine metabolism'],
  ['00380', 'Tryptophan metabolism'],
  ['00500', 'Starch and sucrose metabolism'],
  ['00520', 'Amino sugar and nucleotide sugar metabolism'],
  ['00620', 'Pyruvate metabolism'],
  ['00640', 'Propanoate metabolism'],
  ['00100', 'Steroid biosynthesis']
]

/** 先做人类 + 水稻；小鼠可按需加 'mmu' */
const SPECIES = (process.env.PATHVIEW_SPECIES ?? 'hsa,osa').split(',').map((item) => item.trim()).filter(Boolean)

async function download(url, timeoutMs = 60000) {
  const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) })
  if (!response.ok) throw new Error(`HTTP ${response.status} ${url}`)
  return Buffer.from(await response.arrayBuffer())
}

async function main() {
  const dirs = {
    meta: path.join(ROOT, 'resources', 'pathview'),
    cache: path.join(ROOT, 'resources', 'pathview-cache')
  }
  fs.mkdirSync(dirs.meta, { recursive: true })

  /* 1. 化合物名称表 */
  const cpdPath = path.join(dirs.meta, 'cpd_names.tsv')
  console.log('下载 KEGG 化合物名称表 …')
  const cpd = await download(`${KEGG}/list/cpd`, 180000)
  fs.writeFileSync(cpdPath, cpd)
  const cpdLines = cpd.toString('utf8').trim().split('\n').length
  console.log(`  ${cpdPath}  ${cpdLines} 行  ${(cpd.length / 1024 / 1024).toFixed(1)} MB`)

  /*
   * ★ 不再抓 `rest.kegg.jp/list/<org>` 当基因符号表。
   *
   *   那个端点已经改版：现在返回 4 列（含位置与特征类型 CDS/ncRNA），**没有基因符号**。
   *   按第 2 列取 symbol 会得到几万个 "CDS"：用户输入什么符号都映射不上，
   *   而万一真输入 "CDS" 会被静默当成一个基因上色 —— 错得无声无息。
   *
   *   现在 symbol → entrez 走 `org.Hs.eg.db` / `org.Mm.eg.db`（见 run_pathview.R），
   *   水稻没有 Windows 版 OrgDb，只支持 Entrez 输入。
   */

  /* 3. 核心通路的 KGML + PNG */
  const manifest = []
  for (const species of SPECIES) {
    const speciesDir = path.join(dirs.cache, species)
    fs.mkdirSync(speciesDir, { recursive: true })
    for (const [mapId, name] of CORE_PATHWAYS) {
      const id = `${species}${mapId}`
      const xmlPath = path.join(speciesDir, `${id}.xml`)
      const pngPath = path.join(speciesDir, `${id}.png`)
      try {
        if (!fs.existsSync(xmlPath)) fs.writeFileSync(xmlPath, await download(`${KEGG}/get/${id}/kgml`))
        if (!fs.existsSync(pngPath)) fs.writeFileSync(pngPath, await download(`${KEGG_IMG}/${species}/${id}.png`))
        manifest.push({ species, pathwayId: mapId, id, name, available: true })
        console.log(`  ✔ ${id} ${name}`)
      } catch (error) {
        console.warn(`  ✘ ${id} ${name}：${error.message}（该物种没有这条通路，跳过）`)
      }
    }
  }

  /* 4. 清单（界面下拉用） */
  const manifestPath = path.join(dirs.meta, 'pathways.json')
  fs.writeFileSync(
    manifestPath,
    `${JSON.stringify({ generatedAt: new Date().toISOString(), pathways: manifest }, null, 2)}\n`,
    'utf8'
  )
  console.log(`\n清单：${manifestPath}（${manifest.length} 条）`)

  let bytes = 0
  for (const dir of [dirs.meta, dirs.cache]) {
    const walk = (target) => {
      for (const entry of fs.readdirSync(target, { withFileTypes: true })) {
        const full = path.join(target, entry.name)
        if (entry.isDirectory()) walk(full)
        else bytes += fs.statSync(full).size
      }
    }
    if (fs.existsSync(dir)) walk(dir)
  }
  console.log(`总计 ${(bytes / 1024 / 1024).toFixed(1)} MB`)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
