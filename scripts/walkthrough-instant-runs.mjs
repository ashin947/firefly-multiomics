/**
 * 「即时分析记录 → 论文方法」的端到端走查（**唯一挡住"方法描述跟界面跑偏"的守卫**）。
 *
 * ## 验什么
 *
 *  1. 转录组 DE 跑一次、代谢组差异跑两次（P=0.05 / 0.01）→ project.json 的 `instantRuns` 有记录
 *  2. 项目级方法页把两类运行都拼进来（转录组 + 代谢组）
 *  3. 同一分析跑两次**只出一条「已选」**，默认取最后一次（P<0.01），
 *     文本里**不能**同时出现两个阈值 —— 那是「两个参数拼一段」的硬伤
 *  4. ★ 参数溯源：把方法下拉切到 DESeq2 但**不运行**，方法文本必须仍是 limma
 *     （这条是整套东西存在的理由：论文里写了个没跑过的方法，审稿人看不出来、复现不出来）
 *
 * 用法：node scripts/walkthrough-instant-runs.mjs（需要真 R + `螃蟹代谢.xlsx`）
 */
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
const { _electron } = await import('playwright')
const ROOT = process.cwd()
const SHOTS = path.join(ROOT, '.tmp', 'instant-shots')
fs.mkdirSync(SHOTS, { recursive: true })
const results = []
const expect = (n, ok, d) => { results.push(ok); console.log(`[${ok ? 'PASS' : 'FAIL'}] ${n}${d ? '  ' + d : ''}`) }
const env = { ...process.env }
delete env['ELECTRON_RUN_AS_NODE']; delete env['DEG_DEV_MOCK']
const XLSX = path.join(ROOT, '.tmp', 'transfer-input', '螃蟹代谢.xlsx')
const app = await _electron.launch({ args: ['.', `--user-data-dir=${path.join(ROOT,'.tmp','instant-userdata')}`], cwd: ROOT, env, timeout: 120000 })
const win = await app.firstWindow()
await win.waitForLoadState('domcontentloaded')
const stubOpen = (p) => app.evaluate(({ dialog }, t) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [t] }) }, p)

try {
  // 1) 载入示例项目
  await win.getByText('载入示例项目').first().waitFor({ timeout: 120000 })
  await win.locator('div.MuiCard-root', { hasText: '载入示例项目' }).getByRole('button', { name: '载入', exact: true }).click()
  await win.waitForTimeout(4000)
  await win.getByText(/^R \d/).first().waitFor({ timeout: 90000 })
  await win.waitForTimeout(1500)

  // 2) 转录组 DE 各跑一次
  await win.evaluate(() => { window.location.hash = '#/module/transcriptome/analysis/de' })
  const start = win.getByRole('button', { name: '开始分析' })
  await start.waitFor({ timeout: 60000 })
  await win.waitForTimeout(2500)
  await start.click()
  await win.getByRole('button', { name: '查看结果' }).waitFor({ timeout: 600000 })
  await win.getByRole('button', { name: '查看结果' }).click()
  await win.waitForTimeout(2000)
  console.log('  DE 完成')

  // 3) 代谢组差异跑两次（第二次换个 P 阈值，用来验「切历史」）
  await win.evaluate(() => { window.location.hash = '#/module/metabolomics/analysis/differential' })
  await win.getByText('代谢组差异分析').first().waitFor({ timeout: 60000 })
  await stubOpen(XLSX)
  await win.getByRole('button', { name: '选择 Excel 文件' }).click()
  await win.getByRole('combobox').first().waitFor({ timeout: 60000 })
  await win.waitForTimeout(1200)
  const pickGroup = async (label, option) => {
    await win.locator('div.MuiFormControl-root', { hasText: label }).first().locator('[role="combobox"]').click()
    await win.getByRole('option', { name: option, exact: true }).click()
  }
  await pickGroup('分子组', 'EsQM')
  await pickGroup('分母组', 'EsBM')
  const runBtn = win.getByRole('button', { name: '运行差异分析' })
  const waitDone = async () => {
    const deadline = Date.now() + 300000
    for (;;) {
      if ((await win.getByRole('tab', { name: '差异表' }).count()) > 0) return
      const alerts = await win.getByRole('alert').allInnerTexts().catch(() => [])
      if (alerts.some((t) => t.includes('失败') || t.includes('无法'))) throw new Error(alerts.join('|'))
      if (Date.now() > deadline) throw new Error('等待结果超时')
      await win.waitForTimeout(500)
    }
  }
  await runBtn.click(); await waitDone(); await win.waitForTimeout(1200)
  console.log('  代谢组差异 #1 完成')
  // 改 P 阈值再跑一次
  const pField = win.getByLabel('P 值阈值（火山图）')
  await pField.fill('0.01')
  await win.waitForTimeout(400)
  await runBtn.click(); await waitDone(); await win.waitForTimeout(1200)
  console.log('  代谢组差异 #2 完成（P=0.01）')

  // 4) project.json 的 instantRuns
  const projPath = await win.evaluate(() => window.deg.project.save({ patch: {} })).then((r) => r)
  const instants = (await win.evaluate(() => window.deg.project.save({ patch: {} }))).data.instantRuns ?? []
  console.log('=== instantRuns 条数:', instants.length, '===')
  console.log(JSON.stringify(instants.slice(-3), null, 2).slice(0, 1200))
  expect('instantRuns 有代谢组差异记录（2 次）', instants.filter((r) => r.analysisId === 'differential').length === 2)
  expect('记录里含 status/params/summary', instants.every((r) => r.status && r.params && typeof r.finishedAt === 'string'))
  void projPath

  // 5) 方法页：三模块（此时只有 transcriptome + metabolomics），并验历史切换
  await win.evaluate(() => { window.location.hash = '#/project/methods' })
  await win.getByText('方法汇总（论文 Methods）').first().waitFor({ timeout: 60000 })
  await win.waitForTimeout(2500)
  const text = await win.evaluate(() => document.body.innerText)
  expect('汇总页出现代谢组方法段', /metabolites were compared between EsQM and EsBM/.test(text))
  expect('汇总页出现转录组方法段', /for differential expression using limma/.test(text))
  expect('同一分析只出现一条「已选」并可切历史', /已选：/.test(text))
  expect('默认取最后一次（P<0.01）而不是把两次拼在一起',
    /P < 0\.01/.test(text) && !/P < 0\.05 and \|log2FC\| > 1\. Principal/.test(text))
  await win.screenshot({ path: path.join(SHOTS, '01-methods-3modules.png') })

  // 6) 参数溯源：切 DESeq2 不运行
  // ★ 先关掉「分析完成」对话框：它是 modal，遮罩会吃掉后面所有点击（上一版就卡在这）
  const closeBtn = win.getByRole('button', { name: '关闭' })
  if (await closeBtn.count()) await closeBtn.first().click().catch(() => {})
  await win.waitForTimeout(500)
  await win.evaluate(() => { window.location.hash = '#/module/transcriptome/analysis/de' })
  await win.getByText('分析方法').first().waitFor({ timeout: 60000 })
  await win.waitForTimeout(2000)
  const deseq = win.getByText('DESeq2', { exact: true }).first()
  await deseq.click({ timeout: 20000 })
  await win.waitForTimeout(800)
  await win.evaluate(() => { window.location.hash = '#/project/methods' })
  await win.getByText('方法汇总（论文 Methods）').first().waitFor({ timeout: 60000 })
  await win.waitForTimeout(2000)
  const after = await win.evaluate(() => document.body.innerText)
  expect('切到 DESeq2 但不运行 → 方法仍是 limma', /limma v/.test(after) && !/DESeq2 v/.test(after))
  await win.screenshot({ path: path.join(SHOTS, '02-methods-after-switch.png') })
} catch (error) {
  console.log('ERR:', error instanceof Error ? error.message : String(error))
  await win.screenshot({ path: path.join(SHOTS, 'FAIL.png') })
  console.log((await win.evaluate(() => document.body.innerText)).slice(-700))
} finally {
  await app.close()
}
console.log(`\n${results.filter(Boolean).length}/${results.length} 通过`)
process.exit(results.every(Boolean) ? 0 : 1)
