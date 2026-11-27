import { describe, expect, test, vi } from 'vitest'
import type { StoreApi } from 'zustand'
import type { AppState } from './types'
import { freshRuntime } from './helpers'
import { createSessionCore } from './sessionCore'
import { createServerMessageHandler } from './serverMessages'

vi.hoisted(() => {
  ;(globalThis as { __TANDEM_DEBUG__?: boolean }).__TANDEM_DEBUG__ = false
})

describe('服务端消息：账号数据变化', () => {
  test('收到 profiles_changed 后重新取这条连接所属主机的账号数据', () => {
    const refreshProfiles = vi.fn(async () => {})
    const state = {
      hosts: [],
      runtimes: { h1: freshRuntime() },
      refreshProfiles,
    } as unknown as AppState
    const set = (() => {}) as StoreApi<AppState>['setState']
    const get = (() => state) as StoreApi<AppState>['getState']
    const handle = createServerMessageHandler(set, get, createSessionCore(set, get, () => {}))

    handle('h1', { type: 'profiles_changed' })

    expect(refreshProfiles).toHaveBeenCalledTimes(1)
    expect(refreshProfiles).toHaveBeenCalledWith('h1')
  })
})
