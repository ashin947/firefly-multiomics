#!/usr/bin/env node
/**
 * 生成代谢物—通路库 `resources/pathway/metab_pathway.tsv`（跨物种通用）。
 *
 * ## 为什么这份文件是代谢组富集的前提
 *
 * clusterProfiler 的 `enricher` 需要 `TERM2GENE`（通路 ↔ 基因/代谢物 两列）。
 * 客户那份 `meta-kegg 汇总.txt` 一直没给，于是代谢组富集长期是「已跳过」。
 * 其实 KEGG 的 REST 一次就能拉全：
 *
 *   rest.kegg.jp/link/pathway/cpd   → pathway \t cpd（约 2 万条）
 *   rest.kegg.jp/list/pathway       → pathway \t 名称（约 588 条参考通路）
 *
 * 只保留 **参考通路 map#####**：物种特异通路（hsa#####/mmu#####…）与参考通路是同一条，
 * 两套都收会让富集结果里同一条通路出现两次（还互相抢显著性）。
 *
 * ## 为什么要有这个脚本，而不是直接放一个 tsv
 *
 * KEGG 会更新（新增化合物、通路改名）。留一个"不知道从哪来、也不知道怎么更新"的
 * 数据文件，下次要改就只能重抓一遍再手工比对。这两个 curl 加起来 20 行，值得脚本化。
 *
 * 用法：node scripts/build-metab-pathway-lib.mjs
 */
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const TARGET = path.join(ROOT, 'resources', 'pathway', 'metab_pathway.tsv')

async function download(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(180000) })
  if (!response.ok) throw new Error(`HTTP ${response.status} ${url}`)
  return response.text()
}

async function main() {
  console.log('拉取 KEGG 代谢物-通路关联 …')
  const linkText = await download('https://rest.kegg.jp/link/pathway/cpd')
  console.log('拉取参考通路名称 …')
  const listText = await download('https://rest.kegg.jp/list/pathway')

  const names = new Map()
  for (const line of listText.split('\n')) {
    const [rawId, rawName] = line.split('\t')
    if (!rawId || !rawName) continue
    // list/pathway 一次只给参考通路（map#####），但仍显式判前缀，防止将来混入物种通路
    if (!rawId.startsWith('map')) continue
    names.set(rawId.trim().replace(/^map/, ''), rawName.split(';')[0].trim())
  }

  const rows = []
  for (const line of linkText.split('\n')) {
    const [left, right] = line.split('\t')
    if (!left || !right) continue
    // ★ 顺序是 `cpd:C00022 \t path:map00010`（左化合物、右通路）。
    //   写反了会得到 0 行 —— 第一次就是这么空的，还差点把一个 918 KB 的库覆盖成空文件。
    const cpd = left.trim().replace(/^cpd:/, '')
    const pathRaw = right.trim().replace(/^path:/, '')
    if (!pathRaw.startsWith('map')) continue
    const pathway = pathRaw.replace(/^map/, '')
    const name = names.get(pathway)
    if (!name) continue
    rows.push(`${pathway}\t${cpd}\t${name}`)
  }

  fs.mkdirSync(path.dirname(TARGET), { recursive: true })
  const header = [
    '# KEGG 代谢物-参考通路映射（rest.kegg.jp/link/pathway/cpd + list/pathway）',
    '# 仅含参考通路 map#####；物种特异通路（hsa##### 等）不收录，避免同一通路重复',
    'pathway\tcpd\tpathway_name'
  ].join('\n')
  fs.writeFileSync(TARGET, `${header}\n${rows.join('\n')}\n`, 'utf8')

  const pathways = new Set(rows.map((row) => row.split('\t')[0]))
  console.log(`\n${TARGET}`)
  console.log(`  ${rows.length} 行 · ${pathways.size} 条通路 · ${(fs.statSync(TARGET).size / 1024).toFixed(0)} KB`)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
