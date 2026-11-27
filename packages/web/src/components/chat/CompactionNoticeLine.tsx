import { useState } from 'react'
import { ChevronRight, RotateCcw } from 'lucide-react'
import type { CompactionNotice } from '@tandem/protocol'
import { cn } from '../../lib/cn'
import { useAppStore } from '../../store/useAppStore'
import type { UiMessage } from '../../lib/types'
import { formatTokens } from '../../lib/format'
import { openViewedLine, sessionKeyOf } from '../../conversation'
import { Button } from '../ui/Button'
import { ConfirmAction } from '../ui/ConfirmAction'

/** 摘要行的标题：压缩方式与节省的估算 token。 */
function titleOf(notice: CompactionNotice): string {
  const saved = `节省 ${formatTokens(notice.savedTokens)} tokens`
  return `已压缩上下文 · ${saved}`
}

/**
 * 压缩摘要行：摘要消息在线上的一行，默认显示前两行，可展开摘要全文；
 * 是最近一次压缩的摘要时带「撤销压缩」，失败时显示服务端的错误。
 */
export function CompactionNoticeLine({
  message,
  hostId,
  sessionId,
  animate,
  canUndo,
  lineId,
}: {
  message: UiMessage
  hostId: string | null
  sessionId: string | null
  animate: boolean
  canUndo: boolean
  /** 这条摘要对应的原线还在线的登记里时，可以看这条线的原貌。 */
  lineId?: string
}) {
  const notice = message.compaction
  const undoCompaction = useAppStore((s) => s.undoCompaction)
  const [expanded, setExpanded] = useState(false)
  const [confirmUndo, setConfirmUndo] = useState(false)

  if (!notice) return null

  const preview = notice.summary
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 2)
    .join('\n')

  return (
    <div
      className={cn('msg-row px-1 text-[12px] leading-4 text-muted', animate && 'chat-msg-enter')}
      data-message-id={message.id}
      data-compaction-notice="true"
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <button data-raw-button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
          className="flex min-w-0 items-center gap-1 rounded px-0.5 text-left text-muted transition-colors hover:bg-[var(--t-bg-hover)] hover:text-text"
        >
          <ChevronRight
            size={12}
            className={cn('shrink-0 transition-transform', expanded && 'rotate-90')}
          />
          <span>{titleOf(notice)}</span>
        </button>
        <span className="flex items-center gap-1">
          <Button size="inline" variant="ghost" onClick={() => setExpanded((value) => !value)}>
            {expanded ? '收起摘要' : '展开摘要'}
          </Button>
          {lineId && hostId && sessionId ? (
            <Button
              size="inline"
              variant="ghost"
              onClick={() => openViewedLine(sessionKeyOf(hostId, sessionId), lineId)}
            >
              查看原线
            </Button>
          ) : null}
          {canUndo ? (
            <Button
              size="inline"
              variant="ghost"
              onClick={() => setConfirmUndo(true)}
              data-testid="compaction-undo"
            >
              <RotateCcw size={11} />
              撤销压缩
            </Button>
          ) : null}
        </span>
      </div>
      {!expanded ? (
        <pre className="mt-1 max-h-12 overflow-hidden whitespace-pre-wrap rounded-md border border-border bg-surface-2/40 px-2 py-1 text-[12px] leading-4 text-text-soft">
          {preview}
        </pre>
      ) : (
        <pre className="mt-1 max-h-64 overflow-auto whitespace-pre-wrap rounded-md border border-border bg-surface-2/50 p-2 text-[12px] leading-4 text-text-soft">
          {notice.summary}
        </pre>
      )}

      <ConfirmAction
        open={confirmUndo}
        title="撤销压缩"
        description="恢复压缩前的上下文，摘要行会消失；如果之后再需要压缩，需要重新执行。"
        confirmLabel="撤销压缩"
        successText="已恢复压缩前的上下文"
        onConfirm={async () => {
          if (!hostId || !sessionId) return false
          await undoCompaction(message.id, { hostId, sessionId })
          return true
        }}
        onClose={() => setConfirmUndo(false)}
        testId="compaction-undo-confirm"
      />
    </div>
  )
}
