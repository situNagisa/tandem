import { ArrowRight, Plus, X } from 'lucide-react'
import { Combobox } from '../../ui/Combobox'
import { Button, IconButton } from '../../ui/Button'

/** 映射表的一行：上游 id → 界面里用的模型名（MODEL-9/11）。 */
export interface ModelMapRow {
  upstream: string
  name: string
}

const nameInputCls =
  'h-6 min-w-0 flex-1 rounded-md border border-border bg-surface px-1.5 font-mono text-[12px] text-text outline-none transition-colors placeholder:text-muted focus:border-border-strong'

/**
 * 分组编辑器里单独的一张模型映射表：需要映射就加一项，不需要就不填。
 * 有映射的上游 id 自动进入分组、以右边的模型名出现。
 */
export function ModelMapList({
  candidates,
  rows,
  onChange,
}: {
  /** 拉取到的上游模型 id：左列的可选候选，也可手写任意 id。 */
  candidates: string[]
  rows: ModelMapRow[]
  onChange: (next: ModelMapRow[]) => void
}) {
  const options = [...new Set(candidates.filter(Boolean))]
  const update = (index: number, patch: Partial<ModelMapRow>) => {
    onChange(rows.map((row, i) => (i === index ? { ...row, ...patch } : row)))
  }
  return (
    <div data-model-map-list className="mt-3 rounded-lg border border-border bg-bg/40 px-2.5 py-2">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-[13px] font-medium text-text-soft">模型映射</span>
      </div>
      {rows.length > 0 && (
        <div className="mt-1.5 space-y-1">
          <div className="flex items-center gap-1.5 px-1 text-[12px] text-muted">
            <span className="min-w-0 flex-1">上游 id</span>
            <span className="w-[11px] shrink-0" aria-hidden />
            <span className="min-w-0 flex-1">模型名</span>
            <span className="size-5 shrink-0" aria-hidden />
          </div>
          {rows.map((row, index) => (
            <div key={index} data-model-map-item className="flex items-center gap-1.5">
              <div className="min-w-0 flex-1">
                <Combobox
                  value={row.upstream}
                  onChange={(next) => update(index, { upstream: next })}
                  options={options}
                  placeholder="上游 id"
                  aria-label="上游 id"
                  size="inline"
                  emptyText="没有匹配项，可直接输入"
                />
              </div>
              <ArrowRight size={11} className="shrink-0 text-muted" aria-hidden />
              <input
                value={row.name}
                onChange={(e) => update(index, { name: e.target.value })}
                placeholder="模型名"
                spellCheck={false}
                aria-label="模型名"
                className={nameInputCls}
              />
              <IconButton
                size="inline"
                variant="danger-ghost"
                label="删除映射"
                className="size-5 [&_svg]:size-[10px]"
                onClick={() => onChange(rows.filter((_, i) => i !== index))}
              >
                <X size={10} />
              </IconButton>
            </div>
          ))}
        </div>
      )}
      <div className="mt-1.5">
        <Button
          size="inline"
          variant="secondary"
          onClick={() => onChange([...rows, { upstream: '', name: '' }])}
        >
          <Plus size={11} />
          添加映射
        </Button>
      </div>
    </div>
  )
}
