import { useEffect, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from 'react'
import type { ConversationQuote } from '@tandem/protocol'
import type { SessionTarget } from '../../lib/types'
import { usePreviewStore } from '../../store/usePreviewStore'
import { loadDraft, loadReplyDraft, saveDraft, saveReplyDraft } from '../../lib/storage'
import { isTargetFocused } from '../session/SessionScope'
import type { Completion } from './completion'
import type { Attachment, PastedText } from './composerTypes'
import type { ComposerEditorHandle } from './ComposerEditor'

interface Options {
  draftKey: string
  text: string
  setText: Dispatch<SetStateAction<string>>
  textRef: MutableRefObject<string>
  editorRef: MutableRefObject<ComposerEditorHandle | null>
  prevSessionRef: MutableRefObject<string | null>
  setPasted: Dispatch<SetStateAction<PastedText[]>>
  setAttachments: Dispatch<SetStateAction<Attachment[]>>
  replies: ConversationQuote[]
  setReplies: Dispatch<SetStateAction<ConversationQuote[]>>
  setCompletion: Dispatch<SetStateAction<Completion | null>>
  sessionId: string | null
  composerResetNonce: number
  seed: {
    text: string
    images?: Array<{ mediaType: string; dataBase64: string }>
    quotes?: ConversationQuote[]
  } | null
  clearPromptSeed: () => void
  scopeTarget: SessionTarget | undefined
  disabled: boolean
  autoFocus: boolean
  isMobile: boolean
  sessionless: boolean
}

export function useComposerDraft({
  draftKey,
  text,
  setText,
  textRef,
  editorRef,
  prevSessionRef,
  setPasted,
  setAttachments,
  replies,
  setReplies,
  setCompletion,
  sessionId,
  composerResetNonce,
  seed,
  clearPromptSeed,
  scopeTarget,
  disabled,
  autoFocus,
  isMobile,
  sessionless,
}: Options) {
  const repliesRef = useRef(replies)
  repliesRef.current = replies

  // 切换会话时保存上一条草稿，并恢复目标会话的草稿
  useEffect(() => {
    if (prevSessionRef.current === draftKey) return
    if (prevSessionRef.current) {
      saveDraft(prevSessionRef.current, textRef.current)
      saveReplyDraft(prevSessionRef.current, repliesRef.current)
    }
    prevSessionRef.current = draftKey
    setText(loadDraft(draftKey))
    setReplies(loadReplyDraft(draftKey))
    setPasted([])
    setAttachments([])
    setCompletion(null)
  }, [draftKey])

  // 输入过程中防抖保存草稿
  useEffect(() => {
    const timer = window.setTimeout(() => saveDraft(draftKey, text), 180)
    return () => window.clearTimeout(timer)
  }, [draftKey, text])

  // 引用条目同样按会话保存（删除到空时清掉草稿）。
  useEffect(() => {
    const timer = window.setTimeout(() => saveReplyDraft(draftKey, replies), 180)
    return () => window.clearTimeout(timer)
  }, [draftKey, replies])

  useEffect(
    () => () => {
      saveDraft(prevSessionRef.current ?? '', textRef.current)
      saveReplyDraft(prevSessionRef.current ?? '', repliesRef.current)
    },
    [],
  )

  useEffect(() => {
    if (disabled) return
    // 会话模式沿用自动聚焦；无会话页只在 autoFocus 时聚焦。
    if (!autoFocus && (isMobile || sessionless)) return
    const t = window.setTimeout(() => editorRef.current?.focus(), 60)
    return () => window.clearTimeout(t)
  }, [sessionId, isMobile, autoFocus, sessionless, disabled])

  useEffect(() => {
    if (!seed || !isTargetFocused(scopeTarget ?? null)) return
    // 取消并编辑 / 编辑取回内容：不覆盖已有草稿，现有草稿在前、取回的内容在后。
    setText((prev) => (prev.trim() ? `${prev.trimEnd()}\n\n${seed.text}` : seed.text))
    setPasted([])
    if (seed.images?.length) {
      setAttachments((prev) => [
        ...prev,
        ...seed.images!.map((image, i) => ({
          id: `seed-${Date.now()}-${i}`,
          mediaType: image.mediaType,
          dataBase64: image.dataBase64,
          name: `图片 ${prev.length + i + 1}`,
        })),
      ])
    }
    if (seed.quotes?.length) setReplies((prev) => [...prev, ...seed.quotes!])
    clearPromptSeed()
    window.requestAnimationFrame(() => {
      const editor = editorRef.current
      if (!editor) return
      editor.focus()
      editor.setSelection(seed.text.length)
    })
  }, [seed, clearPromptSeed, scopeTarget])

  useEffect(() => {
    if (!composerResetNonce) return
    setText('')
    setPasted([])
    setAttachments([])
    setReplies([])
    setCompletion(null)
    if (sessionId) usePreviewStore.getState().clearSelections(sessionId)
    saveDraft(draftKey, '')
    saveReplyDraft(draftKey, [])
    window.requestAnimationFrame(() => {
      const editor = editorRef.current
      if (!editor) return
      editor.setSelection(0)
      editor.focus()
    })
    // 只响应“新会话”按钮的显式重置，不随草稿 key 变化重跑。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [composerResetNonce])
}
