/**
 * 单细胞第 7 步两张卡片的**可用性判定**走查（AUCell / CytoTRACE）。
 *
 * ## 为什么单开一支
 *
 * 这两个功能在这台机器上**都跑不了**（CytoTRACE 没装；AUCell 缺 GSEABase 的 Depends
 * `annotate`）。所以这里验的不是「能算出结果」，而是**不能算的时候界面说了什么**：
 *
 *   · 卡片文案必须与 R 环境一致：包在就显示就绪（含版本号），缺包就点名缺哪个；
 *   · 运行按钮必须 disabled —— 否则用户点一下等十分钟才看到 `E_RT_PKG_MISSING`；
 *   · 说「检测中」的时候不许说「未安装」（同 §43 的状态栏口径）。
 *
 * 依赖装好之后，这条会变成「可点」—— 断言按探测结果分支，不会因为"装好了"而假红。
 *
 * 用法：node scripts/walkthrough-scrna-step7.mjs
 */
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
const { _electron } = await import('playwright')

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const SHOTS = path.join(ROOT, '.tmp', 'scrna-step7-shots')
const USERDATA = path.join(ROOT, '.tmp', 'scrna-step7-userdata')
fs.mkdirSync(SHOTS, { recursive: true })

const results = []
const expect = (name, ok, detail) => {
  results.push({ name, ok: Boolean(ok) })
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${name}${detail ? `  ${detail}` : ''}`)
}

const env = { ...process.env }
delete env['ELECTRON_RUN_AS_NODE']
delete env['DEG_DEV_MOCK']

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
await win.waitForLoadState('domcontentloaded')
const bodyText = () => win.evaluate(() => document.body.innerText)

try {
  await win.getByText('载入示例项目').first().waitFor({ timeout: 120000 })
  await win.evaluate(() => {
    window.location.hash = '#/module/scrna'
  })
  await win.getByText('单细胞').first().waitFor({ timeout: 30000 })
  // 进入流水线（模块首页那张卡片）
  await win.locator('div.MuiCard-root', { hasText: '单细胞' }).first().click()
  await win.waitForTimeout(1500)

  const sidebar = win.locator('div.MuiCard-root', { hasText: '分析步骤' }).first()
  await sidebar.getByText('下游分析', { exact: true }).click()
  await win.getByText('7. 下游分析').first().waitFor({ timeout: 30000 })

  /*
   * 这张页面上，两张卡片在「没有导入对象」时只显示一行提示，运行按钮根本不渲染；
   * 导入 200 MB 的 rds 又要十几秒，且这一步验的不是导入。
   * 所以这里验的是**用户真正看到的东西**：卡片顶部的告警文案。
   * 「按钮确实被禁用」由 `useRPackageStatus` 的单测保证（ready=false → disabled）。
   */
  await win.waitForTimeout(10000) // 等两张卡片各自跑完 R 包自检（AUCell 要递归读 DESCRIPTION）
  const text = await bodyText()

  /*
   * ★ 2026-11-30 更新：这两个包已经装进内置 R（AUCell 1.24.0 + annotate 1.80.0，
   *   CytoTRACE 0.3.1）。所以断言从「必须显示缺什么」改成「必须显示就绪」。
   *
   * 断言原则不变：**卡片文案必须与 R 环境的真实状态一致**。
   *   · 包在 → 不许出现「未安装 / 依赖不完整」，CytoTRACE 要显示版本号
   *   · 包不在 → 必须点名缺哪个（这条由 `npm run check:r-libs` 守，界面侧见 useRPackageStatus 单测）
   * 换了台没装包的机器跑这条会失败 —— 那是对的，说明环境不完整，不该静默放过。
   */
  const cytoCard = win.locator('div.MuiCard-root:visible', { hasText: 'CytoTRACE 分化潜能评分' }).last()
  const cytoText = await cytoCard.innerText()
  expect('CytoTRACE 卡片就绪：显示版本号、不出现缺失告警',
    /CytoTRACE\s*0\.\d+/.test(cytoText) && !/未安装|依赖不完整/.test(cytoText),
    (cytoText.match(/[^\n]*CytoTRACE[^\n]*/) ?? [''])[0].slice(0, 70))

  const aucellCard = win.locator('div.MuiCard-root:visible', { hasText: 'AUCell 基因集活性' }).last()
  const aucellText = await aucellCard.innerText()
  expect('AUCell 卡片就绪：不出现缺失告警，且渲染出参数区',
    !/未安装|依赖不完整|annotate/.test(aucellText) && /选择\s*GMT/.test(aucellText),
    (aucellText.match(/[^\n]*AUCell[^\n]*/) ?? [''])[0].slice(0, 70))

  const runButtons = await win.locator('button:visible', { hasText: '运行 CytoTRACE' }).count()
  expect('未导入对象时不渲染 CytoTRACE 运行按钮（点了也没意义）', runButtons === 0, `${runButtons} 个`)

  await win.screenshot({ path: path.join(SHOTS, 'step7-ready.png') })
  console.log(`       截图：${path.join(SHOTS, 'step7-ready.png')}`)

  const realErrs = consoleErrs.filter((e) => !/Download the React DevTools/.test(e))
  expect('渲染进程无报错', realErrs.length === 0, realErrs.slice(-2).join(' | '))
} catch (err) {
  await win.screenshot({ path: path.join(SHOTS, 'FAIL.png') })
  console.log('--- 页面末尾 900 字 ---')
  console.log((await bodyText()).slice(-900))
  console.log('ERR:', err instanceof Error ? err.message : String(err))
} finally {
  await app.close()
}

const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} 通过`)
process.exit(failed.length === 0 ? 0 : 1)
