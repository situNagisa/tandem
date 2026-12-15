import { useState } from 'react'
import { ExternalLink } from 'lucide-react'
import type { LitellmEntry, ModelPriceCellInput, ModelPriceTier, ModelValueField } from '@tandem/protocol'
import { cn } from '../../lib/cn'
import { formatTokens } from '../../lib/format'
import type { ResolvedValue } from '../../lib/modelPrices'
import { useUiStore } from '../../store/useUiStore'
import { Badge } from '../ui/Badge'
import { InlineEdit } from '../ui/InlineEdit'

/** 每百万 token 美元：去掉多余的 0，便于核对。 */
export const money = (value: number | undefined) =>
  value === undefined ? '—' : `$${String(Number(value.toFixed(4)))}`

/** 最大输出 / 上下文长度：token 数按全站格式显示，没有值显示「—」。 */
export function tokenText(value: number | undefined): string {
  return value === undefined ? '—' : formatTokens(value)
}

/** 价格页数值格的列名。 */
export const VALUE_FIELD_LABEL: Record<ModelValueField, string> = {
  input: '输入',
  output: '输出',
  cacheWrite5m: '缓存写 5m',
  cacheWrite1h: '缓存写 1h',
  cacheRead: '缓存读',
  maxOutputTokens: '最大输出',
  contextWindow: '上下文长度',
}

const isTokenField = (field: ModelValueField) =>
  field === 'maxOutputTokens' || field === 'contextWindow'

/** 手填标记：这一格的值来自价格页手填。 */
export function CustomTag() {
  return (
    <Badge data-price-custom="true" className="ml-1 align-middle font-sans">
      自定义
    </Badge>
  )
}

/** 档位来自 LiteLLM 时的标记：一个小点，悬停显示条目键（MODEL-37）。 */
export function LitellmMark({ entry }: { entry: LitellmEntry }) {
  return (
    <span
      data-litellm="true"
      data-tip={`LiteLLM 条目 ${entry.key}`}
      role="img"
      aria-label={`LiteLLM 条目 ${entry.key}`}
      className="ml-1 inline-block size-1.5 rounded-full bg-text-tertiary align-middle"
    />
  )
}

export function rateCellClass(...extra: Array<string | false | undefined>) {
  return cn('whitespace-nowrap px-1 py-1.5 text-right font-mono tabular-nums', ...extra)
}

interface PriceCellProps {
  model: string
  field: ModelValueField
  /** 这一档的档位；不带 = 无分档单价。 */
  tier?: ModelPriceTier
  /** 生效的值与来源（手填 → 官方 → LiteLLM）。 */
  resolved: ResolvedValue<number>
  /** 值来自 LiteLLM 时用于显示条目键与来源链接。 */
  litellmEntry?: LitellmEntry
  rowSpan?: number
  onCommit: (input: ModelPriceCellInput) => void
}

/**
 * 价格页的一个数值格（MODEL-38/39）：显示生效值与来源，点击进入编辑（与会话重命名同一种编辑方式），
 * 提交空内容即清空手填。
 */
export function PriceCell({
  model,
  field,
  tier,
  resolved,
  litellmEntry,
  rowSpan,
  onCommit,
}: PriceCellProps) {
  const toast = useUiStore((s) => s.toast)
  const [editing, setEditing] = useState(false)
  const label = VALUE_FIELD_LABEL[field]
  const token = isTokenField(field)
  const value = resolved.value
  const editText =
    value === undefined ? '' : token ? String(value) : String(Number(value.toFixed(4)))
  const cell = tier ? { field, tier: tier.id } : { field }
  const litellm = resolved.source === 'litellm' ? litellmEntry : undefined

  const commit = (raw: string) => {
    setEditing(false)
    const text = raw.trim()
    if (text === editText) return
    if (text === '') {
      onCommit({ model, cell, value: null })
      return
    }
    const parsed = Number(text)
    if (!Number.isFinite(parsed) || parsed < 0 || (token && (!Number.isInteger(parsed) || parsed <= 0))) {
      toast(token ? `「${text}」不是正整数` : `「${text}」不是有效的单价`, 'error')
      return
    }
    onCommit({ model, cell, value: parsed })
  }

  return (
    <td
      data-price-cell={field}
      data-price-tier={tier?.id}
      rowSpan={rowSpan}
      onClick={() => setEditing(true)}
      className={rateCellClass(value === undefined ? 'text-muted' : 'text-text-soft')}
    >
      {editing ? (
        <InlineEdit
          value={editText}
          onCommit={commit}
          onCancel={() => setEditing(false)}
          ariaLabel={`${model} 的${label}`}
          className="h-6 w-20 px-1 text-right font-mono text-[12.5px]"
        />
      ) : (
        <span className="relative inline-flex max-w-full items-center justify-end">
          {/* 来自 LiteLLM 的值：数值下加虚线、悬停显示条目键；来源链接在行悬停时出现在数值左侧（MODEL-37）。 */}
          {litellm?.source ? (
            <a
              href={litellm.source}
              target="_blank"
              rel="noreferrer"
              aria-label={`LiteLLM 条目 ${litellm.key} 的来源`}
              data-tip="打开 LiteLLM 来源"
              onClick={(e) => e.stopPropagation()}
              className="pointer-events-none absolute right-full top-1/2 mr-1 -translate-y-1/2 text-muted opacity-0 transition-opacity hover:text-text focus-visible:pointer-events-auto focus-visible:opacity-100 group-hover/row:pointer-events-auto group-hover/row:opacity-100"
            >
              <ExternalLink size={11} />
            </a>
          ) : null}
          <button
            data-raw-button
            type="button"
            onClick={() => setEditing(true)}
            className="inline-flex max-w-full items-center justify-end rounded px-0.5 outline-none hover:bg-[var(--t-bg-hover)] focus-visible:outline-2 focus-visible:outline-[var(--t-focus-ring)]"
          >
            {/* 只给读屏保留的列名，保证单价单元格在表格外被读出时也知道是哪一项。 */}
            <span className="sr-only">{label} </span>
            <span
              {...(litellm ? { 'data-litellm': 'true', 'data-tip': `LiteLLM 条目 ${litellm.key}` } : {})}
              className={cn(litellm && 'underline decoration-dotted decoration-text-tertiary underline-offset-4')}
            >
              {token ? tokenText(value) : money(value)}
            </span>
            {resolved.source === 'custom' ? <CustomTag /> : null}
          </button>
        </span>
      )}
    </td>
  )
}
