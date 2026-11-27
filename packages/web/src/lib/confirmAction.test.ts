import { describe, expect, it, vi } from 'vitest'
import { runConfirmAction } from './confirmAction'

function deps(overrides: Partial<Parameters<typeof runConfirmAction>[0]> = {}) {
  const toast = vi.fn()
  const onSuccess = vi.fn()
  return {
    toast,
    onSuccess,
    value: { run: () => {}, toast, onSuccess, ...overrides },
  }
}

describe('runConfirmAction', () => {
  it('动作失败（抛错）：显示服务端返回的错误，不显示成功文案，不关闭确认框', async () => {
    const { toast, onSuccess, value } = deps({
      run: async () => {
        throw new Error('原文已不可用（只保留最近一次压缩的原文）')
      },
      successText: '已恢复压缩前的上下文',
    })
    const ok = await runConfirmAction(value)
    expect(ok).toBe(false)
    expect(onSuccess).not.toHaveBeenCalled()
    expect(toast).toHaveBeenCalledTimes(1)
    expect(toast).toHaveBeenCalledWith('原文已不可用（只保留最近一次压缩的原文）', 'error')
  })

  it('动作返回 false：不显示成功文案，也不误报成功', async () => {
    const { toast, onSuccess, value } = deps({
      run: async () => false,
      successText: '已恢复压缩前的上下文',
    })
    const ok = await runConfirmAction(value)
    expect(ok).toBe(false)
    expect(onSuccess).not.toHaveBeenCalled()
    expect(toast).not.toHaveBeenCalled()
  })

  it('动作成功：关闭确认框并显示成功文案', async () => {
    const { toast, onSuccess, value } = deps({
      run: async () => true,
      successText: '已恢复压缩前的上下文',
    })
    const ok = await runConfirmAction(value)
    expect(ok).toBe(true)
    expect(onSuccess).toHaveBeenCalledTimes(1)
    expect(toast).toHaveBeenCalledWith('已恢复压缩前的上下文', 'success', {})
  })

  it('带撤销的动作成功：成功提示里保留撤销操作', async () => {
    const onUndo = vi.fn()
    const { toast, value } = deps({
      run: () => {},
      undo: { label: '撤销', seconds: 8, onUndo },
    })
    const ok = await runConfirmAction(value)
    expect(ok).toBe(true)
    const [text, kind, options] = toast.mock.calls[0]!
    expect(text).toBe('已完成')
    expect(kind).toBe('success')
    expect(options.actionLabel).toBe('撤销')
    expect(options.durationMs).toBe(8000)
    options.onClick()
    expect(onUndo).toHaveBeenCalledTimes(1)
  })
})
