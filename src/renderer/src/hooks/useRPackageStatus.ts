/**
 * 「某个功能依赖的 R 包能不能真的加载」——单细胞第 7 步两个功能共用。
 *
 * ## 为什么需要它（而不是各自判断 `runtime.packages[].ok`）
 *
 * `runtime.packages` 只回答「装了没」，不回答「为什么装不上」。客户机器上的真实情况是：
 * `AUCell` 明明在 `resources/runtime/R-libs` 里，但 `library(AUCell)` 报
 * `there is no package called 'annotate'` —— 缺的是 GSEABase 的 **Depends**。
 * 卡片上写「AUCell 未安装」是错的（装了，加载不了），用户会去重装 AUCell 然后一无所获。
 *
 * 所以分两步：
 *   1. **快路径**：`runtime.packages` 说全都是 ok → 直接可用，不起 R（正常情况零开销）；
 *   2. **慢路径**：有包不可用 → 调一次 `runtime.checkPackages`（真 `requireNamespace`
 *      + 递归读 DESCRIPTION），拿到缺的依赖名，用来写清楚"缺什么"。
 *
 * ## 为什么不用两个组件各写一遍
 *
 * CytoTRACE 与 AUCell 的判定条件完全一样（能不能加载 → 能不能点）。
 * 各写一遍的结果一定是「一个说缺 annotate、一个说未安装」这种自相矛盾。
 *
 * ## 缓存
 *
 * 结果按包名组合缓存到模块级 Map：两个卡片都挂载时不会各起一次 R；
 * 用户去装完包回来重进页面，缓存还在 —— 所以提供 `refresh()`。
 */
import { useCallback, useEffect, useState } from 'react'
import type { RPackageCheckResult } from '@shared/types/runtime'
import { useRuntimeStore } from '../store/runtimeStore'
import { call } from '../utils/ipc'

export interface RFeatureStatus {
  /** 依赖齐备、可以点 */
  ready: boolean
  /** 还在检测（**不等于**不可用：不要在这时说"未安装"） */
  pending: boolean
  /** 缺失的包与依赖（去重后的包名） */
  missing: string[]
  /** 卡片上显示的一句话；ready 时为空串 */
  reason: string
  /** 重新探测（用户装完包、或换了 R 之后） */
  refresh: () => void
}

/** 按「包名组合」缓存：同一组包只查一次 */
const cache = new Map<string, RPackageCheckResult>()
const pendingCalls = new Map<string, Promise<RPackageCheckResult>>()

/**
 * 清空缓存。用户装完包/换了 R 之后需要重新判定；单测里也靠它隔离用例
 * （模块级缓存跨用例共享，不清就会串味）。
 */
export function clearRPackageStatusCache(): void {
  cache.clear()
  pendingCalls.clear()
}

function checkOnce(packages: string[]): Promise<RPackageCheckResult> {
  const key = [...packages].sort().join(',')
  const hit = cache.get(key)
  if (hit) return Promise.resolve(hit)
  const inflight = pendingCalls.get(key)
  if (inflight) return inflight
  const promise = call(window.deg.runtime.checkPackages({ packages }))
    .then((result) => {
      cache.set(key, result)
      return result
    })
    .finally(() => {
      pendingCalls.delete(key)
    })
  pendingCalls.set(key, promise)
  return promise
}

/**
 * @param packages 该功能真正需要的包（例如 AUCell 要 AUCell + GSEABase）
 * @param label    功能名，用于文案（"AUCell" / "CytoTRACE"）
 */
export function useRPackageStatus(packages: string[], label: string): RFeatureStatus {
  const runtime = useRuntimeStore((s) => s.info)
  const [detail, setDetail] = useState<RPackageCheckResult | null>(null)
  const [probing, setProbing] = useState(false)
  const [tick, setTick] = useState(0)

  const key = [...packages].sort().join(',')

  // 快路径：全局自检里这些包都 ok → 不需要再起 R 问一次
  const knownOk = Boolean(
    runtime && packages.every((name) => runtime.packages.some((pkg) => pkg.name === name && pkg.ok))
  )

  useEffect(() => {
    if (knownOk) {
      setDetail(null)
      setProbing(false)
      return
    }
    let alive = true
    setProbing(true)
    void checkOnce(packages)
      .then((result) => {
        if (alive) setDetail(result)
      })
      .catch(() => {
        if (alive) setDetail(null)
      })
      .finally(() => {
        if (alive) setProbing(false)
      })
    return () => {
      alive = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- key 是 packages 的稳定表示
  }, [key, knownOk, tick])

  const refresh = useCallback(() => {
    cache.delete(key)
    pendingCalls.delete(key)
    setTick((value) => value + 1)
  }, [key])

  if (knownOk) {
    return { ready: true, pending: false, missing: [], reason: '', refresh }
  }

  // 探针还没回来 / 正在问 R：说「检测中」，绝不说「未安装」（同 §43 的状态栏口径）
  if (probing || !runtime) {
    return {
      ready: false,
      pending: true,
      missing: [],
      reason: `正在检测 R 环境与 ${label} 分析包…`,
      refresh
    }
  }

  // 拿不到明细（IPC 失败）：按不可用处理，但说清是"查不到"而不是"没有"
  if (!detail) {
    return {
      ready: false,
      pending: false,
      missing: packages,
      reason: `无法确认 ${label} 分析包是否可用（R 包自检失败），该功能暂不可用。`,
      refresh
    }
  }

  /*
   * ★ 只看**本功能请求的包**。
   *
   * `checkPackages` 会顺手把整个 R-libs 扫一遍（发包库完整性也要用同一份结果），
   * 所以 `checked` 里还有别的包。不过滤的话：CytoTRACE 卡片会报「缺 annotate」
   * ——因为 AUCell 也在这份结果里失败了（实测就是这么错的）。
   */
  const failed = detail.checked.filter((item) => !item.ok && packages.includes(item.package))
  /*
   * 文案只报**根因**：
   *   · AUCell 加载不了，但 AUCell 是装了的 —— 根因是 annotate；
   *   · CytoTRACE 是真没装 —— 根因就是它自己（rootMissing 为空时回落到包名）。
   * 报「缺 AUCell、GSEABase、annotate」会让用户去重装 AUCell，然后一无所获。
   */
  const rootMissing = [...new Set(failed.flatMap((item) => item.rootMissing ?? []))]
  const missing =
    rootMissing.length > 0
      ? rootMissing
      : failed.map((item) => item.package)

  /*
   * 措辞分两种，不能混：
   *   · 包本身根本不在（CytoTRACE）→ 「未安装 X 分析包」；
   *   · 包在但加载不了（AUCell 缺 annotate）→ 「依赖不完整（缺 annotate）」。
   * 混用会误导：说 AUCell「未安装」，用户会去重装 AUCell；说 CytoTRACE「依赖不完整」，
   * 用户会去查它依赖什么 —— 其实它压根没装。
   */
  const selfMissing = missing.filter((name) => packages.includes(name))
  const reason =
    failed.length === 0
      ? ''
      : selfMissing.length > 0
        ? `未安装 ${selfMissing.join('、')} 分析包，该功能暂不可用。`
        : `${label} 分析包依赖不完整（缺 ${missing.join('、')}），该功能暂不可用。`
  return { ready: failed.length === 0, pending: false, missing, reason, refresh }
}
