/**
 * 代谢组 QC/PCA + 样本 QC 的真机走查（Playwright + Electron + 真 R / 真 xlsx）。
 *
 * ## 为什么要单开一支
 *
 * 这两块是从 firefly 那台机器增量移植过来的，**没有任何历史验证**：
 *   · 代谢组 QC/PCA 走 Excel（xlsx）→ 解析 → 统计 → 三个图，整条链路是新的；
 *   · 样本 QC 挂在结果页里，主进程要起 R 读当前项目的矩阵。
 * 单测用桩，证明不了「真 xlsx 能读、真 R 能跑、图能出来、选错表会报错」。
 *
 * ## 客户那份工作簿的三个坑（这份脚本逐个钉住）
 *
 *  1. **Sheet1 是注释表**（class / 分子式 / m/z / RT 共 39 列），真正的矩阵在 Sheet3。
 *     默认取第一个 sheet 不会崩，会算出一张「PC1 = 分子量」的垃圾图 —— 所以断言
 *       a) 选完文件默认落在 Sheet3（服务端 recommendation，不是 sheets[0]）
 *       b) 手动切到 Sheet1 必须报「不是定量矩阵」且**不出任何结果卡**
 *  2. **量级跨 5 个数量级**（0 ~ 8.98e7）：PCA 前必须 log；结果里要能看到预处理说明。
 *  3. **QC01–03 是混样质控，不是实验分组**：PCA 上要独立配色 + 三角点。
 *
 * 用法：
 *   node scripts/walkthrough-metabolomics-qc.mjs
 *   DEG_META_XLSX=<xlsx>  指定工作簿（默认 .tmp/transfer-input/螃蟹代谢.xlsx）
 */
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
const { _electron } = await import('playwright')

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const SHOTS = path.join(ROOT, '.tmp', 'metabolomics-shots')
const USERDATA = path.join(ROOT, '.tmp', 'metabolomics-walkthrough-userdata')
const XLSX = process.env.DEG_META_XLSX || path.join(ROOT, '.tmp', 'transfer-input', '螃蟹代谢.xlsx')

fs.mkdirSync(SHOTS, { recursive: true })

const results = []
const expect = (name, ok, detail) => {
  results.push({ name, ok: Boolean(ok) })
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name}${detail ? `  ${detail}` : ''}`)
}

if (!fs.existsSync(XLSX)) {
  console.error(`找不到代谢组工作簿：${XLSX}（用 DEG_META_XLSX 指定）`)
  process.exit(4)
}

const env = { ...process.env }
delete env['ELECTRON_RUN_AS_NODE']
delete env['DEG_DEV_MOCK']
const RSCRIPT = process.env.DEG_RSCRIPT
  || (fs.existsSync(path.join(ROOT, 'resources', 'runtime', 'R', 'bin', 'Rscript.exe'))
    ? path.join(ROOT, 'resources', 'runtime', 'R', 'bin', 'Rscript.exe')
    : 'D:/R-4.3.2/bin/x64/Rscript.exe')
env['PATH'] = `${path.dirname(RSCRIPT)}${path.delimiter}${env['PATH'] ?? ''}`

const app = await _electron.launch({
  args: ['.', `--user-data-dir=${USERDATA}`],
  cwd: ROOT,
  env,
  timeout: 120000
})
const win = await app.firstWindow()
const consoleErrs = []
win.on('console', (m) => {
  if (m.type() === 'error') consoleErrs.push(m.text())
})
win.on('pageerror', (e) => consoleErrs.push('PAGEERROR: ' + e.message))
await win.waitForLoadState('domcontentloaded')

const shot = async (name) => {
  await win.screenshot({ path: path.join(SHOTS, `${name}.png`) })
  console.log(`       截图：${path.join(SHOTS, `${name}.png`)}`)
}
const stubOpen = (p) =>
  app.evaluate(({ dialog }, t) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [t] })
  }, p)
const stubSave = (p) =>
  app.evaluate(({ dialog }, t) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: t })
  }, p)
const bodyText = () => win.evaluate(() => document.body.innerText)
/** 统计卡：`有效代谢物 1,106` */
const statOf = (text, label) => {
  const m = new RegExp(`${label}\\s*([\\d,.]+)`).exec(text)
  return m ? Number(m[1].replace(/,/g, '')) : NaN
}

try {
  /* ==================== A. 代谢组 QC / PCA ==================== */
  await win.getByText('载入示例项目').first().waitFor({ timeout: 120000 })
  await win.evaluate(() => {
    window.location.hash = '#/module/metabolomics'
  })
  await win.getByText('样本质控与 PCA').first().waitFor({ timeout: 30000 })

  const moduleText = await bodyText()
  expect('代谢组模块页：qc-pca 可用', moduleText.includes('样本质控与 PCA'))
  expect('「差异代谢物分析」标为规划中（没把半成品入口打开）',
    /差异代谢物分析[\s\S]{0,400}规划中/.test(moduleText),
    (moduleText.match(/差异代谢物分析[\s\S]{0,80}/) ?? [''])[0].replace(/\n/g, ' / '))
  await shot('01-metabolomics-module')

  await win.getByText('样本质控与 PCA').first().click()
  await win.getByText('代谢组样本质控与 PCA').first().waitFor({ timeout: 30000 })
  await stubOpen(XLSX)
  await win.getByRole('button', { name: '选择 Excel 文件' }).click()
  await win.getByRole('combobox').first().waitFor({ timeout: 60000 })
  await win.waitForTimeout(600)

  // ---- ① 默认工作表 ≠ 第一个 ----
  const defaultSheet = (await win.getByRole('combobox').first().textContent())?.trim() ?? ''
  expect('默认选中的是数据表（Sheet3），不是注释表 Sheet1', defaultSheet.startsWith('Sheet3'), `实际「${defaultSheet}」`)

  const t0 = Date.now()
  await win.getByRole('button', { name: '运行质控与 PCA' }).click()
  await win.getByText('样本 PCA').first().waitFor({ timeout: 600000 })
  await win.waitForTimeout(2500)
  console.log(`[代谢组] 耗时 ${((Date.now() - t0) / 1000).toFixed(0)} s`)

  // ---- ② 解析出的行列数 ----
  const text = await bodyText()
  const nFeatures = statOf(text, '有效代谢物')
  const nSamples = statOf(text, '样本')
  const nQc = statOf(text, 'QC')
  const nExp = statOf(text, '实验样本')
  console.log(`       解析：${nFeatures} 代谢物 × ${nSamples} 样本（QC ${nQc} / 实验 ${nExp}）`)
  expect('解析出 1,106 行代谢物', nFeatures === 1106, `${nFeatures}`)
  expect('解析出 15 个样本', nSamples === 15, `${nSamples}`)
  expect('QC 识别为 3 个、实验样本 12 个', nQc === 3 && nExp === 12, `QC ${nQc} / 实验 ${nExp}`)
  expect('无「跳过行」告警（16,590 个单元格全是数值）', !/跳过/.test(text))

  // ---- ③ 样本名与分组 ----
  const groups = ['EsBM', 'EsLM', 'EsQM']
  for (const g of groups) expect(`分组 ${g} 出现`, text.includes(`${g}_`), '')
  expect('QC 样本以 QC01/02/03 出现', ['QC01', 'QC02', 'QC03'].every((q) => text.includes(q)))

  // ---- ④ 图与预处理说明 ----
  for (const t of ['样本 PCA', 'CV 累积分布', '进样顺序峰面积趋势', '样本质控指标', 'QC Spearman 相关性']) {
    expect(`区块出现：${t}`, text.includes(t))
  }
  expect('PCA 图上写明预处理（log2）', /预处理：.*log2/.test(text), '')
  expect('说明 QC 用三角点独立配色', text.includes('QC 为三角点'), '')

  // ---- ⑤ QC 质量与聚类（客户给的参照：CV 中位 7.7%）----
  const qcCv = statOf(text, 'QC 平均 CV')
  expect('QC 平均 CV 在合理范围（< 30%）', Number.isFinite(qcCv) && qcCv < 30, `${qcCv}%`)

  const chartCount = await win.locator('canvas').count()
  expect('至少画出 2 张图（PCA + CV，ECharts canvas）', chartCount >= 2, `${chartCount} 个 canvas`)

  await win.getByText('样本 PCA').first().scrollIntoViewIfNeeded()
  await win.waitForTimeout(500)
  await shot('02-metabolomics-pca')
  await win.getByText('CV 累积分布').first().scrollIntoViewIfNeeded()
  await win.waitForTimeout(500)
  await shot('03-metabolomics-cv')
  await win.getByText('QC Spearman 相关性').first().scrollIntoViewIfNeeded()
  await win.waitForTimeout(500)
  await shot('04-metabolomics-correlation')

  /* ---- ⑥ 换到 Sheet1（注释表）：必须明确报错、不能算出结果 ---- */
  await win.getByRole('combobox').first().click()
  await win.getByRole('option', { name: /^Sheet1/ }).click()
  await win.waitForTimeout(400)
  await win.getByRole('button', { name: '运行质控与 PCA' }).click()
  await win.waitForTimeout(2500)
  const errText = await bodyText()
  const hasMatrixError = /不是定量矩阵/.test(errText)
  expect('选到 Sheet1（注释表）时明确报「不是定量矩阵」', hasMatrixError,
    (errText.match(/工作表「[^」]+」[^\n]*/) ?? [''])[0].slice(0, 80))
  expect('报错后不显示任何结果卡（没有硬算出垃圾结果）', !/有效代谢物/.test(errText))
  await shot('05-metabolomics-sheet1-rejected')

  /* ==================== B. 样本 QC（结果页） ==================== */
  await win.evaluate(() => {
    window.location.hash = '#/'
  })
  await win.getByText('载入示例项目').first().waitFor({ timeout: 60000 })
  await win
    .locator('div.MuiCard-root', { hasText: '载入示例项目' })
    .getByRole('button', { name: '载入', exact: true })
    .click()
  /*
   * ★ 直接进「最近一次结果」页，不重跑差异分析。
   *
   * 走查的目的只是验样本 QC 这条链路（读当前项目矩阵 → 起 R → 出图）；
   * 重跑一次 DE 会把「DESeq2/clusterProfiler 缺失导致预检拦截」这类**与本功能无关**
   * 的环境问题带进来（实测就卡在这里：开始分析按钮 disabled）。
   * 示例项目里本来就存着分析结果，`result/latest` 直接能读。
   */
  /*
   * ★ 先等运行时自检落定再进结果页。
   *
   * 冷启动时探针要 7 秒左右，这段时间里预检会把「还不知道」当成「缺包」，
   * 于是配置页显示「R 环境缺少 limma」，开始分析按钮是灰的（实测踩到）。
   * 等状态栏不再是「正在检测」再继续，避免用环境时序问题去红掉本功能。
   */
  await win.getByText(/^R \d/).first().waitFor({ timeout: 60000 })
  await win.waitForTimeout(1500)

  await win.evaluate(() => {
    window.location.hash = '#/module/transcriptome/result/latest'
  })
  const hasResult = await win
    .getByText('样本 QC')
    .first()
    .waitFor({ timeout: 25000 })
    .then(() => true)
    .catch(() => false)

  if (!hasResult) {
    // 示例项目的结果文件不在移植包里 → 现场跑一次最轻的方法（limma-voom，约 10 s）
    console.log('       [说明] 示例项目没有可用结果，改为现场跑一次 limma + voom')
    await win.evaluate(() => {
      window.location.hash = '#/module/transcriptome/analysis/de'
    })
    const start = win.getByRole('button', { name: '开始分析' })
    await start.waitFor({ timeout: 60000 })
    await win.waitForTimeout(2000)
    if (await start.isDisabled()) {
      const pageText = await bodyText()
      throw new Error(`预检仍阻断：${(pageText.match(/[^\n]*缺少[^\n]*/) ?? [''])[0].slice(0, 80)}`)
    }
    await start.click()
    await win.getByRole('button', { name: '查看结果' }).waitFor({ timeout: 600000 })
    await win.getByRole('button', { name: '查看结果' }).click()
    await win.getByText('样本 QC').first().waitFor({ timeout: 90000 })
  }

  const qcRun = win.getByRole('button', { name: '运行 QC' })
  await qcRun.scrollIntoViewIfNeeded()
  const t1 = Date.now()
  await qcRun.click()
  await win.getByText('样本相关性').first().waitFor({ timeout: 600000 })
  await win.waitForTimeout(2500)
  console.log(`[样本 QC] 耗时 ${((Date.now() - t1) / 1000).toFixed(0)} s`)

  const qcText = await bodyText()
  expect('样本 QC 出相关性热图', qcText.includes('样本相关性'))
  expect('样本 QC 出样本 PCA', qcText.includes('样本 PCA'))
  await shot('06-sample-qc')

  // 导出 PDF（PlotExportDialog 默认 png → 切 pdf）
  const outPdf = path.join(SHOTS, 'sample-correlation.pdf')
  fs.rmSync(outPdf, { force: true })
  await stubSave(outPdf)
  await win.getByRole('button', { name: '导出样本相关性图' }).click()
  await win.getByRole('button', { name: '选择保存位置' }).waitFor({ timeout: 20000 })
  await win.getByText('PDF 矢量图').first().click()
  await win.getByRole('button', { name: '选择保存位置' }).click()
  const t2 = Date.now()
  while (Date.now() - t2 < 60000) {
    if (fs.existsSync(outPdf) && fs.statSync(outPdf).size > 5120) break
    await win.waitForTimeout(300)
  }
  const bytes = fs.existsSync(outPdf) ? fs.statSync(outPdf).size : 0
  expect('样本相关性图导出 PDF（> 5 KB、%PDF 头）',
    bytes > 5120 && fs.readFileSync(outPdf).subarray(0, 5).toString('latin1') === '%PDF-',
    `${bytes} 字节`)

  const realErrs = consoleErrs.filter((e) => !/Download the React DevTools/.test(e))
  expect('渲染进程无报错', realErrs.length === 0, realErrs.slice(-3).join(' | '))
} catch (err) {
  await shot('FAIL')
  console.log('--- 失败，页面末尾 900 字 ---')
  console.log((await bodyText()).slice(-900))
  console.log('--- 控制台错误 ---')
  console.log(consoleErrs.slice(-6).join('\n'))
  console.log('ERR:', err instanceof Error ? err.message : String(err))
} finally {
  await app.close()
}

const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} 通过`)
process.exit(failed.length === 0 ? 0 : 1)
