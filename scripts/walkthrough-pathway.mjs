/**
 * 通路图（Pathview）的真机走查。
 *
 * 两条断言直接对应客户最容易被坑的地方：
 *   · 正常出图（基因 5/5、代谢物 4/4，且标明图片来源 = 内置/缓存/联网）；
 *   · **映射率为 0 时必须报错、不能出白图** —— 名称对不上 KEGG 时
 *     pathview 会"成功"返回一张没有颜色的底图，用户以为画完了。
 *
 * 用法：node scripts/walkthrough-pathway.mjs（需要 resources/pathview 资源已就绪）
 */
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
const { _electron } = await import('playwright')
const ROOT = process.cwd()
const SHOTS = path.join(ROOT, '.tmp', 'pathway-shots')
fs.mkdirSync(SHOTS, { recursive: true })
const results = []
const expect = (n, ok, d) => { results.push(ok); console.log(`[${ok ? 'PASS' : 'FAIL'}] ${n}${d ? '  ' + d : ''}`) }
const env = { ...process.env }; delete env['ELECTRON_RUN_AS_NODE']; delete env['DEG_DEV_MOCK']
const app = await _electron.launch({ args: ['.', `--user-data-dir=${path.join(ROOT,'.tmp','pathway-userdata')}`], cwd: ROOT, env, timeout: 120000 })
const win = await app.firstWindow()
await win.waitForLoadState('domcontentloaded')
try {
  await win.getByText('载入示例项目').first().waitFor({ timeout: 120000 })
  await win.locator('div.MuiCard-root', { hasText: '载入示例项目' }).getByRole('button', { name: '载入', exact: true }).click()
  await win.waitForTimeout(3500)
  await win.evaluate(() => { window.location.hash = '#/module/metabolomics/analysis/pathway' })
  await win.getByText('通路图（Pathview）').first().waitFor({ timeout: 60000 })
  await win.waitForTimeout(1500)

  // A. 正常：5 基因 + 4 化合物
  const geneBox = win.getByPlaceholder(/3098/)
  const cpdBox = win.getByPlaceholder(/C00031/)
  await geneBox.fill('3098\t1.5\n5213\t2.0\n5214\t-1.5\n5223\t0.5\n2821\t-0.8')
  await cpdBox.fill('C00031\t1.2\nC00022\t-1.1\nC00186\t0.9\nC00074\t-0.6')
  await win.getByRole('button', { name: '绘制通路图' }).click()
  await win.getByText(/图片来源/).first().waitFor({ timeout: 300000 })
  await win.waitForTimeout(1500)
  let text = await win.evaluate(() => document.body.innerText)
  expect('正常出图：基因 5/5、代谢物 4/4', /基因 5\/5 .* 代谢物 4\/4/.test(text), (text.match(/hsa00010[^\n]*/) || [''])[0])
  expect('标明图片来源（内置/缓存/联网）', /图片来源：/.test(text))
  const imgOk = await win.locator('img[alt="hsa00010"]').count()
  expect('通路图渲染到页面', imgOk > 0)
  await win.locator('img[alt="hsa00010"]').scrollIntoViewIfNeeded()
  await win.waitForTimeout(500)
  await win.screenshot({ path: path.join(SHOTS, '01-normal.png') })
  await win.screenshot({ path: path.join(SHOTS, '01b-normal-full.png'), fullPage: true })

  // A2. symbol 输入（TP53/GAPDH/PFKM/GPI）→ 必须映射到 Entrez 并上色
  await geneBox.fill('TP53\t1.5\nGAPDH\t-1.2\nPFKM\t2.0\nGPI\t-0.8')
  await cpdBox.fill('')
  await win.locator('div.MuiFormControl-root', { hasText: 'Entrez ID' }).first().locator('[role="combobox"]').click()
  await win.getByRole('option', { name: 'Symbol', exact: true }).click()
  await win.getByRole('button', { name: '绘制通路图' }).click()
  await win.waitForTimeout(2000)
  await win.getByText(/图片来源/).first().waitFor({ timeout: 300000 })
  text = await win.evaluate(() => document.body.innerText)
  expect('symbol 输入 4 个基因全部映射成功（走 org.Hs.eg.db）',
    /基因 4\/4/.test(text), (text.match(/hsa00010[^\n]*/) || [''])[0])
  await win.locator('img[alt="hsa00010"]').scrollIntoViewIfNeeded()
  await win.screenshot({ path: path.join(SHOTS, '03-symbol.png') })

  // A3. 输入 "CDS"（KEGG 旧基因表第 2 列那种垃圾值）→ 必须报"映射不上"，不许静默上色
  await geneBox.fill('CDS\t1.0')
  await win.getByRole('button', { name: '绘制通路图' }).click()
  await win.waitForTimeout(4000)
  text = await win.evaluate(() => document.body.innerText)
  expect('输入 CDS 必须报无法映射，绝不静默上色',
    /no gene or metabolite could be mapped|无法映射|没有/.test(text),
    (text.match(/[^\n]*(映射|mapped)[^\n]*/) || [''])[0].slice(0, 80))

  // B. 映射率 0：非 KEGG 名称
  await cpdBox.fill('Dulcisisoflavone\t1\nMorusinol\t2')
  await geneBox.fill('')
  await win.getByRole('button', { name: '绘制通路图' }).click()
  await win.waitForTimeout(4000)
  text = await win.evaluate(() => document.body.innerText)
  expect('映射率 0 时明确报错，不出白图', /没有|无法映射|no gene or metabolite/.test(text) && (await win.locator('img[alt="hsa00010"]').count()) === 0,
    (text.match(/[^\n]*(映射|mapped)[^\n]*/) || [''])[0].slice(0, 80))
  await win.screenshot({ path: path.join(SHOTS, '02-no-mapping.png') })
} catch (error) {
  console.log('ERR:', error instanceof Error ? error.message : String(error))
  await win.screenshot({ path: path.join(SHOTS, 'FAIL.png') })
  console.log((await win.evaluate(() => document.body.innerText)).slice(-600))
} finally { await app.close() }
console.log(`\n${results.filter(Boolean).length}/${results.length} 通过`)
process.exit(results.every(Boolean) ? 0 : 1)
