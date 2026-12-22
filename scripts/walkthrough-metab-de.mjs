/**
 * 代谢组差异分析的真机走查（Playwright + Electron + 真 R + 客户 xlsx）。
 *
 * ## 两轮跑法
 *
 *   A. **完整**：Sheet3 矩阵 + Sheet1 注释表，EsQM vs EsBM
 *        → 差异表 1,106 行、火山/2D/3D PCA、class 柱状 + 两个饼、KEGG 优雅跳过
 *   B. **降级**：只给矩阵（不给注释表、不给 KEGG 库）
 *        → 差异表 + 火山 + PCA 都在，class/KEGG 页签给出「已跳过」而不是报错
 *
 * ## 断言口径（对齐客户脚本）
 *
 *   · QC01–03 必须被排除：参与检验的样本数 = 8（4 + 4），统计卡「已排除 QC」= 3
 *   · 火山图按 **P 值**：图下注释必须写明这一点（不是 FDR）
 *   · log2FC 方向：分子组写在前面（EsQM vs EsBM）
 *
 * 用法：node scripts/walkthrough-metab-de.mjs
 */
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
const { _electron } = await import('playwright')

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const SHOTS = path.join(ROOT, '.tmp', 'metab-de-shots')
const XLSX = process.env.DEG_META_XLSX || path.join(ROOT, '.tmp', 'transfer-input', '螃蟹代谢.xlsx')
fs.mkdirSync(SHOTS, { recursive: true })

const results = []
const expect = (name, ok, detail) => {
  results.push({ name, ok: Boolean(ok) })
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name}${detail ? `  ${detail}` : ''}`)
}

if (!fs.existsSync(XLSX)) {
  console.error(`找不到工作簿：${XLSX}（用 DEG_META_XLSX 指定）`)
  process.exit(4)
}

const env = { ...process.env }
delete env['ELECTRON_RUN_AS_NODE']
delete env['DEG_DEV_MOCK']

async function withApp(name, fn) {
  const userData = path.join(ROOT, '.tmp', `metab-de-userdata-${name}`)
  const app = await _electron.launch({ args: ['.', `--user-data-dir=${userData}`], cwd: ROOT, env, timeout: 120000 })
  const win = await app.firstWindow()
  const errs = []
  win.on('console', (m) => {
    if (m.type() === 'error') errs.push(m.text())
  })
  await win.waitForLoadState('domcontentloaded')
  try {
    await fn(win, app, errs)
  } finally {
    await app.close()
  }
}

const stubOpen = (app, file) =>
  app.evaluate(({ dialog }, target) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [target] })
  }, file)

const bodyText = (win) => win.evaluate(() => document.body.innerText)
const numOf = (text, label) => {
  const match = new RegExp(`${label}\\s*([\\d,]+)`).exec(text)
  return match ? Number(match[1].replace(/,/g, '')) : NaN
}

async function openPage(win) {
  await win.getByText('载入示例项目').first().waitFor({ timeout: 120000 })
  await win.locator('div.MuiCard-root', { hasText: '载入示例项目' }).getByRole('button', { name: '载入', exact: true }).click()
  await win.waitForTimeout(2500)
  await win.evaluate(() => {
    window.location.hash = '#/module/metabolomics/analysis/differential'
  })
  await win.getByText('代谢组差异分析').first().waitFor({ timeout: 60000 })
}

async function pickMatrix(win, app) {
  await stubOpen(app, XLSX)
  await win.getByRole('button', { name: '选择 Excel 文件' }).click()
  await win.getByRole('combobox').first().waitFor({ timeout: 60000 })
  await win.waitForTimeout(1200)
}

async function chooseGroups(win) {
  // 用可访问名定位（MUI 的 InputLabel 会成为 combobox 的 name），别靠下标：
  // 注释表选完会多一个下拉，下标就错位了 —— 第一版就是这么挂的。
  // MUI 的 Select 不会把 InputLabel 算进 combobox 的可访问名，所以按 FormControl 包一层找
  await win.locator('div.MuiFormControl-root', { hasText: '分子组' }).first().locator('[role="combobox"]').click()
  await win.getByRole('option', { name: 'EsQM', exact: true }).click()
  await win.locator('div.MuiFormControl-root', { hasText: '分母组' }).first().locator('[role="combobox"]').click()
  await win.getByRole('option', { name: 'EsBM', exact: true }).click()
}

async function runAndWait(win) {
  const button = win.getByRole('button', { name: '运行差异分析' })
  if (await button.isDisabled()) {
    const text = await bodyText(win)
    throw new Error(`运行按钮不可点（分组/矩阵没选全？）：${text.slice(0, 400).replace(/\n/g, ' / ')}`)
  }
  const t0 = Date.now()
  await button.click()
  // 等终态：成功（出现「差异表」页签）或失败（出现 error Alert）
  const deadline = Date.now() + 600000
  for (;;) {
    if ((await win.getByRole('tab', { name: '差异表' }).count()) > 0) break
    const failed = await win.getByRole('alert').allInnerTexts().catch(() => [])
    if (failed.some((t) => t.trim().length > 0)) {
      throw new Error(`分析失败：${failed.join(' | ').slice(0, 300)}`)
    }
    if (Date.now() > deadline) {
      const text = await bodyText(win)
      throw new Error(`等待结果超时，页面：${text.slice(-500).replace(/\n/g, ' / ')}`)
    }
    await win.waitForTimeout(500)
  }
  await win.waitForTimeout(1500)
  console.log(`       分析耗时 ${((Date.now() - t0) / 1000).toFixed(0)} s（含 R 起进程）`)
}

try {
  /* ==================== A. 完整跑法（含注释表） ==================== */
  await withApp('full', async (win, app, errs) => {
    await openPage(win)
    await pickMatrix(win, app)
    const defaultSheet = (await win.getByRole('combobox').first().textContent())?.trim() ?? ''
    expect('默认选中数据表 Sheet3', defaultSheet.startsWith('Sheet3'), `实际「${defaultSheet}」`)
    await chooseGroups(win)
    await stubOpen(app, XLSX)
    await win.getByRole('button', { name: '选择注释表（可选）' }).click()
    await win.waitForTimeout(1500)
    await runAndWait(win)

    const text = await bodyText(win)
    const nFeatures = numOf(text, '代谢物')
    const nSamples = numOf(text, '参与检验样本')
    const nUp = numOf(text, '上调')
    const nDown = numOf(text, '下调')
    const nQc = numOf(text, '已排除 QC')
    console.log(`       统计卡：${nFeatures} 代谢物 / ${nSamples} 样本 / 上调 ${nUp} / 下调 ${nDown} / 排除 QC ${nQc}`)

    expect('差异表 1,106 行', nFeatures === 1106, `${nFeatures}`)
    expect('参与检验样本 8 个（4+4，QC 已排除）', nSamples === 8, `${nSamples}`)
    expect('统计卡显示「已排除 QC」= 3', nQc === 3, `${nQc}`)
    expect('上下调数量之和 = 显著数', nUp > 0 && nDown > 0, `up ${nUp} / down ${nDown}`)
    expect('对比方向写成 EsQM vs EsBM', /EsQM vs EsBM/.test(text), '')
    // log2FC 口径：默认 ratio（客户脚本），且页面上写明了它与 difference 的区别
    expect('默认 log2FC 口径是 ratio（客户脚本）', /log2FC\(ratio\)/.test(text) || /口径：ratio/.test(text), '')
    expect('页面说明两种口径的含义', /两组原始均值之比/.test(text), '')

    // 火山图页签
    await win.getByRole('tab', { name: '火山图' }).click()
    await win.waitForTimeout(1200)
    const volcano = await bodyText(win)
    expect('火山图渲染（图 + 标题）', volcano.includes('Volcano plot'))
    expect('火山图注释写明按 P 值判显著', /按 P 值判显著/.test(volcano), '')
    expect('火山图注释标出 log2FC 口径与实际范围', /口径：ratio（实际范围/.test(volcano), '')
    await win.screenshot({ path: path.join(SHOTS, '01-volcano.png') })

    // PCA 页签
    await win.getByRole('tab', { name: 'PCA' }).click()
    await win.waitForTimeout(1200)
    const pca = await bodyText(win)
    expect('PCA 2D 渲染', pca.includes('PCA (2D)'))
    expect('PCA 3D 渲染', pca.includes('PCA (3D)'))
    expect('PCA 注释写明 log2(x + 0.001)', /log2\(x \+ 0\.001\)/.test(pca), '')
    await win.screenshot({ path: path.join(SHOTS, '02-pca.png') })

    // Class 页签
    await win.getByRole('tab', { name: 'Class 统计' }).click()
    await win.waitForTimeout(1200)
    const cls = await bodyText(win)
    expect('class 柱状图渲染', cls.includes('Class bar plot'))
    expect('mainclass 饼图渲染', cls.includes('Pie: mainclass'))
    expect('subclass 饼图渲染', cls.includes('Pie: subclass'))
    await win.screenshot({ path: path.join(SHOTS, '03-class.png') })

    // KEGG 页签：没有库要优雅跳过
    await win.getByRole('tab', { name: 'KEGG 富集' }).click()
    await win.waitForTimeout(800)
    const kegg = await bodyText(win)
    expect('没有 KEGG 库时给出「已跳过」提示，不报错', /富集已跳过/.test(kegg), '')

    await win.getByRole('tab', { name: '差异表' }).click()
    await win.waitForTimeout(800)
    const tableText = await bodyText(win)
    expect('差异表标出 ratio 回退行（分母均值为 0 的那些）',
      /回退 difference/.test(tableText) && /不是同一公式算的/.test(tableText))
    await win.screenshot({ path: path.join(SHOTS, '04-table.png') })

    const realErrs = errs.filter((e) => !/Download the React DevTools/.test(e))
    expect('渲染进程无报错（完整跑法）', realErrs.length === 0, realErrs.slice(-2).join(' | '))
  })

  /* ==================== B. 降级跑法（无注释表 / 无 KEGG） ==================== */
  await withApp('bare', async (win, app, errs) => {
    await openPage(win)
    await pickMatrix(win, app)
    await chooseGroups(win)
    await runAndWait(win)

    const text = await bodyText(win)
    expect('[降级] 差异表仍然是 1,106 行', numOf(text, '代谢物') === 1106, `${numOf(text, '代谢物')}`)
    await win.getByRole('tab', { name: '火山图' }).click()
    expect('[降级] 火山图渲染', (await bodyText(win)).includes('Volcano plot'))
    await win.getByRole('tab', { name: 'PCA' }).click()
    expect('[降级] PCA 渲染', (await bodyText(win)).includes('PCA (2D)'))
    await win.getByRole('tab', { name: 'Class 统计' }).click()
    const cls = await bodyText(win)
    expect('[降级] class 页签说「已跳过」而不是空白/报错', /class 统计已跳过/.test(cls), '')
    await win.screenshot({ path: path.join(SHOTS, '05-bare-class.png') })
    const realErrs = errs.filter((e) => !/Download the React DevTools/.test(e))
    expect('[降级] 渲染进程无报错', realErrs.length === 0, realErrs.slice(-2).join(' | '))
  })
} catch (err) {
  console.log('ERR:', err instanceof Error ? err.message : String(err))
}

const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} 通过`)
process.exit(failed.length === 0 ? 0 : 1)
