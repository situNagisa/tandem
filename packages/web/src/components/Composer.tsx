import { flushSync } from 'react-dom'
import { useEffect, useMemo, useRef, useState } from 'react'
import type {
  ContentBlock,
  ConversationQuote,
  DelegationStrategy,
  PendingSend,
  PermissionMode,
  Profile,
  ReasoningEffort,
  SlashCommand,
} from '@tandem/protocol'
import { useAppStore } from '../store/useAppStore'
import { useUiStore } from '../store/useUiStore'
import { usePreviewStore } from '../store/usePreviewStore'
import { useDemoStore } from '../store/useDemoStore'
import { selectionContextText, selectionLabel, selectionSource } from '../lib/previewElement'
import { useSessionTarget, useSessionView } from './session/SessionScope'
import { useIsMobile } from '../lib/hooks'
import { cn } from '../lib/cn'
import { loadDraft, loadReplyDraft } from '../lib/storage'
import { Button, IconButton } from './ui/Button'
import { VoiceButton, type VoiceButtonHandle } from './voice/VoiceButton'
import { ConfirmAction } from './ui/ConfirmAction'
import { CompletionMenu } from './composer/CompletionMenu'
import { estimateInputTokens } from '../lib/tokens'
import { formatTokens } from '../lib/format'
import { ComposerCard } from './composer/ComposerCard'
import { useComposerStore } from './composer/useComposerStore'
import type { ComposerProps } from './composer/ComposerProps'
import { ComposerInputArea } from './composer/ComposerInputArea'
import { QueueBar } from './composer/QueueBar'
import type { ComposerEditorHandle } from './composer/ComposerEditor'
import { ComposerFooter } from './composer/ComposerFooter'
import { ModelSwitchConfirm } from './composer/ModelSwitchConfirm'
import { useComposerAttachments } from './composer/useComposerAttachments'
import { useComposerCompletion } from './composer/useComposerCompletion'
import { useComposerDraft } from './composer/useComposerDraft'
import { useComposerVoiceShortcut } from './composer/useComposerVoiceShortcut'
import { useComposerModelControls } from './composer/useComposerModelControls'
import { useComposerSend } from './composer/useComposerSend'
import {
  EMPTY_COMMANDS,
  EMPTY_PENDING,
  EMPTY_PROFILES,
  EMPTY_SELECTIONS,
  MAX_ATTACHMENTS,
  SOURCE_LABEL,
  type Attachment,
  type PastedText,
} from './composer/composerTypes'
import '../styles/chat.css'



export function Composer({
  onSubmit,
  sessionless = false,
  model: modelProp,
  profileId: profileIdProp,
  groupId: groupIdProp,
  permissionMode: permissionModeProp,
  onModelChange,
  routeBias: routeBiasProp,
  onRouteBiasChange,
  delegation: delegationProp,
  onDelegationChange,
  onRouteNativeChange,
  onPermissionModeChange,
  effort: effortProp,
  onEffortChange,
  longContext: longContextProp,
  onLongContextChange,
  longContextDefault,
  hostId: hostIdProp,
  cwd: cwdProp,
  placeholder,
  autoFocus = false,
  disabled = false,
  className,
  running: runningProp,
  onStop,
  compact = false,
}: ComposerProps) {
  const {
    isMobile,
    scopeTarget,
    sessionId,
    previewSelections,
    removePreviewSelection,
    summary,
    pendingRequests,
    activeHostId,
    hostStatus,
    commands,
    commandsLoaded,
    profiles,
    profilesLoading,
    uiProfiles,
    send,
    ensureWorktree,
    interrupt,
    setPermissionMode,
    setModel,
    updateSession,
    refreshProfiles,
    refreshCommands,
    seed,
    clearPromptSeed,
    composerResetNonce,
    toast,
    openSettings,
    focusSetting,
    openScheduleComposer,
    openMemoryEditor,
    effectiveHostId,
    effectiveHost,
    cwd,
    running,
    stopping,
    mode,
    currentModel,
    autoRoute,
    routedModel,
    effectiveDelegation,
    effectiveRouteBias,
    currentProfileId,
    currentGroupId,
    contextUsed,
    contextWindow,
    localEffort,
    setLocalEffort,
    currentKind,
    effort,
    longContext,
    draftKey,
  } = useComposerStore({
    sessionless,
    modelProp,
    profileIdProp,
    groupIdProp,
    permissionModeProp,
    routeBiasProp,
    delegationProp,
    effortProp,
    longContextProp,
    hostIdProp,
    cwdProp,
    runningProp,
  })


  const [text, setText] = useState(() => loadDraft(draftKey))
  const [pasted, setPasted] = useState<PastedText[]>([])
  // 引用回复条目与正文一样属于输入框草稿（切会话、刷新后恢复，发送后清空）。
  const [replies, setReplies] = useState<ConversationQuote[]>(() => loadReplyDraft(draftKey))
  const [attachments, setAttachments] = useState<Attachment[]>([])
  const [dragging, setDragging] = useState(false)
  const [modelMenuOpen, setModelMenuOpen] = useState(false)
  const [composing, setComposing] = useState(false)
  /** 切换模型/账号/分组会换掉缓存前缀：选中后先确认（反馈10#02）。 */
  const [pendingSwitch, setPendingSwitch] = useState<{
    profileId: string
    groupId?: string
    model: string
    tokens: number
  } | null>(null)

  const editorRef = useRef<ComposerEditorHandle | null>(null)
  const editorElementRef = useRef<HTMLElement>(null)
  const voiceRef = useRef<VoiceButtonHandle>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const composingRef = useRef(false)
  const worktreeBusyRef = useRef(false)
  const fileSeq = useRef(0)
  const prevSessionRef = useRef<string | null>(draftKey)
  const textRef = useRef(text)
  textRef.current = text



  const {
    completion,
    setCompletion,
    index,
    setIndex,
    fileItems,
    fileLoading,
    items,
    selectItem,
  } = useComposerCompletion({
    effectiveHostId,
    cwd,
    commands,
    commandsLoaded,
    refreshCommands,
    refreshProfiles,
    profiles,
    profilesLoading,
    text,
    setText,
    setModelMenuOpen,
    menuRef,
    editorRef,
    elementRef: editorElementRef,
  })

  useComposerDraft({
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
  })

  const {
    modelEfforts,
    modelEffortLabels,
    modelContextWindow,
    modelContextWindowSource,
    modelDefaultEffort,
    modelEffortNote,
    modelLongContext,
    modelOutputLimit,
    supportedEfforts,
    modelPrices,
    cachedPrices,
    loadModelPrices,
    changeMode,
    cycleMode,
    applyModelChange,
    changeModel,
    applyAutoRoute,
    changeAutoRoute,
    applyDelegation,
    applyRouteBias,
    changeEffort,
    switchLabel,
    switchCost,
    switchCostText,
  } = useComposerModelControls({
    sessionless,
    onPermissionModeChange,
    onModelChange,
    onRouteBiasChange,
    onDelegationChange,
    onEffortChange,
    summary,
    activeHostId,
    scopeTarget,
    effectiveHostId,
    effectiveHost: effectiveHost ?? undefined,
    profiles,
    uiProfiles,
    currentProfileId,
    currentGroupId,
    currentModel,
    currentKind,
    mode,
    contextUsed,
    autoRoute,
    localEffort,
    setLocalEffort,
    effort,
    setModelMenuOpen,
    setPendingSwitch,
    setPermissionMode,
    setModel,
    updateSession,
  })

  const { addImages, onPaste, onDrop } = useComposerAttachments({
    attachments,
    setAttachments,
    setPasted,
    setDragging,
    toast,
  })

  const pastedText = pasted.map((p) => p.text).join('\n\n')
  const selectionContext = useMemo(
    () => (previewSelections.length ? selectionContextText(previewSelections) : ''),
    [previewSelections],
  )
  const outgoingText = [text.trim(), pastedText].filter(Boolean).join('\n\n')
  const quotedText = replies
    .map((quote) => [quote.text, quote.reply ?? ''].filter(Boolean).join('\n'))
    .join('\n\n')
  const estimatedText = [outgoingText, quotedText, selectionContext].filter(Boolean).join('\n\n')
  const inputTokens = estimateInputTokens({ text: estimatedText, attachments: attachments.length })
  const contextLimit = contextWindow ?? modelContextWindow
  const expectedContext = contextUsed + inputTokens
  const expectedPct = contextLimit
    ? Math.min(100, (expectedContext / contextLimit) * 100)
    : undefined
  const hasContent =
    outgoingText.length > 0 ||
    replies.length > 0 ||
    attachments.length > 0 ||
    previewSelections.length > 0
  const canSend = hasContent && !disabled && (onSubmit ? true : !!summary)

  const {
    resetInput,
    handleSend,
    stop,
    applyTextEdit,
    onKeyDown,
    onChange,
    insertVoiceText,
  } = useComposerSend({
    text,
    setText,
    textRef,
    composingRef,
    editorRef,
    draftKey,
    sessionId,
    isMobile,
    canSend,
    outgoingText,
    selectionContext,
    attachments,
    replies,
    setPasted,
    setAttachments,
    setReplies,
    setCompletion,
    setIndex,
    completion,
    items,
    index,
    selectItem,
    cycleMode,
    running,
    stopping,
    autoRoute,
    currentProfileId,
    currentGroupId,
    currentModel,
    summary,
    activeHostId,
    scopeTarget,
    hostStatus,
    pendingRequests,
    onSubmit,
    onStop,
    interrupt,
    ensureWorktree,
    send,
    worktreeBusyRef,
    openScheduleComposer,
    openMemoryEditor,
    toast,
    clearSelections: (id) => usePreviewStore.getState().clearSelections(id),
  })

  // 排队消息（输入框上方的队列条）：服务端权威状态，随 session.pending / pending 事件同步。
  const queuedSends = useSessionView((s) => s?.pendingSends?.queued)

  // 把一条待送达消息取回输入框（编辑）：文字追加到草稿后，图片与引用条目一并带回。
  const refillFromPending = (entry: PendingSend) => {
    const text = entry.content
      .filter((block): block is Extract<ContentBlock, { type: 'text' }> => block.type === 'text')
      .map((block) => block.text)
      .join('\n\n')
    setText((prev) => (prev.trim() ? `${prev}\n\n${text}` : text))
    setPasted([])
    const images = entry.content.filter(
      (block): block is Extract<ContentBlock, { type: 'image' }> => block.type === 'image',
    )
    if (images.length) {
      setAttachments((prev) => [
        ...prev,
        ...images.map((block, i) => ({
          id: `refill-${Date.now()}-${i}`,
          mediaType: block.mediaType,
          dataBase64: block.dataBase64,
          name: `图片 ${prev.length + i + 1}`,
        })),
      ])
    }
    if (entry.quotes?.length) setReplies((prev) => [...prev, ...entry.quotes!])
    setCompletion(null)
    window.requestAnimationFrame(() => {
      const editor = editorRef.current
      if (!editor) return
      editor.focus()
      const end = textRef.current.length
      editor.setSelection(end)
    })
  }

  const editQueued = (entry: PendingSend) => {
    void useAppStore
      .getState()
      .cancelPending(scopeTarget, entry.id)
      .then((removed) => {
        if (removed) refillFromPending(removed)
      })
  }

  const sendState = running ? 'running' : canSend ? 'ready' : 'idle'

  // 会话正文划词「回复」（CONV-1…7）：只处理发给本窗格的请求。
  const convReply = useUiStore((s) => s.convReply)
  useEffect(() => {
    if (!convReply) return
    // 单窗格与分屏统一按真实会话 key 路由；新会话页没有引用入口。
    const ownKey =
      scopeTarget
        ? `${scopeTarget.hostId}:${scopeTarget.sessionId}`
        : activeHostId && sessionId
          ? `${activeHostId}:${sessionId}`
          : null
    if (convReply.key !== ownKey) return
    useUiStore.getState().consumeConvReply()
    if (disabled) return
    setReplies((prev) => [
      ...prev,
      { text: convReply.text, ...(convReply.reply ? { reply: convReply.reply } : {}) },
    ])
  }, [convReply, disabled, scopeTarget, activeHostId, sessionId])

  // 选择即写入会话；新会话页由外部记住并随创建请求写入。
  const changeLongContext = (next: boolean) => {
    if (sessionless) {
      onLongContextChange?.(next)
      return
    }
    if (activeHostId && summary) {
      void updateSession(activeHostId, summary.id, { longContext: next })
    }
  }
  // 分组只设置新会话的默认选择；会话里没选过时按分组默认（MODEL-26）。
  const effectiveLongContext = longContext ?? longContextDefault

  useComposerVoiceShortcut({ disabled, scopeTarget, editorRef, voiceRef })

  return (
    <div className={cn('relative', className)}>
      <ModelSwitchConfirm
        pendingSwitch={pendingSwitch}
        switchLabel={switchLabel}
        switchCost={switchCost}
        switchCostText={switchCostText}
        onConfirm={() => {
          const pick = pendingSwitch
          if (!pick) return
          setPendingSwitch(null)
          if (pick.model === 'auto') applyAutoRoute()
          else applyModelChange(pick.profileId, pick.groupId, pick.model)
        }}
        onClose={() => setPendingSwitch(null)}
      />
      {completion && (
        <div ref={menuRef}>
          <CompletionMenu
            completion={completion}
            items={items}
            index={index}
            loading={completion.kind === 'file' ? fileLoading : !commandsLoaded}
            onIndex={setIndex}
            onSelect={selectItem}
          />
        </div>
      )}

      <ComposerCard
        dragging={dragging}
        setDragging={setDragging}
        disabled={disabled}
        onDrop={onDrop}
      >
        {!sessionless && queuedSends && queuedSends.length > 0 && (
          <div className="px-3.5 pt-3">
            <QueueBar
              items={queuedSends}
              onSendNow={(id) => useAppStore.getState().sendPendingNow(scopeTarget, id)}
              onEdit={editQueued}
              onRemove={(id) => void useAppStore.getState().cancelPending(scopeTarget, id)}
            />
          </div>
        )}
        <ComposerInputArea
          previewSelections={previewSelections}
          onRemoveSelection={(selection) => {
            if (sessionId) removePreviewSelection(sessionId, selection.id)
          }}
          attachments={attachments}
          onRemoveAttachment={(id) =>
            setAttachments((prev) => prev.filter((x) => x.id !== id))
          }
          replies={replies}
          onRemoveReply={(index) => setReplies((prev) => prev.filter((_, i) => i !== index))}
          pasted={pasted}
          onRemovePasted={(id) => setPasted((prev) => prev.filter((x) => x.id !== id))}
          text={text}
          composing={composing}
          disabled={disabled}
          placeholder={placeholder}
          running={running}
          editorRef={editorRef}
          elementRef={editorElementRef}
          composingRef={composingRef}
          setComposing={setComposing}
          setCompletion={setCompletion}
          onChange={onChange}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
        />

        <ComposerFooter
          disabled={disabled}
          running={running}
          stopping={stopping}
          canSend={canSend}
          sendState={sendState}
          onSend={() => void handleSend(running ? 'steer' : undefined)}
          onStop={stop}
          compact={compact}
          isMobile={isMobile}
          showSummary={!sessionless && !!summary && !compact}
          sessionless={sessionless}
          attachDisabled={disabled || attachments.length >= MAX_ATTACHMENTS}
          onAddImage={() => fileInputRef.current?.click()}
          voiceRef={voiceRef}
          onVoiceText={insertVoiceText}
          mode={mode}
          onChangeMode={changeMode}
          inputTokens={inputTokens}
          contextLimit={contextLimit}
          expectedContext={expectedContext}
          expectedPct={expectedPct}
          effectiveDelegation={effectiveDelegation}
          effectiveRouteBias={effectiveRouteBias}
          onChangeDelegation={applyDelegation}
          onChangeRouteBias={applyRouteBias}
          uiProfiles={uiProfiles}
          currentProfileId={currentProfileId}
          currentGroupId={currentGroupId}
          currentModel={currentModel}
          autoRoute={autoRoute}
          routedModel={routedModel}
          modelPrices={modelPrices}
          pricesLoading={cachedPrices === 'loading'}
          effort={effort}
          supportedEfforts={supportedEfforts}
          effortLabels={modelEffortLabels}
          defaultEffort={modelDefaultEffort}
          effortNote={modelEffortNote}
          longContext={effectiveLongContext}
          contextWindow={modelContextWindow}
          contextWindowSource={modelContextWindowSource}
          longContextInfo={modelLongContext}
          outputLimit={modelOutputLimit}
          profilesLoading={profilesLoading}
          modelDisabled={disabled || (!sessionless && !summary)}
          modelMenuOpen={modelMenuOpen}
          onModelMenuOpenChange={setModelMenuOpen}
          onChangeModel={changeModel}
          onChangeAutoRoute={changeAutoRoute}
          onLoadPrices={loadModelPrices}
          onChangeEffort={changeEffort}
          onChangeLongContext={changeLongContext}
          onManageModels={() => openSettings('profiles')}
          onSetupPrice={(model, groupId) => {
            setModelMenuOpen(false)
            const targetGroup = groupId ?? currentGroupId
            if (currentProfileId) {
              focusSetting(
                'profiles',
                `profiles.prices:${currentProfileId}${targetGroup ? `:${targetGroup}` : ''}`,
              )
            } else openSettings('profiles')
          }}
          onOpenModelMenu={() => {
            if (effectiveHostId && uiProfiles.length === 0 && !profilesLoading) {
              void refreshProfiles(effectiveHostId)
            }
          }}
        />
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          multiple
          hidden
          onChange={(e) => {
            const files = Array.from(e.target.files ?? [])
            e.target.value = ''
            if (files.length) void addImages(files)
          }}
        />
      </ComposerCard>
    </div>
  )
}

