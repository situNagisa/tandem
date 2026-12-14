import { Fragment, useEffect, useMemo, useState } from 'react'
import { RefreshCw, TriangleAlert } from 'lucide-react'
import type {
  EffortProtocol,
  LitellmEntry,
  LitellmVendorView,
  ModelEffortSpec,
  ModelPriceChange,
  ModelPriceEntry,
  ModelPricePreview,
  ModelPriceTable,
  ModelPriceVendor,
  UnitPrice,
} from '@tandem/protocol'
import { cn } from '../../lib/cn'
import { api } from '../../lib/api'
import { formatIsoDate, formatTokens } from '../../lib/format'
import {
  parseRulesText,
  resolveContextWindow,
  resolveMaxOutput,
  resolveRate,
  rulesText,
} from '../../lib/modelPrices'
import { useAppStore } from '../../store/useAppStore'
import { useUiStore } from '../../store/useUiStore'
import { Badge } from '../ui/Badge'
import { Button } from '../ui/Button'
import { Card } from '../ui/Card'
import { SegmentedControl } from '../ui/Controls'
import { Modal } from '../ui/Modal'
import { SettingNote, SettingRow } from '../ui/SettingRow'
import { Spinner } from '../ui/Spinner'
import { inputCls } from './profiles/shared'

/** 每百万 token 美元：去掉多余的 0，便于核对。 */
const money = (value: number | undefined) =>
  value === undefined ? '—' : `$${String(Number(value.toFixed(4)))}`

/** 预览里只列真正取不出数的行；型号页缺某个标签只是这个字段没有，不列。 */
const unresolvedRows = (preview: ModelPricePreview) =>
  preview.skipped.filter((row) => row.kind !== 'missing-label')

type RateKey = keyof UnitPrice

const RATE_COLUMNS: Array<{ key: RateKey; label: string }> = [
  { key: 'input', label: '输入' },
  { key: 'output', label: '输出' },
  { key: 'cacheWrite5m', label: '缓存写 5m' },
  { key: 'cacheWrite1h', label: '缓存写 1h' },
  { key: 'cacheRead', label: '缓存读' },
]

/** 输入、输出必有；缓存列在整张表（官方或 LiteLLM）都没有收录时省掉。 */
function rateColumns(entries: Array<Partial<UnitPrice> | undefined>) {
  return RATE_COLUMNS.filter(
    (column) =>
      column.key === 'input' ||
      column.key === 'output' ||
      entries.some((rates) => rates?.[column.key] !== undefined),
  )
}

/**
 * 来自 LiteLLM 的值的标记：悬停显示条目键，点击打开条目引用的来源链接（MODEL-37）。
 * 没有来源链接时只显示标记与条目键。
 */
function LitellmTag({ entry }: { entry: LitellmEntry }) {
  const tip = `LiteLLM 条目 ${entry.key}${entry.source ? '（点击打开来源）' : ''}`
  const badge = (
    <Badge className="ml-1 align-middle font-sans" data-litellm="true">
      LiteLLM
    </Badge>
  )
  if (!entry.source) {
    return (
      <span data-tip={tip} className="inline-flex align-middle">
        {badge}
      </span>
    )
  }
  return (
    <a
      href={entry.source}
      target="_blank"
      rel="noreferrer"
      data-tip={tip}
      aria-label={`LiteLLM 条目 ${entry.key} 的来源`}
      className="inline-flex align-middle"
    >
      {badge}
    </a>
  )
}

/** 只给读屏保留的列名，保证单价单元格在表格外被读出时也知道是哪一项。 */
function RateValue({
  label,
  value,
  muted,
  entry,
}: {
  label: string
  value?: number
  muted?: boolean
  entry?: LitellmEntry
}) {
  return (
    <>
      <span className="sr-only">{label} </span>
      <span className={muted ? 'text-muted' : undefined}>{money(value)}</span>
      {entry ? <LitellmTag entry={entry} /> : null}
    </>
  )
}

function rateCellClass(extra?: string) {
  return cn('whitespace-nowrap px-2 py-1.5 text-right font-mono tabular-nums', extra)
}

/** 最大输出单元格：token 数按全站格式显示，没有值显示「—」。 */
function tokenText(value: number | undefined): string {
  return value === undefined ? '—' : formatTokens(value)
}

/** 思考档位的两种协议：按固定顺序列出，与官方模型表的收录一致（MODEL-28）。 */
const EFFORT_PROTOCOLS: EffortProtocol[] = ['anthropic', 'openai']

const EFFORT_PROTOCOL_LABEL: Record<EffortProtocol, string> = {
  anthropic: 'Anthropic',
  openai: 'OpenAI',
}

/** 只列收录了的协议；没有任何档位时为空数组。 */
function effortSpecs(efforts: ModelPriceEntry['efforts']): Array<[EffortProtocol, ModelEffortSpec]> {
  return EFFORT_PROTOCOLS.flatMap((protocol) => {
    const spec = efforts?.[protocol]
    return spec ? [[protocol, spec] as [EffortProtocol, ModelEffortSpec]] : []
  })
}

/** 两种协议的档位与默认档都相同时只画一行。 */
function sameEfforts(a: ModelEffortSpec, b: ModelEffortSpec): boolean {
  return a.levels.join('/') === b.levels.join('/') && (a.defaultEffort ?? '') === (b.defaultEffort ?? '')
}

/** 一行档位：档位按顺序列出，默认档用底色标出；按协议分行时前面写协议名。 */
function EffortSpecLine({ protocol, spec }: { protocol?: EffortProtocol; spec: ModelEffortSpec }) {
  return (
    <div className="flex items-center gap-2 text-[11.5px] leading-5">
      {protocol ? <span className="w-16 shrink-0 text-muted">{EFFORT_PROTOCOL_LABEL[protocol]}</span> : null}
      <span className="flex flex-wrap items-center gap-x-1.5 font-mono">
        {spec.levels.map((level) => (
          <span
            key={level}
            data-effort-default={level === spec.defaultEffort ? 'true' : undefined}
            className={level === spec.defaultEffort ? 'rounded bg-bg-active px-1.5 text-text' : 'text-text-soft'}
          >
            {level}
          </span>
        ))}
      </span>
    </div>
  )
}

/** 表格里的思考档位单元格：两种协议相同只画一行，不同时按协议分行；都没有收录时显示「—」（MODEL-30）。 */
function EffortsCell({ efforts }: { efforts: ModelPriceEntry['efforts'] }) {
  const specs = effortSpecs(efforts)
  if (specs.length === 0) return <span className="text-muted">—</span>
  const merged = specs.length === 2 && sameEfforts(specs[0][1], specs[1][1])
  const lines: Array<[EffortProtocol | undefined, ModelEffortSpec]> = merged ? [[undefined, specs[0][1]]] : specs
  const title = lines
    .map(([protocol, spec]) => {
      const by = protocol ? `${EFFORT_PROTOCOL_LABEL[protocol]}：` : merged ? '两种协议相同：' : ''
      return `${by}${spec.levels.join(' / ')}${spec.defaultEffort ? `，默认 ${spec.defaultEffort}` : ''}`
    })
    .join('\n')
  return (
    <div className="space-y-0.5" data-effort-cell title={title}>
      {lines.map(([protocol, spec]) => (
        <EffortSpecLine key={protocol ?? 'both'} protocol={protocol} spec={spec} />
      ))}
    </div>
  )
}

/** 预览里的档位文字：两种协议相同时不写协议名；默认档写在括号里；没有收录时为「—」。 */
function effortsText(efforts: ModelPriceEntry['efforts']): string {
  const specs = effortSpecs(efforts)
  if (specs.length === 0) return '—'
  const merged = specs.length === 2 && sameEfforts(specs[0][1], specs[1][1])
  const parts = (merged ? [specs[0]] : specs).map(([protocol, spec]) => {
    const by = merged ? '' : `${EFFORT_PROTOCOL_LABEL[protocol]} `
    return `${by}${spec.levels.join('/')}${spec.defaultEffort ? `（默认 ${spec.defaultEffort}）` : ''}`
  })
  return parts.join(' · ')
}

/** 预览单元格：档位变化显示「旧 → 新」，未变化显示当前值并弱化。 */
function EffortsDiff({
  before,
  after,
  changed,
  normal,
}: {
  before?: ModelPriceEntry['efforts']
  after?: ModelPriceEntry['efforts']
  changed: boolean
  normal: boolean
}) {
  const beforeText = effortsText(before)
  const afterText = effortsText(after)
  // 移除的型号没有 after：与单价列一致，显示仍在的 before。
  const shownText = effortsText(after ?? before)
  if (!changed || beforeText === afterText) {
    return <span className={normal ? 'text-text-soft' : 'text-muted'}>{shownText}</span>
  }
  if (beforeText === '—') return <span className="text-text-soft">{afterText}</span>
  return (
    <span className="inline-flex flex-wrap items-baseline gap-x-1 text-[11.5px]">
      <s className="text-muted">{beforeText}</s>
      <span className="text-muted">→</span>
      <span className={afterText === '—' ? 'text-muted' : 'text-text-soft'}>{afterText}</span>
    </span>
  )
}

function changeLabel(change: ModelPriceChange): string {
  return change.status === 'added' ? '新增' : change.status === 'removed' ? '移除' : '调价'
}

/** 预览单元格：变化项显示「旧 → 新」，未变化项显示当前值并弱化。 */
function ValueDiff({
  before,
  after,
  changed,
  normal,
  format = money,
}: {
  before?: number
  after?: number
  changed: boolean
  normal: boolean
  format?: (value: number | undefined) => string
}) {
  if (!changed || before === after) {
    if (before === undefined && after === undefined) return <span className="text-muted">—</span>
    return <span className={normal ? 'text-text' : 'text-muted'}>{format(after ?? before)}</span>
  }
  if (before === undefined) return <span className="text-text">{format(after)}</span>
  return (
    <span className="inline-flex items-baseline justify-end gap-1">
      <s className="text-muted">{format(before)}</s>
      <span className="text-xs text-muted">→</span>
      <span className={after === undefined ? 'text-muted' : 'text-text'}>{format(after)}</span>
    </span>
  )
}

/**
 * 设置 →「模型价格」：顶部厂商标签切换，选中厂商以表格列出单价（输入/输出/缓存写/缓存读、
 * 分段价）、最大输出、上下文长度与思考档位（按协议、标注默认档）；官方没有的值用 LiteLLM 补上并标明，
 * 只在 LiteLLM 里有的型号另列（MODEL-37）。来源链接、更新时间，每个厂商可配置定价页地址与解析规则；
 * 刷新先返回差异表格与未解析的行，确认后才写入（MODEL-5/6）。
 */
export function ModelPricesSection() {
  const hosts = useAppStore((s) => s.hosts)
  const activeHostId = useAppStore((s) => s.activeHostId)
  const toast = useUiStore((s) => s.toast)
  const host = hosts.find((h) => h.id === activeHostId) ?? hosts[0]

  const [table, setTable] = useState<ModelPriceTable | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [activeVendorId, setActiveVendorId] = useState('')
  const [editing, setEditing] = useState<string | null>(null)
  const [sourceDraft, setSourceDraft] = useState('')
  const [ruleDraft, setRuleDraft] = useState('')
  const [saving, setSaving] = useState(false)
  const [refreshing, setRefreshing] = useState<string | null>(null)
  const [vendorError, setVendorError] = useState<Record<string, string>>({})
  const [preview, setPreview] = useState<ModelPricePreview | null>(null)
  const [applying, setApplying] = useState(false)
  const [litellm, setLitellm] = useState<LitellmVendorView | null>(null)
  const [litellmFailed, setLitellmFailed] = useState(false)
  const [litellmReload, setLitellmReload] = useState(0)

  useEffect(() => {
    if (!host) return
    let alive = true
    setLoading(true)
    setError('')
    api
      .priceTable(host)
      .then((value) => {
        if (alive) setTable(value)
      })
      .catch((err: Error) => {
        if (alive) setError(err.message || '读取价格表失败')
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => {
      alive = false
    }
  }, [host?.id])

  const vendors = useMemo(() => table?.vendors ?? [], [table])
  const vendor = vendors.find((item) => item.id === activeVendorId) ?? vendors[0]

  // 选中厂商的 LiteLLM 数据（MODEL-37）：官方没有的单价、最大输出、上下文长度用它补上。
  // 刷新时 LiteLLM 副本可能一起更新，用 litellmReload 重新取。
  useEffect(() => {
    setLitellm(null)
    setLitellmFailed(false)
    if (!host || !vendor?.id) return
    let alive = true
    api
      .litellmPriceVendor(host, vendor.id)
      .then((value) => {
        if (alive) setLitellm(value)
      })
      .catch(() => {
        if (alive) setLitellmFailed(true)
      })
    return () => {
      alive = false
    }
  }, [host?.id, vendor?.id, litellmReload])

  const modelColumns = useMemo(
    () =>
      rateColumns([
        ...(vendor?.models ?? []).flatMap((entry) => [entry, entry.longPrompt?.rates]),
        ...Object.values(litellm?.matches ?? {}).flatMap((entry) => [entry, entry.longPrompt?.rates]),
      ]),
    [vendor, litellm],
  )
  const previewColumns = useMemo(
    () =>
      rateColumns(
        (preview?.changes ?? []).flatMap((change) => [
          change.before,
          change.after,
          change.before?.longPrompt?.rates,
          change.after?.longPrompt?.rates,
        ]),
      ),
    [preview],
  )

  /*
   * 表格里每行都带一份只给读屏的列名（sr-only）。modelRowText 这类验收辅助靠行内
   * 同时出现「输入/输出」与金额来定位单个模型，表格化后表头在行外，保留在行内是现行约定。
   */

  const openEditor = (item: ModelPriceVendor) => {
    setEditing(item.id)
    setSourceDraft(item.source)
    setRuleDraft(rulesText(item.rules))
  }

  const saveConfig = async (item: ModelPriceVendor) => {
    if (!host || saving) return
    const parsed = parseRulesText(ruleDraft)
    if ('error' in parsed) {
      setVendorError((prev) => ({ ...prev, [item.id]: parsed.error }))
      return
    }
    setSaving(true)
    setVendorError((prev) => ({ ...prev, [item.id]: '' }))
    try {
      const saved = await api.savePriceVendor(host, item.id, {
        source: sourceDraft,
        rules: parsed.rules,
      })
      setTable((prev) =>
        prev
          ? {
              ...prev,
              vendors: prev.vendors.map((entry) => (entry.id === item.id ? saved.vendor : entry)),
            }
          : prev,
      )
      setEditing(null)
      toast('获取方式已保存', 'success')
    } catch (err) {
      setVendorError((prev) => ({
        ...prev,
        [item.id]: err instanceof Error ? err.message : '保存失败',
      }))
    } finally {
      setSaving(false)
    }
  }

  const refresh = async (item: ModelPriceVendor) => {
    if (!host || refreshing) return
    setRefreshing(item.id)
    setVendorError((prev) => ({ ...prev, [item.id]: '' }))
    try {
      const result = await api.refreshPriceVendor(host, item.id)
      if (
        result.preview.changes.length === 0 &&
        unresolvedRows(result.preview).length === 0 &&
        !result.preview.litellm?.error
      ) {
        toast('与当前数据一致，没有需要写入的变更', 'success')
        return
      }
      setPreview(result.preview)
    } catch (err) {
      setVendorError((prev) => ({
        ...prev,
        [item.id]: err instanceof Error ? err.message : '刷新失败',
      }))
    } finally {
      setRefreshing(null)
      // 刷新先拉 LiteLLM 再抓官方页面（MODEL-36）：官方那一步失败时 LiteLLM 副本也可能已更新。
      setLitellmReload((prev) => prev + 1)
    }
  }

  const applyPreview = async () => {
    if (!host || !preview || applying) return
    setApplying(true)
    try {
      const saved = await api.applyPriceVendor(host, preview.vendorId, preview.models)
      setTable((prev) =>
        prev
          ? {
              ...prev,
              vendors: prev.vendors.map((item) => (item.id === saved.vendor.id ? saved.vendor : item)),
            }
          : prev,
      )
      setPreview(null)
      toast('官方数据已更新', 'success')
    } catch (err) {
      setPreview(null)
      setVendorError((prev) => ({
        ...prev,
        [preview.vendorId]: err instanceof Error ? err.message : '写入失败',
      }))
    } finally {
      setApplying(false)
    }
  }

  if (!host) return <p className="text-[13px] text-muted">先连接一个主机，再查看官方价格表。</p>
  if (loading) {
    return (
      <div className="flex items-center gap-1.5 text-[13px] text-muted">
        <Spinner size={12} /> 读取价格表…
      </div>
    )
  }
  if (error) {
    return (
      <p className="flex items-start gap-1.5 text-[13px] leading-5 text-danger">
        <TriangleAlert size={13} className="mt-1 shrink-0" /> {error}
      </p>
    )
  }

  return (
    <div className="space-y-3" data-setting-id="prices.vendors">
      <Card className="px-3 py-2.5">
        {table?.notice ? (
          <SettingNote tone="warning" icon={<TriangleAlert size={13} />}>
            <span data-model-prices-notice>{table.notice}</span>
          </SettingNote>
        ) : null}
        <p className="text-[13px] leading-5 text-text-soft">
          计价按顺序取分组里为模型设置的自定义单价、这张官方价格表、LiteLLM；调价不改已记账的花费。
        </p>
        {table?.file ? <SettingNote>数据文件：{table.file}</SettingNote> : null}
      </Card>

      {vendors.length > 1 ? (
        <div className="-mx-0.5 overflow-x-auto px-0.5 pb-0.5" data-price-vendor-tabs>
          <SegmentedControl
            size="sm"
            aria-label="厂商"
            className="w-max"
            value={vendor?.id ?? ''}
            onChange={(value) => {
              setActiveVendorId(value)
              setEditing(null)
            }}
            options={vendors.map((item) => ({ value: item.id, label: item.label }))}
          />
        </div>
      ) : null}

      {vendor && table ? (
        <Card className="px-3 py-2.5" data-price-vendor={vendor.id} aria-label={vendor.label}>
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
            <a
              href={vendor.source}
              target="_blank"
              rel="noreferrer"
              className="min-w-0 truncate text-[12px] text-text-tertiary underline decoration-border underline-offset-2 hover:text-text"
            >
              {vendor.source}
            </a>
            <span className="text-[12px] text-muted">更新于 {vendor.updatedAt ?? '—'}</span>
            <span className="flex-1" />
            <Button size="sm" variant="ghost" onClick={() => openEditor(vendor)}>
              获取方式
            </Button>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => void refresh(vendor)}
              disabled={refreshing === vendor.id}
            >
              {refreshing === vendor.id ? <Spinner size={12} /> : <RefreshCw size={12} />}
              刷新
            </Button>
          </div>

          {litellm ? (
            <div
              className="mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-[12px] text-muted"
              data-litellm-source
            >
              <span>LiteLLM 数据：更新于 {formatIsoDate(litellm.fetchedAt)}</span>
              <a
                href={litellm.url}
                target="_blank"
                rel="noreferrer"
                className="min-w-0 truncate text-text-tertiary underline decoration-border underline-offset-2 hover:text-text"
              >
                {litellm.url}
              </a>
            </div>
          ) : litellmFailed ? (
            <p className="mt-1 text-[12px] leading-4 text-muted" data-litellm-unavailable>
              LiteLLM 数据暂不可用。
            </p>
          ) : null}

          {editing === vendor.id && (
            <div className="mt-2 rounded-lg border border-border bg-bg/40 p-2.5" data-price-editor>
              <SettingRow label="定价页地址" htmlFor={`price-source-${vendor.id}`} stacked wide>
                <input
                  id={`price-source-${vendor.id}`}
                  value={sourceDraft}
                  onChange={(e) => setSourceDraft(e.target.value)}
                  placeholder="https://厂商定价页地址"
                  spellCheck={false}
                  className={inputCls}
                />
              </SettingRow>
              <SettingRow
                label="解析规则"
                htmlFor={`price-rule-${vendor.id}`}
                stacked
                wide
                hint='JSON 数组，每条规则写明 url 与取字段的方式：{"type":"json","url":"…","path":"models"} 或 {"type":"html-table","url":"…","table":"table#pricing","columns":{"model":0,"input":1,"output":2,"maxOutputTokens":3}}'
              >
                <textarea
                  id={`price-rule-${vendor.id}`}
                  value={ruleDraft}
                  onChange={(e) => setRuleDraft(e.target.value)}
                  placeholder={'[{"type":"json","url":"https://…","path":"models"}]'}
                  spellCheck={false}
                  rows={8}
                  className="w-full rounded-lg border border-border bg-surface px-2.5 py-1.5 font-mono text-[12px] text-text outline-none focus:border-border-strong"
                />
              </SettingRow>
              <div className="mt-1.5 flex items-center gap-2">
                <Button size="sm" variant="primary" onClick={() => void saveConfig(vendor)} disabled={saving}>
                  保存
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setEditing(null)}>
                  取消
                </Button>
              </div>
            </div>
          )}

          {vendorError[vendor.id] ? (
            <p className="mt-1.5 flex items-start gap-1.5 text-[12px] leading-4 text-danger">
              <TriangleAlert size={12} className="mt-0.5 shrink-0" />
              {vendorError[vendor.id]}
            </p>
          ) : null}

          <div className="mt-2 flex items-baseline justify-between gap-2 text-[12px] text-muted">
            <span>{vendor.models.length} 个型号</span>
            <span>单价：美元 / 百万 token</span>
          </div>

          <div className="mt-1 overflow-x-auto" data-price-models>
            <table className="w-full min-w-[760px] border-collapse text-[12.5px]">
              <thead>
                <tr className="border-b border-border text-[12px] text-muted">
                  <th className="px-2 py-1.5 text-left font-medium">模型</th>
                  <th className="px-2 py-1.5 text-left font-medium">思考档位</th>
                  <th className="whitespace-nowrap px-2 py-1.5 text-right font-medium">最大输出</th>
                  <th className="whitespace-nowrap px-2 py-1.5 text-right font-medium">上下文长度</th>
                  {modelColumns.map((column) => (
                    <th key={column.key} className="whitespace-nowrap px-2 py-1.5 text-right font-medium">
                      {column.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {vendor.models.map((entry) => {
                  const match = litellm?.matches[entry.model]
                  // 分段价：官方有条目就用官方的阈值与单价；官方没有时用 LiteLLM 的（MODEL-34），两者的阈值不混。
                  const longPrompt = entry.longPrompt ?? match?.longPrompt
                  const longFromLitellm = !entry.longPrompt && match?.longPrompt !== undefined
                  const threshold = longPrompt ? `${Math.round(longPrompt.threshold / 1000)}K` : ''
                  const maxOutput = resolveMaxOutput(entry, match)
                  const context = resolveContextWindow(entry, match)
                  return (
                    <Fragment key={entry.model}>
                      <tr className="border-b border-border/60 last:border-0">
                        <td className="px-2 py-1.5">
                          <span
                            className="block max-w-[280px] truncate font-mono text-[12.5px] text-text"
                            data-tip={entry.model}
                          >
                            {entry.model}
                          </span>
                        </td>
                        <td className="px-2 py-1.5">
                          <EffortsCell efforts={entry.efforts} />
                        </td>
                        <td
                          {...(maxOutput.value === undefined ? { 'data-max-output-default': 'true' } : {})}
                          className={rateCellClass(maxOutput.value === undefined ? 'text-muted' : 'text-text-soft')}
                        >
                          {maxOutput.value === undefined ? (
                            <>
                              {formatTokens(table.defaultMaxOutputTokens)}
                              <Badge className="ml-1 align-middle font-sans">默认</Badge>
                            </>
                          ) : (
                            <>
                              {tokenText(maxOutput.value)}
                              {maxOutput.source === 'litellm' && match ? <LitellmTag entry={match} /> : null}
                            </>
                          )}
                        </td>
                        <td className={rateCellClass(context.value === undefined ? 'text-muted' : 'text-text-soft')}>
                          {tokenText(context.value)}
                          {context.source === 'litellm' && match ? <LitellmTag entry={match} /> : null}
                        </td>
                        {modelColumns.map((column) => {
                          const rate = resolveRate(entry, match, column.key)
                          return (
                            <td key={column.key} className={rateCellClass('text-text-soft')}>
                              <RateValue
                                label={column.label}
                                value={rate.value}
                                entry={rate.source === 'litellm' ? match : undefined}
                              />
                            </td>
                          )
                        })}
                      </tr>
                      {longPrompt ? (
                        <tr className="border-b border-border/60 bg-bg/30 last:border-0">
                          <td className="py-1 pl-5 pr-2 text-[12px] text-muted">
                            &gt; {threshold} 提示
                            {longFromLitellm && match ? <LitellmTag entry={match} /> : null}
                          </td>
                          <td />
                          <td />
                          <td />
                          {modelColumns.map((column) => (
                            <td key={column.key} className={rateCellClass('py-1 text-[12px] text-muted')}>
                              <RateValue label={column.label} value={longPrompt.rates[column.key]} muted />
                            </td>
                          ))}
                        </tr>
                      ) : null}
                    </Fragment>
                  )
                })}
              </tbody>
            </table>
          </div>

          {litellm && litellm.others.length > 0 ? (
            <details
              className="mt-2 rounded-lg border border-border bg-bg/30 px-2.5 py-2"
              data-litellm-others
            >
              <summary className="cursor-pointer text-[12px] leading-4 text-text-soft">
                只在 LiteLLM 里有的型号（{litellm.others.length}）
              </summary>
              <div className="mt-1 overflow-x-auto">
                <table className="w-full min-w-[560px] border-collapse text-[12.5px]">
                  <thead>
                    <tr className="border-b border-border text-[12px] text-muted">
                      <th className="px-2 py-1.5 text-left font-medium">型号</th>
                      <th className="whitespace-nowrap px-2 py-1.5 text-right font-medium">输入</th>
                      <th className="whitespace-nowrap px-2 py-1.5 text-right font-medium">输出</th>
                      <th className="whitespace-nowrap px-2 py-1.5 text-right font-medium">上下文长度</th>
                      <th className="whitespace-nowrap px-2 py-1.5 text-right font-medium">最大输出</th>
                      <th className="px-2 py-1.5 text-left font-medium">条目</th>
                    </tr>
                  </thead>
                  <tbody>
                    {litellm.others.map((entry) => {
                      const bareName = entry.key.slice(entry.key.lastIndexOf('/') + 1)
                      return (
                        <tr key={entry.key} className="border-b border-border/60 last:border-0">
                          <td className="px-2 py-1.5">
                            <span
                              className="block max-w-[240px] truncate font-mono text-[12.5px] text-text"
                              data-tip={entry.key}
                            >
                              {bareName}
                            </span>
                          </td>
                          <td className={rateCellClass('text-text-soft')}>{money(entry.input)}</td>
                          <td className={rateCellClass('text-text-soft')}>{money(entry.output)}</td>
                          <td className={rateCellClass('text-text-soft')}>{tokenText(entry.contextWindow)}</td>
                          <td className={rateCellClass('text-text-soft')}>{tokenText(entry.maxOutputTokens)}</td>
                          <td className="px-2 py-1.5">
                            {entry.source ? (
                              <a
                                href={entry.source}
                                target="_blank"
                                rel="noreferrer"
                                className="block max-w-[220px] truncate font-mono text-[12px] text-text-tertiary underline decoration-border underline-offset-2 hover:text-text"
                                data-tip={entry.key}
                              >
                                {entry.key}
                              </a>
                            ) : (
                              <span className="block max-w-[220px] truncate font-mono text-[12px] text-muted" data-tip={entry.key}>
                                {entry.key}
                              </span>
                            )}
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            </details>
          ) : null}
        </Card>
      ) : null}

      <Modal
        open={!!preview}
        onClose={() => setPreview(null)}
        ariaLabel="刷新预览"
        title="刷新预览（差异）"
        description="确认后写入价格表；页面上没出现的型号保留原价。"
        className="max-w-4xl"
        footer={
          <>
            <Button variant="ghost" onClick={() => setPreview(null)}>
              取消
            </Button>
            <Button variant="primary" onClick={() => void applyPreview()} disabled={applying}>
              {applying ? <Spinner size={12} /> : null}
              写入价格
            </Button>
          </>
        }
      >
        {preview ? (
          <div className="space-y-2">
            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-[12px] text-muted">
              <span className="min-w-0 break-all">来自 {preview.source}</span>
              <span className="flex-1" />
              <span className="whitespace-nowrap">{preview.changes.length} 项变化</span>
            </div>
            {preview.litellm ? (
              <div className="rounded-lg border border-border bg-bg/40 p-2.5 text-[12px] leading-4">
                <p className="text-muted">
                  LiteLLM 数据：更新于 {formatIsoDate(preview.litellm.fetchedAt)}（{preview.litellm.url}）
                </p>
                {preview.litellm.error ? (
                  <p
                    className="mt-1 flex items-start gap-1.5 text-warning"
                    data-litellm-preview-error
                  >
                    <TriangleAlert size={12} className="mt-0.5 shrink-0" />
                    <span>
                      这次没有拉到 LiteLLM 数据：{preview.litellm.error}；沿用{' '}
                      {formatIsoDate(preview.litellm.fetchedAt)} 的副本。
                    </span>
                  </p>
                ) : null}
              </div>
            ) : null}
            {preview.changes.length > 0 ? (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[760px] border-collapse text-[12.5px]">
                <thead>
                  <tr className="border-b border-border text-[12px] text-muted">
                    <th className="px-2 py-1.5 text-left font-medium">模型</th>
                    <th className="whitespace-nowrap px-2 py-1.5 text-left font-medium">变化</th>
                    <th className="px-2 py-1.5 text-left font-medium">思考档位</th>
                    <th className="whitespace-nowrap px-2 py-1.5 text-right font-medium">最大输出</th>
                    <th className="whitespace-nowrap px-2 py-1.5 text-right font-medium">上下文长度</th>
                    {previewColumns.map((column) => (
                      <th key={column.key} className="whitespace-nowrap px-2 py-1.5 text-right font-medium">
                        {column.label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {preview.changes.map((change) => {
                    const after = change.after
                    const before = change.before
                    const longThreshold = after?.longPrompt?.threshold ?? before?.longPrompt?.threshold
                    const normal = change.status === 'added'
                    return (
                      <Fragment key={change.model}>
                        <tr className="border-b border-border/60 last:border-0">
                          <td className="px-2 py-1.5">
                            <span
                              className="block max-w-[280px] truncate font-mono text-[12.5px] text-text"
                              data-tip={change.model}
                            >
                              {change.model}
                            </span>
                          </td>
                          <td
                            className={cn(
                              'whitespace-nowrap px-2 py-1.5 text-[12px]',
                              change.status === 'added'
                                ? 'text-success'
                                : change.status === 'removed'
                                  ? 'text-danger'
                                  : 'text-warning',
                            )}
                          >
                            {changeLabel(change)}
                          </td>
                          <td className="px-2 py-1.5">
                            <EffortsDiff
                              before={before?.efforts}
                              after={after?.efforts}
                              changed={normal || change.fields.includes('efforts')}
                              normal={normal}
                            />
                          </td>
                          <td className={rateCellClass()}>
                            <ValueDiff
                              before={before?.maxOutputTokens}
                              after={after?.maxOutputTokens}
                              changed={normal || change.fields.includes('maxOutputTokens')}
                              normal={normal}
                              format={tokenText}
                            />
                          </td>
                          <td className={rateCellClass()}>
                            <ValueDiff
                              before={before?.contextWindow}
                              after={after?.contextWindow}
                              changed={normal || change.fields.includes('contextWindow')}
                              normal={normal}
                              format={tokenText}
                            />
                          </td>
                          {previewColumns.map((column) => (
                            <td key={column.key} className={rateCellClass()}>
                              <ValueDiff
                                before={before?.[column.key]}
                                after={after?.[column.key]}
                                changed={normal || change.fields.includes(column.key)}
                                normal={normal}
                              />
                            </td>
                          ))}
                        </tr>
                        {longThreshold !== undefined ? (
                          <tr className="border-b border-border/60 bg-bg/30 last:border-0">
                            <td className="py-1 pl-5 pr-2 text-[12px] text-muted">
                              &gt; {Math.round(longThreshold / 1000)}K 提示
                            </td>
                            <td />
                            <td />
                            <td />
                            <td />
                            {previewColumns.map((column) => (
                              <td key={column.key} className={rateCellClass('py-1 text-[12px]')}>
                                <ValueDiff
                                  before={before?.longPrompt?.rates[column.key]}
                                  after={after?.longPrompt?.rates[column.key]}
                                  changed={normal || change.fields.includes('longPrompt')}
                                  normal={normal}
                                />
                              </td>
                            ))}
                          </tr>
                        ) : null}
                      </Fragment>
                    )
                  })}
                </tbody>
              </table>
              </div>
            ) : null}
            {unresolvedRows(preview).length > 0 ? (
              <div className="rounded-lg border border-border bg-bg/40 p-2.5">
                <p className="text-[12px] leading-4 text-muted">
                  这些项没有写入：{unresolvedRows(preview).length}
                </p>
                <div className="mt-1 space-y-1">
                  {unresolvedRows(preview).map((row, index) => (
                    <div
                      key={`${row.rule}:${index}`}
                      className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5 text-[12px] leading-4"
                    >
                      <span className="shrink-0 font-mono tabular-nums text-muted">
                        第 {row.rule} 条规则
                      </span>
                      <span className="min-w-0 truncate font-mono text-text-soft" data-tip={row.text}>
                        {row.text}
                      </span>
                      <span className="text-text-soft">{row.reason}</span>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}
          </div>
        ) : null}
      </Modal>
    </div>
  )
}
