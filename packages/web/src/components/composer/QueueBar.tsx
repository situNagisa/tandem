import { PencilLine, SendHorizontal, Trash2 } from 'lucide-react'
import type { PendingSend } from '@tandem/protocol'
import { IconButton } from '../ui/Button'

function previewOf(entry: PendingSend): string {
  const text = entry.content
    .filter((block) => block.type === 'text')
    .map((block) => (block as { text: string }).text)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (text) return text
  return entry.content.some((block) => block.type === 'image') ? '图片' : '消息'
}

/** 输入框上方（引用条目的上方）的排队消息条：每条一条，带立即发送 / 编辑 / 删除。 */
export function QueueBar({
  items,
  onSendNow,
  onEdit,
  onRemove,
}: {
  items: PendingSend[]
  onSendNow: (id: string) => void
  onEdit: (entry: PendingSend) => void
  onRemove: (id: string) => void
}) {
  if (items.length === 0) return null
  return (
    <div
      data-conv-queue=""
      className="mb-2 overflow-hidden rounded-lg border border-border bg-surface-2 text-[13px] text-text-soft"
    >
      <div className="border-b border-border px-2.5 py-1 text-[12px] leading-4 text-muted">
        {items.length} 条消息已排队
      </div>
      <div className="flex flex-col divide-y divide-border">
        {items.map((entry) => (
          <div
            key={entry.id}
            data-conv-queue-item=""
            className="flex items-center gap-2 px-2.5 py-1"
          >
            <span className="min-w-0 flex-1 truncate" data-tip={previewOf(entry)}>
              {previewOf(entry)}
            </span>
            <span className="flex shrink-0 items-center gap-0.5">
              <IconButton
                size="sm"
                onClick={() => onSendNow(entry.id)}
                label="立即发送"
                tooltip="立即发送"
                className="[&_svg]:size-[12.5px]"
              >
                <SendHorizontal size={12.5} />
              </IconButton>
              <IconButton
                size="sm"
                onClick={() => onEdit(entry)}
                label="编辑"
                tooltip="编辑"
                className="[&_svg]:size-[12.5px]"
              >
                <PencilLine size={12.5} />
              </IconButton>
              <IconButton
                size="sm"
                onClick={() => onRemove(entry.id)}
                label="删除"
                tooltip="删除"
                className="[&_svg]:size-[12.5px]"
              >
                <Trash2 size={12.5} />
              </IconButton>
            </span>
          </div>
        ))}
      </div>
    </div>
  )
}
