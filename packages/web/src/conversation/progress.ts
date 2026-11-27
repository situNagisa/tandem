// 每个会话视图的当前轮与轮次大纲抽屉：按视图的键分开，分屏时各窗格互不串台。
import { create } from 'zustand'

export interface TurnProgress {
  /** 当前轮（这一轮开头消息的 id）。 */
  currentId: string | null
  /** 当前轮在它所在线上的序号，从 1 起。 */
  currentNo: number
  /** 这条线的轮数。 */
  total: number
  /** 刚跳转完：当前轮是跳转目标，直到用户自己滚动。 */
  sticky: boolean
}

interface TurnNavState {
  progress: Record<string, TurnProgress>
  sheetOpen: boolean
  setProgress: (key: string, next: TurnProgress) => void
  markUserScroll: (key: string) => void
  clear: (key: string) => void
  setSheetOpen: (open: boolean) => void
}

export const useTurnNav = create<TurnNavState>((set) => ({
  progress: {},
  sheetOpen: false,
  setProgress: (key, next) =>
    set((state) => {
      const prev = state.progress[key]
      if (
        prev &&
        prev.currentId === next.currentId &&
        prev.currentNo === next.currentNo &&
        prev.total === next.total &&
        prev.sticky === next.sticky
      ) {
        return state
      }
      return { progress: { ...state.progress, [key]: next } }
    }),
  markUserScroll: (key) =>
    set((state) => {
      const prev = state.progress[key]
      if (!prev?.sticky) return state
      return { progress: { ...state.progress, [key]: { ...prev, sticky: false } } }
    }),
  clear: (key) =>
    set((state) => {
      if (!state.progress[key]) return state
      const progress = { ...state.progress }
      delete progress[key]
      return { progress }
    }),
  setSheetOpen: (sheetOpen) => set({ sheetOpen }),
}))
