/**
 * 通路图「从差异结果导入」的走查。
 *
 * 客户手上是 221 个差异代谢物 / 几千个差异基因，手抄不现实 —— 这条路必须能跑。
 * 断言：导入后输入框被填充、来源写清楚、绘制时能映射上相当比例（不是 0）。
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
const XLSX = path.join(ROOT, '.tmp', 'transfer-input', '螃蟹代谢.xlsx')
const env = { ...process.env }; delete env['ELECTRON_RUN_AS_NODE']; delete env['DEG_DEV_MOCK']
const app = await _electron.launch({ args: ['.', `--user-data-dir=${path.join(ROOT,'.tmp','pathway-import-userdata')}`], cwd: ROOT, env, timeout: 120000 })
const win = await app.firstWindow()
await win.waitForLoadState('domcontentloaded')
const stubOpen = (p) => app.evaluate(({ dialog }, t) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [t] }) }, p)
const bodyText = () => win.evaluate(() => document.body.innerText)

try {
  await win.getByText('载入示例项目').first().waitFor({ timeout: 120000 })
  await win.locator('div.MuiCard-root', { hasText: '载入示例项目' }).getByRole('button', { name: '载入', exact: true }).click()
  await win.waitForTimeout(4000)
  await win.getByText(/^R \d/).first().waitFor({ timeout: 90000 })
  await win.waitForTimeout(1200)

  // 1) 跑一次 DE（产生可导入的差异基因）
  await win.evaluate(() => { window.location.hash = '#/module/transcriptome/analysis/de' })
  const start = win.getByRole('button', { name: '开始分析' })
  await start.waitFor({ timeout: 60000 })
  await win.waitForTimeout(2500)
  await start.click()
  await win.getByRole('button', { name: '查看结果' }).waitFor({ timeout: 600000 })
  await win.getByRole('button', { name: '查看结果' }).click()
  await win.waitForTimeout(1500)
  const closeBtn = win.getByRole('button', { name: '关闭' })
  if (await closeBtn.count()) await closeBtn.first().click().catch(() => {})

  // 2) 代谢组差异（产生可导入的差异代谢物）
  await win.evaluate(() => { window.location.hash = '#/module/metabolomics/analysis/differential' })
  await win.getByText('代谢组差异分析').first().waitFor({ timeout: 60000 })
  await stubOpen(XLSX)
  await win.getByRole('button', { name: '选择 Excel 文件' }).click()
  await win.getByRole('combobox').first().waitFor({ timeout: 60000 })
  await win.waitForTimeout(1200)
  const pick = async (label, option) => {
    await win.locator('div.MuiFormControl-root', { hasText: label }).first().locator('[role="combobox"]').click()
    await win.getByRole('option', { name: option, exact: true }).click()
  }
  await pick('分子组', 'EsQM')
  await pick('分母组', 'EsBM')
  await win.getByRole('button', { name: '运行差异分析' }).click()
  const deadline = Date.now() + 300000
  while (Date.now() < deadline && (await win.getByRole('tab', { name: '差异表' }).count()) === 0) await win.waitForTimeout(500)
  console.log('  代谢组差异完成')

  // 3) 通路图页：导入基因 + 导入代谢物
  await win.evaluate(() => { window.location.hash = '#/module/metabolomics/analysis/pathway' })
  await win.getByText('通路图（Pathview）').first().waitFor({ timeout: 60000 })
  await win.waitForTimeout(1200)
  await win.getByRole('button', { name: '从差异结果导入' }).first().click()
  await win.waitForTimeout(2500)
  let text = await bodyText()
  const geneNote = (text.match(/已从[^\n]*导入\s*\d+\s*行[^\n]*/) || [''])[0]
  expect('导入差异基因：填充成功并写出来源', /已从.*导入\s*\d+\s*行/.test(text), geneNote)
  await win.getByRole('button', { name: '从差异结果导入' }).nth(1).click()
  await win.waitForTimeout(2500)
  text = await bodyText()
  expect('导入差异代谢物：填充成功', /已从.*metab_de\.csv.*导入\s*\d+\s*行/.test(text),
    (text.match(/已从[^\n]*导入[^\n]*/) || [''])[0].slice(0, 90))

  await win.getByRole('button', { name: '绘制通路图' }).click()
  await win.getByText(/图片来源/).first().waitFor({ timeout: 300000 })
  await win.waitForTimeout(1500)
  text = await bodyText()
  const summary = (text.match(/hsa00010[^\n]*/) || [''])[0]
  const genesMapped = /基因 (\d+)\/(\d+)/.exec(text)
  console.log('  绘制结果：', summary)
  expect('导入的基因有相当比例映射上（>0）', genesMapped !== null && Number(genesMapped[1]) > 0, summary)
  await win.locator('img[alt="hsa00010"]').scrollIntoViewIfNeeded()
  await win.screenshot({ path: path.join(SHOTS, '04-imported.png') })
} catch (error) {
  console.log('ERR:', error instanceof Error ? error.message : String(error))
  await win.screenshot({ path: path.join(SHOTS, 'FAIL-import.png') })
  console.log((await bodyText()).slice(-600))
} finally { await app.close() }
console.log(`\n${results.filter(Boolean).length}/${results.length} 通过`)
process.exit(results.every(Boolean) ? 0 : 1)
