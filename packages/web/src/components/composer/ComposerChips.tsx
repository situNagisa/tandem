import { useEffect, useRef } from 'react'
import { CornerUpLeft, FileText, MousePointerClick, X } from 'lucide-react'
import { IconButton } from '../ui/Button'
import type { ConversationQuote, PreviewSelection } from '@tandem/protocol'
import { selectionContextText, selectionLabel, selectionSource } from '../../lib/previewElement'
import type { Attachment, PastedText } from './composerTypes'

interface ComposerChipsProps {
  previewSelections: PreviewSelection[]
  onRemoveSelection: (selection: PreviewSelection) => void
  attachments: Attachment[]
  onRemoveAttachment: (id: string) => void
  replies: ConversationQuote[]
  onRemoveReply: (index: number) => void
  pasted: PastedText[]
  onRemovePasted: (id: string) => void
}

export function ComposerChips({
  previewSelections,
  onRemoveSelection,
  attachments,
  onRemoveAttachment,
  replies,
  onRemoveReply,
  pasted,
  onRemovePasted,
}: ComposerChipsProps) {
  const repliesRef = useRef<HTMLDivElement>(null)

  // 新条目加在末尾：条目区限高后自动滚到最底，让用户看到刚加的一条。
  useEffect(() => {
    const el = repliesRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [replies.length])

  return (
    <>
          {replies.length > 0 && (
            <div
              ref={repliesRef}
              data-conv-reply-entries=""
              className="mb-2 flex max-h-[11.5rem] flex-col gap-1 overflow-y-auto"
            >
              {replies.map((quote, index) => (
                <div
                  key={index}
                  data-conv-reply-entry=""
                  data-tip={quote.reply ? `${quote.text}\n\n${quote.reply}` : quote.text}
                  className="flex w-full items-center gap-1.5 rounded-lg border border-border bg-surface-2 py-1.5 pl-2 pr-1 text-[12px] text-text-soft"
                >
                  <CornerUpLeft size={13} aria-hidden className="shrink-0 text-muted" />
                  <span data-conv-reply-entry-text="" className="min-w-0 flex-1 truncate">
                    {`“${quote.text}”`}
                  </span>
                  {quote.reply ? (
                    <>
                      <span
                        data-conv-reply-entry-tag=""
                        className="shrink-0 rounded bg-[var(--t-bg-active)] px-1 text-[11px] leading-4 text-muted"
                      >
                        回复
                      </span>
                      <span className="min-w-0 max-w-[40%] shrink-0 truncate text-muted">
                        {quote.reply}
                      </span>
                    </>
                  ) : null}
                  <IconButton
                    size="sm"
                    data-conv-reply-entry-remove=""
                    onClick={() => onRemoveReply(index)}
                    label="删除引用回复"
                    className="size-6! [&_svg]:size-3"
                  >
                    <X size={12} />
                  </IconButton>
                </div>
              ))}
            </div>
          )}
          {previewSelections.length > 0 && (
            <div className="mb-2 flex max-h-[8.75rem] flex-wrap gap-1.5 overflow-y-auto" data-testid="composer-preview-selections">
              {previewSelections.map((selection) => (
                <div
                  key={selection.id}
                  data-tip={selectionContextText([selection])}
                  className="flex max-w-full items-center gap-1.5 rounded-lg border border-border bg-surface-2 py-1 pl-2 pr-1 text-[12px] text-text-soft"
                >
                  <MousePointerClick size={13} className="shrink-0 text-muted" />
                  <span className="truncate">{selectionLabel(selection)}</span>
                  {selectionSource(selection) ? (
                    <span className="shrink-0 font-mono text-[11px] text-muted">
                      {selectionSource(selection)}
                    </span>
                  ) : null}
                  <IconButton
                    size="sm"
                    onClick={() => onRemoveSelection(selection)}
                    label={`移除已选元素 ${selection.name}`}
                    className="size-6! [&_svg]:size-3"
                  >
                    <X size={12} />
                  </IconButton>
                </div>
              ))}
            </div>
          )}
          {attachments.length > 0 && (
            <div className="mb-2 flex max-h-[8.75rem] flex-wrap gap-2 overflow-y-auto">
              {attachments.map((a) => (
                <div
                  key={a.id}
                  className="group relative size-14 overflow-hidden rounded-lg border border-border bg-surface-2"
                >
                  <img
                    src={`data:${a.mediaType};base64,${a.dataBase64}`}
                    alt={a.name}
                    className="size-full object-contain p-0.5"
                  />
                  <IconButton
                    onClick={() => onRemoveAttachment(a.id)}
                    label="移除图片"
                    className="absolute right-0 top-0 rounded-bl-lg rounded-tr-lg bg-[color-mix(in_srgb,var(--t-text)_62%,transparent)] text-[var(--t-bg)] opacity-80 hover:bg-[color-mix(in_srgb,var(--t-text)_72%,transparent)] hover:text-[var(--t-bg)] hover:opacity-100 md:opacity-0 md:group-hover:opacity-100"
                  >
                    <X size={14} />
                  </IconButton>
                </div>
              ))}
            </div>
          )}
          {pasted.length > 0 && (
            <div className="mb-2 flex max-h-[8.75rem] flex-wrap gap-1.5 overflow-y-auto">
              {pasted.map((p) => (
                <div
                  key={p.id}
                  data-tip={`${p.lines} 行 · ${p.text.length} 字`}
                  className="flex max-w-full items-center gap-1.5 rounded-lg border border-border bg-surface-2 py-1 pl-2 pr-1 text-[12px] text-text-soft"
                >
                  <FileText size={13} className="shrink-0 text-muted" />
                  <span className="truncate">粘贴的文本 · {p.lines} 行</span>
                  <span className="shrink-0 text-[11px] tabular-nums text-muted">
                    {p.text.length > 999 ? `${(p.text.length / 1000).toFixed(1)}k` : p.text.length} 字
                  </span>
                  <IconButton
                    size="sm"
                    onClick={() => onRemovePasted(p.id)}
                    label="移除粘贴的文本"
                    className="size-6! [&_svg]:size-3"
                  >
                    <X size={12} />
                  </IconButton>
                </div>
              ))}
            </div>
          )}
    </>
  )
}
