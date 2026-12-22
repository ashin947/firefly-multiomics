/**
 * @vitest-environment jsdom
 *
 * `useRPackageStatus` 的单测 —— 第 7 步两张卡片的「能不能点」全靠它。
 *
 * ## 为什么这个 hook 必须单测
 *
 * 这两个功能在开发机上**都不可用**（CytoTRACE 没装、AUCell 缺 annotate），
 * 真机走查只能验"提示文案对不对"，验不到"按钮到底禁用没有"——
 * 因为没导入对象时按钮压根不渲染。所以判定逻辑必须在这里钉死：
 *
 *  1. 依赖缺失 → `ready=false`，且 **reason 里点名根因（annotate）**，
 *     而不是笼统的"不可用"，更不能说"未安装 AUCell"（装了，是加载不了）；
 *  2. 探针没回来 → `pending=true`，文案是"正在检测"，不允许出现"未安装"；
 *  3. 全 ok → `ready=true`、`reason=''`；
 *  4. 快路径：全局自检已说全部 ok 时**不再起 R**（不调 checkPackages）。
 */
import { cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearRPackageStatusCache, useRPackageStatus } from '../useRPackageStatus'
import { useRuntimeStore } from '../../store/runtimeStore'
import type { RRuntimeInfo } from '@shared/types/runtime'

const checkPackages = vi.fn()

function runtimeInfo(packages: { name: string; ok: boolean }[]): RRuntimeInfo {
  return {
    ok: true,
    source: 'bundled',
    rscriptPath: 'D:/R/bin/Rscript.exe',
    rHome: 'D:/R',
    version: '4.3.2',
    arch: 'x86_64',
    libPaths: [],
    packages: packages.map((p) => ({ ...p, version: p.ok ? '1.0.0' : null, required: false })),
    missingPackages: [],
    missingSpeciesLibs: [],
    speciesLibs: { human: true, mouse: true },
    fontAvailable: true,
    probedAt: '2026-11-30T00:00:00.000Z',
    warnings: [],
    methods: []
  } as RRuntimeInfo
}

beforeEach(() => {
  // 模块级缓存跨用例共享：不清会串味（上一个用例的 in-flight promise 会一直挂着）
  clearRPackageStatusCache()
  checkPackages.mockReset()
  // @ts-expect-error 只桩用到的这一个通道
  window.deg = { runtime: { checkPackages } }
  useRuntimeStore.setState({ info: null, probing: false, error: null })
})

afterEach(() => {
  cleanup()
  useRuntimeStore.setState({ info: null, probing: false, error: null })
})

describe('useRPackageStatus', () => {
  it('依赖缺失时点名根因（annotate），不说「未安装 AUCell」', async () => {
    useRuntimeStore.setState({ info: runtimeInfo([{ name: 'AUCell', ok: false }]), probing: false })
    checkPackages.mockResolvedValue({
      ok: true,
      data: {
      libPaths: ['D:/R-libs'],
      okAll: false,
      checked: [
        {
          package: 'AUCell',
          ok: false,
          version: null,
          // 症状：GSEABase 装了但坏；根因：annotate 没装
          missingDeps: ['GSEABase', 'annotate'],
          rootMissing: ['annotate'],
          error: "there is no package called 'annotate'"
        }
      ]
      }
    })

    const { result } = renderHook(() => useRPackageStatus(['AUCell', 'GSEABase'], 'AUCell'))
    await waitFor(() => expect(result.current.pending).toBe(false))

    expect(result.current.ready).toBe(false)
    expect(result.current.reason).toContain('annotate')
    expect(result.current.reason).not.toContain('未安装 AUCell')
    expect(result.current.missing).toEqual(['annotate'])
  })

  it('探针没回来时说「正在检测」，不说「未安装」', () => {
    // runtime 为 null（还没探测）+ checkPackages 挂着不返回
    checkPackages.mockReturnValue(new Promise(() => undefined))
    const { result } = renderHook(() => useRPackageStatus(['CytoTRACE'], 'CytoTRACE'))
    expect(result.current.pending).toBe(true)
    expect(result.current.ready).toBe(false)
    expect(result.current.reason).toContain('正在检测')
    expect(result.current.reason).not.toContain('未安装')
  })

  it('包确实没装时，根因就是包自己', async () => {
    useRuntimeStore.setState({ info: runtimeInfo([{ name: 'CytoTRACE', ok: false }]), probing: false })
    checkPackages.mockResolvedValue({
      ok: true,
      data: {
      libPaths: [],
      okAll: false,
      checked: [
        {
          package: 'CytoTRACE',
          ok: false,
          version: null,
          missingDeps: [],
          rootMissing: [],
          error: "there is no package called 'CytoTRACE'"
        }
      ]
      }
    })
    const { result } = renderHook(() => useRPackageStatus(['CytoTRACE'], 'CytoTRACE'))
    await waitFor(() => expect(result.current.pending).toBe(false))
    expect(result.current.ready).toBe(false)
    expect(result.current.missing).toEqual(['CytoTRACE'])
    // 没装 ≠ 依赖不完整：措辞必须分开，否则用户会去查它依赖什么
    expect(result.current.reason).toContain('未安装 CytoTRACE')
  })

  it('同一份自检结果里别的包失败，不许污染本功能的文案', async () => {
    // 实测踩过：AUCell 缺 annotate，CytoTRACE 卡片跟着报「缺 annotate」
    useRuntimeStore.setState({ info: runtimeInfo([{ name: 'CytoTRACE', ok: false }]), probing: false })
    checkPackages.mockResolvedValue({
      ok: true,
      data: {
        libPaths: [],
        okAll: false,
        checked: [
          { package: 'AUCell', ok: false, version: null, missingDeps: ['annotate'], rootMissing: ['annotate'], error: null },
          { package: 'CytoTRACE', ok: false, version: null, missingDeps: [], rootMissing: [], error: null }
        ]
      }
    })
    const { result } = renderHook(() => useRPackageStatus(['CytoTRACE'], 'CytoTRACE'))
    await waitFor(() => expect(result.current.pending).toBe(false))
    expect(result.current.missing).toEqual(['CytoTRACE'])
    expect(result.current.reason).not.toContain('annotate')
  })

  it('全局自检已说都 ok 时不起 R（快路径）', () => {
    useRuntimeStore.setState({
      info: runtimeInfo([
        { name: 'AUCell', ok: true },
        { name: 'GSEABase', ok: true }
      ]),
      probing: false
    })
    const { result } = renderHook(() => useRPackageStatus(['AUCell', 'GSEABase'], 'AUCell'))
    expect(result.current.ready).toBe(true)
    expect(result.current.reason).toBe('')
    expect(checkPackages).not.toHaveBeenCalled()
  })
})
