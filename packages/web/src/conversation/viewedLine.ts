// 正在看哪条线：会话视图默认看当前线；看原线时记下所属会话与线，切换会话或回到当前线时清除。
// 消息列表、轮次图、顶栏与会话图都只读这里。
import { create } from 'zustand'

export interface ViewedLine {
  /** 所属会话视图的键（与 useConversation 的 key 相同，`hostId:sessionId`）。 */
  key: string
  lineId: string
}

interface ViewedLineState {
  viewed: ViewedLine | null
  open: (key: string, lineId: string) => void
  leave: () => void
  /** 这个会话视图不是正在看的那条线的所属会话时清除（切换会话回到当前线）。 */
  clearUnless: (key: string) => void
}

const useViewedLineStore = create<ViewedLineState>((set) => ({
  viewed: null,
  open: (key, lineId) => set({ viewed: { key, lineId } }),
  leave: () => set((state) => (state.viewed ? { viewed: null } : state)),
  clearUnless: (key) =>
    set((state) => (state.viewed && state.viewed.key !== key ? { viewed: null } : state)),
}))

/** 会话视图的键（与 useConversation 的 key 相同）。 */
export function sessionKeyOf(hostId: string, sessionId: string): string {
  return `${hostId}:${sessionId}`
}

/** 看一条原线时这个视图的键：每条原线各有自己的当前轮与滚动位置。 */
export function lineConversationKey(sessionKey: string, lineId: string): string {
  return `line:${sessionKey}:${lineId}`
}

/** 正在看的原线；不属于这个会话视图时为 null（= 看当前线）。 */
export function useViewedLine(sessionKey: string | null): ViewedLine | null {
  return useViewedLineStore((state) =>
    state.viewed && sessionKey !== null && state.viewed.key === sessionKey ? state.viewed : null,
  )
}

export function viewedLineOf(sessionKey: string): ViewedLine | null {
  const { viewed } = useViewedLineStore.getState()
  return viewed && viewed.key === sessionKey ? viewed : null
}

/** 看这条会话的原线。 */
export function openViewedLine(sessionKey: string, lineId: string): void {
  useViewedLineStore.getState().open(sessionKey, lineId)
}

/** 回到当前线。 */
export function leaveViewedLine(): void {
  useViewedLineStore.getState().leave()
}

export function clearViewedLineUnless(sessionKey: string): void {
  useViewedLineStore.getState().clearUnless(sessionKey)
}
