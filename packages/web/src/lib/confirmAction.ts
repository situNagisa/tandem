import type { Toast } from './types'

export interface ConfirmToastOptions {
  onClick?: () => void
  actionLabel?: string
  durationMs?: number
}

export type ConfirmToast = (
  text: string,
  kind?: Toast['kind'],
  options?: ConfirmToastOptions,
) => void

export interface ConfirmActionRun {
  /** 确认动作：返回 false 表示没有做成；抛错时把错误信息原样显示给用户。 */
  run: () => void | boolean | Promise<void | boolean>
  toast: ConfirmToast
  successText?: string
  undo?: { label?: string; seconds?: number; onUndo: () => void | Promise<void> }
  /** 动作成功后执行（关闭确认框）。 */
  onSuccess: () => void
}

/**
 * 执行确认动作：只有动作成功才关闭确认框并显示成功文案。
 * 动作抛错时显示错误信息、动作返回 false 时不显示任何提示，两种情况都保持确认框打开。
 */
export async function runConfirmAction(deps: ConfirmActionRun): Promise<boolean> {
  let result: void | boolean
  try {
    result = await deps.run()
  } catch (err) {
    deps.toast(err instanceof Error ? err.message : String(err), 'error')
    return false
  }
  if (result === false) return false
  deps.onSuccess()
  const undo = deps.undo
  const text = deps.successText ?? (undo ? '已完成' : undefined)
  if (text) {
    deps.toast(text, 'success', {
      ...(undo
        ? {
            actionLabel: undo.label ?? '撤销',
            durationMs: Math.max(4, undo.seconds ?? 8) * 1000,
            onClick: () => void undo.onUndo(),
          }
        : {}),
    })
  }
  return true
}
