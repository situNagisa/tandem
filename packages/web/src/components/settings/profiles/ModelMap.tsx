import { ArrowRight, Plus, X } from 'lucide-react'
import { Button, IconButton } from '../../ui/Button'
import { MenuSelect } from '../../ui/Menu'
import type { ModelInfo } from '@tandem/protocol'

/** 映射表的一行；上游 id 留空表示原样发送。 */
export interface ModelMapRow {
  model: string
  upstream: string
}

const rowInputCls =
  'h-6 min-w-0 flex-1 rounded-md border border-border bg-surface px-1.5 font-mono text-[12px] text-text outline-none transition-colors placeholder:text-muted focus:border-border-strong'

export function ModelMap({
  available,
  rows,
  onChange,
}: {
  /** 该分组已拉取到的模型：作为右侧上游 id 的可选项。 */
  available: ModelInfo[]
  rows: ModelMapRow[]
  onChange: (next: ModelMapRow[]) => void
}) {
  const candidates = [...new Set(available.map((m) => m.id).filter(Boolean))]
  const update = (index: number, patch: Partial<ModelMapRow>) => {
    onChange(rows.map((row, i) => (i === index ? { ...row, ...patch } : row)))
  }
  return (
    <div className="mt-3 rounded-lg border border-border bg-bg/40 px-2.5 py-2">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-[13px] font-medium text-text-soft">模型映射</span>
        <span className="text-[13px] text-muted">
          模型名 → 发给上游的模型 id；没有列出的模型原样发送
        </span>
      </div>
      {rows.length > 0 && (
        <div className="mt-1.5 space-y-1">
          {rows.map((row, index) => {
            const options = [...new Set([row.upstream, ...candidates].filter(Boolean))].map(
              (id) => ({ value: id, label: id }),
            )
            return (
              <div key={index} className="flex items-center gap-1.5">
                <input
                  value={row.model}
                  onChange={(e) => update(index, { model: e.target.value })}
                  placeholder="模型名"
                  spellCheck={false}
                  aria-label="映射的模型名"
                  className={rowInputCls}
                />
                <ArrowRight size={11} className="shrink-0 text-muted" aria-hidden />
                <div className="w-40 shrink-0">
                  <MenuSelect
                    value={row.upstream}
                    onChange={(next) => update(index, { upstream: next })}
                    options={[{ value: '', label: '原样发送' }, ...options]}
                    aria-label={`${row.model.trim() || '模型'} 的上游模型 id`}
                    size="inline"
                    className="font-mono"
                  />
                </div>
                <IconButton
                  size="inline"
                  variant="danger-ghost"
                  label={`删除映射 ${row.model.trim() || index + 1}`}
                  className="size-5 [&_svg]:size-[10px]"
                  onClick={() => onChange(rows.filter((_, i) => i !== index))}
                >
                  <X size={10} />
                </IconButton>
              </div>
            )
          })}
        </div>
      )}
      <div className="mt-1.5">
        <Button
          size="inline"
          variant="secondary"
          onClick={() => onChange([...rows, { model: '', upstream: '' }])}
        >
          <Plus size={11} />
          添加映射
        </Button>
      </div>
    </div>
  )
}
