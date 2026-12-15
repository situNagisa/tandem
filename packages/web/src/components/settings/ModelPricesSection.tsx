import { Fragment, useEffect, useMemo, useState } from 'react'
import { RefreshCw, TriangleAlert } from 'lucide-react'
import type {
  EffortProtocol,
  LitellmVendorView,
  ModelEffortSpec,
  ModelPriceCellInput,
  ModelPriceChange,
  ModelPriceChoice,
  ModelPriceCustomTable,
  ModelPriceEntry,
  ModelPricePreview,
  ModelPriceTableView,
  ModelPriceTier,
  ModelPriceVendor,
  UnitPrice,
} from '@tandem/protocol'
import { cn } from '../../lib/cn'
import { api, ApiError, type EffortPresetAffected } from '../../lib/api'
import { formatIsoDate } from '../../lib/format'
import {
  customEntryFor,
  EFFORT_PROTOCOL_LABEL,
  parseRulesText,
  priceTiersFor,
  resolveContextWindow,
  resolveMaxOutput,
  resolveRate,
  rulesText,
  tierLabel,
  tierTip,
} from '../../lib/modelPrices'
import { useAppStore } from '../../store/useAppStore'
import { useUiStore } from '../../store/useUiStore'
import { Button } from '../ui/Button'
import { Card } from '../ui/Card'
import { SegmentedControl } from '../ui/Controls'
import { Modal } from '../ui/Modal'
import { SettingNote, SettingRow } from '../ui/SettingRow'
import { Spinner } from '../ui/Spinner'
import { EffortCells } from './EffortCells'
import { EffortPresetManager } from './EffortPresetManager'
import { conflictKey, PriceConflicts, type ConflictChoice } from './PriceConflicts'
import { LitellmMark, money, PriceCell, rateCellClass, tokenText, VALUE_FIELD_LABEL } from './PriceCell'
import { inputCls } from './profiles/shared'

/** 预览里只列真正取不出数的行；型号页缺某个标签只是这个字段没有，不列。 */
const unresolvedRows = (preview: ModelPricePreview) =>
  preview.skipped.filter((row) => row.kind !== 'missing-label')

type RateKey = keyof UnitPrice

const RATE_KEYS: RateKey[] = ['input', 'output', 'cacheWrite5m', 'cacheWrite1h', 'cacheRead']

const RATE_COLUMNS = RATE_KEYS.map((key) => ({ key, label: VALUE_FIELD_LABEL[key] }))

/** 条目与各档单价：缓存列在整张表（官方或 LiteLLM）都没有收录时省掉。 */
function withTierRates<T extends Partial<UnitPrice> & { tiers?: ModelPriceTier[] }>(
  entries: Array<T | undefined>,
): Array<Partial<UnitPrice> | undefined> {
  return entries.flatMap((entry) => [entry, ...(entry?.tiers ?? []).map((tier) => tier.rates)])
}

/** 输入、输出必有；缓存列在整张表（官方或 LiteLLM）都没有收录时省掉。 */
function rateColumns(entries: Array<Partial<UnitPrice> | undefined>) {
  return RATE_COLUMNS.filter(
    (column) =>
      column.key === 'input' ||
      column.key === 'output' ||
      entries.some((rates) => rates?.[column.key] !== undefined),
  )
}

/** 思考档位的两种协议：按固定顺序列出，与官方模型表的收录一致（MODEL-28）。 */
const EFFORT_PROTOCOLS: EffortProtocol[] = ['anthropic', 'openai']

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

interface PreviewRow {
  key: string
  label: string
  tip?: string
  before?: Partial<UnitPrice>
  after?: Partial<UnitPrice>
  /** 档位行：档位结构在这次刷新里变了。 */
  tierChanged: boolean
}

/** 预览里一个模型的行：有档位时每档一行；分档与无分档之间切换时两者都列出。 */
function previewRows(change: ModelPriceChange): PreviewRow[] {
  const before = change.before
  const after = change.after
  const beforeTiers = before?.tiers ?? []
  const afterTiers = after?.tiers ?? []
  const flatBefore = !!before && !before.tiers?.length
  const flatAfter = !!after && !after.tiers?.length
  const mixed = flatBefore !== flatAfter
  const rows: PreviewRow[] = []
  if (flatBefore || flatAfter) {
    rows.push({ key: 'flat', label: mixed ? '无分档' : '', before, after, tierChanged: false })
  }
  const contextWindow = (after ?? before)?.contextWindow
  for (const tier of afterTiers.length > 0 ? afterTiers : beforeTiers) {
    rows.push({
      key: tier.id,
      label: tierLabel(tier, contextWindow),
      ...(tier.kind === 'time' ? { tip: tierTip(tier) } : {}),
      before: beforeTiers.find((item) => item.id === tier.id)?.rates,
      after: afterTiers.find((item) => item.id === tier.id)?.rates,
      tierChanged: change.status === 'added' || change.fields.includes('tiers'),
    })
  }
  return rows
}

/** 受影响提示的合并：同一模型同一协议只留最新的一条。 */
function mergeAffected(
  current: EffortPresetAffected[],
  incoming: EffortPresetAffected[],
): EffortPresetAffected[] {
  const byKey = new Map(current.map((item) => [`${item.model}:${item.protocol}`, item]))
  for (const item of incoming) byKey.set(`${item.model}:${item.protocol}`, item)
  return [...byKey.values()]
}

/**
 * 设置 →「模型价格」：顶部厂商标签切换，选中厂商以表格列出单价（输入/输出/缓存写/缓存读、
 * 每档单价）、最大输出、上下文长度与思考档位（默认档下拉、新增档位、预设）；每个格子的值按
 * 手填 → 官方 → LiteLLM 取并标明来源（MODEL-38/45/46）。来源链接、更新时间，每个厂商可配置定价页地址与
 * 解析规则；刷新先返回差异表格与未解析的行，手填值与远端不同的格子逐处选择保留还是采用远端，确认后才写入（MODEL-5/6/41）。
 */
export function ModelPricesSection() {
  const hosts = useAppStore((s) => s.hosts)
  const activeHostId = useAppStore((s) => s.activeHostId)
  const toast = useUiStore((s) => s.toast)
  const host = hosts.find((h) => h.id === activeHostId) ?? hosts[0]

  const [table, setTable] = useState<ModelPriceTableView | null>(null)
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
  /** 改 / 删预设后受影响的模型，列在页面顶部。 */
  const [affected, setAffected] = useState<EffortPresetAffected[]>([])
  const [presetsOpen, setPresetsOpen] = useState(false)
  /** 每次从档位下拉里点「新增预设」加一：预设管理器收到后直接进入新增表单。 */
  const [newPresetRequest, setNewPresetRequest] = useState(0)
  const openNewPreset = () => {
    setPresetsOpen(true)
    setNewPresetRequest((prev) => prev + 1)
  }
  const [clearOpen, setClearOpen] = useState(false)
  const [clearing, setClearing] = useState(false)
  /** 刷新预览里每处冲突的选择，键是 conflictKey。 */
  const [choices, setChoices] = useState<Record<string, ConflictChoice>>({})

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
        ...withTierRates(vendor?.models ?? []),
        ...withTierRates(Object.values(litellm?.matches ?? {})),
      ]),
    [vendor, litellm],
  )
  const previewColumns = useMemo(
    () => rateColumns(withTierRates((preview?.changes ?? []).flatMap((change) => [change.before, change.after]))),
    [preview],
  )
  /** 这一页有没有分档的型号：没有就不画「档位」这一列。 */
  const showTierColumn = useMemo(
    () =>
      (vendor?.models ?? []).some(
        (entry) => priceTiersFor(entry, litellm?.matches[entry.model]).tiers.length > 0,
      ),
    [vendor, litellm],
  )
  /** 这一页有没有手填内容（决定「清空手填值」是否可用）。 */
  const vendorHasCustom = useMemo(() => {
    if (!table || !vendor) return false
    return vendor.models.some((entry) => {
      const custom = customEntryFor(table.custom, entry.model)
      return !!custom && Object.keys(custom).length > 0
    })
  }, [table, vendor])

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
        result.preview.conflicts.length === 0 &&
        !result.preview.litellm?.error
      ) {
        toast('与当前数据一致，没有需要写入的变更', 'success')
        return
      }
      setChoices({})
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

  /** 手填 / 清空格子：逐个写入，全部成功后一次性换上最新的手填值表。 */
  const saveCells = async (inputs: ModelPriceCellInput[]) => {
    if (!host || inputs.length === 0) return
    const applyCustom = (custom: ModelPriceCustomTable) =>
      setTable((prev) => (prev ? { ...prev, custom } : prev))
    let custom: ModelPriceCustomTable | undefined
    try {
      for (const input of inputs) {
        const saved = await api.setPriceCell(host, input)
        custom = saved.custom
      }
    } catch (err) {
      // 写到一半失败：已经写成功的格子照样显示出来。
      if (custom) applyCustom(custom)
      toast(err instanceof Error ? err.message : '保存失败', 'error')
      return
    }
    if (custom) applyCustom(custom)
    // 这些格子被重新设置后，受影响提示里对应的项不再有效。
    setAffected((prev) =>
      prev.filter(
        (item) =>
          !inputs.some(
            (input) =>
              input.model === item.model && 'effort' in input.cell && input.cell.effort === item.protocol,
          ),
      ),
    )
  }

  const applyPreview = async () => {
    if (!host || !preview || applying) return
    const picked: ModelPriceChoice[] = preview.conflicts.flatMap((conflict) => {
      const choice = choices[conflictKey(conflict)]
      return choice ? [{ model: conflict.model, cell: conflict.cell, choice }] : []
    })
    if (picked.length !== preview.conflicts.length) return
    setApplying(true)
    try {
      const saved = await api.applyPriceVendor(host, preview.vendorId, {
        previewId: preview.previewId,
        choices: picked,
      })
      setTable((prev) =>
        prev
          ? {
              ...prev,
              custom: saved.custom,
              vendors: prev.vendors.map((item) => (item.id === saved.vendor.id ? saved.vendor : item)),
            }
          : prev,
      )
      setPreview(null)
      setChoices({})
      toast('官方数据已更新', 'success')
    } catch (err) {
      setPreview(null)
      setChoices({})
      if (err instanceof ApiError && err.status === 409) {
        toast('预览已过期，请重新刷新', 'error')
      } else {
        setVendorError((prev) => ({
          ...prev,
          [preview.vendorId]: err instanceof Error ? err.message : '写入失败',
        }))
      }
    } finally {
      setApplying(false)
      setLitellmReload((prev) => prev + 1)
    }
  }

  const clearCustom = async () => {
    if (!host || !vendor || clearing) return
    setClearing(true)
    try {
      const saved = await api.clearPriceVendorCustom(host, vendor.id)
      setTable((prev) => (prev ? { ...prev, custom: saved.custom } : prev))
      setClearOpen(false)
      toast(
        saved.cleared.length > 0 ? `已清空 ${saved.cleared.length} 个型号的手填值` : '这一页没有手填值',
        'success',
      )
    } catch (err) {
      setClearOpen(false)
      setVendorError((prev) => ({
        ...prev,
        [vendor.id]: err instanceof Error ? err.message : '清空失败',
      }))
    } finally {
      setClearing(false)
    }
  }

  const unresolvedConflicts = preview
    ? preview.conflicts.filter((conflict) => !choices[conflictKey(conflict)]).length
    : 0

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
        {table?.presetNotice ? (
          <SettingNote tone="warning" icon={<TriangleAlert size={13} />}>
            <span data-price-preset-notice>{table.presetNotice}</span>
          </SettingNote>
        ) : null}
        {table?.custom.notice ? (
          <SettingNote tone="warning" icon={<TriangleAlert size={13} />}>
            <span data-price-custom-notice>{table.custom.notice}</span>
          </SettingNote>
        ) : null}
        <p className="text-[13px] leading-5 text-text-soft">
          每个格子的值按顺序取这一页手填的值、这张官方价格表、LiteLLM；点击格子可以手填，删掉内容即清空。调价不改已记账的花费。
        </p>
        {table?.file ? <SettingNote>数据文件：{table.file}</SettingNote> : null}
        <div className="mt-1.5">
          <Button size="sm" variant="ghost" data-effort-presets-manage onClick={() => setPresetsOpen(true)}>
            管理预设
          </Button>
        </div>
      </Card>

      {affected.length > 0 ? (
        <Card className="px-3 py-2.5" data-price-affected>
          <div className="flex items-start gap-2">
            <TriangleAlert size={13} className="mt-1 shrink-0 text-warning" />
            <div className="min-w-0 flex-1">
              <p className="text-[13px] leading-5 text-text-soft">这些模型的思考档位受预设改动影响：</p>
              <ul className="mt-1 space-y-0.5">
                {affected.map((item) => {
                  const owner = vendors.find((candidate) =>
                    candidate.models.some((entry) => entry.model === item.model),
                  )
                  const reason = item.reason === 'preset-removed' ? '预设已删除' : '默认档已不在档位列表里'
                  return (
                    <li
                      key={`${item.model}:${item.protocol}`}
                      className="flex flex-wrap items-baseline gap-x-2 text-[12px] leading-5"
                    >
                      {owner ? (
                        <button
                          data-raw-button
                          type="button"
                          onClick={() => setActiveVendorId(owner.id)}
                          className="min-w-0 truncate font-mono text-text underline decoration-border underline-offset-2 outline-none hover:text-text-soft focus-visible:outline-2 focus-visible:outline-[var(--t-focus-ring)]"
                        >
                          {item.model}
                        </button>
                      ) : (
                        <span className="min-w-0 truncate font-mono text-text">{item.model}</span>
                      )}
                      <span className="text-muted">
                        {owner?.label ?? '不在官方模型表里'} · {EFFORT_PROTOCOL_LABEL[item.protocol]} · {reason}
                      </span>
                    </li>
                  )
                })}
              </ul>
            </div>
            <Button size="inline" variant="ghost" onClick={() => setAffected([])}>
              关闭
            </Button>
          </div>
        </Card>
      ) : null}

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
          <div className="flex items-center gap-x-2 gap-y-1">
            <a
              href={vendor.source}
              target="_blank"
              rel="noreferrer"
              data-tip={vendor.source}
              className="min-w-0 flex-1 truncate text-[12px] text-text-tertiary underline decoration-border underline-offset-2 hover:text-text"
            >
              {vendor.source}
            </a>
            <span className="shrink-0 text-[12px] text-muted">更新于 {vendor.updatedAt ?? '—'}</span>
            <Button
              size="sm"
              variant="danger-ghost"
              data-price-custom-clear
              onClick={() => setClearOpen(true)}
              disabled={!vendorHasCustom}
            >
              清空手填值
            </Button>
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
            <div className="mt-1 flex items-center gap-x-2 text-[12px] text-muted" data-litellm-source>
              <span className="shrink-0">LiteLLM 数据：更新于 {formatIsoDate(litellm.fetchedAt)}</span>
              <a
                href={litellm.url}
                target="_blank"
                rel="noreferrer"
                data-tip={litellm.url}
                className="min-w-0 flex-1 truncate text-text-tertiary underline decoration-border underline-offset-2 hover:text-text"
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
            <table className="w-full min-w-[860px] border-collapse text-[12.5px]">
              <thead>
                <tr className="border-b border-border/60 text-[12px] text-muted">
                  <th rowSpan={2} className="px-2 py-1.5 text-left font-medium">
                    模型
                  </th>
                  <th colSpan={2} className="px-2 pt-1.5 pb-0.5 text-left font-medium">
                    思考档位
                  </th>
                  <th rowSpan={2} className="whitespace-nowrap px-2 py-1.5 text-right font-medium">
                    最大输出
                  </th>
                  <th rowSpan={2} className="whitespace-nowrap px-2 py-1.5 text-right font-medium">
                    上下文长度
                  </th>
                  {showTierColumn ? (
                    <th rowSpan={2} className="whitespace-nowrap px-2 py-1.5 text-left font-medium">
                      档位
                    </th>
                  ) : null}
                  {modelColumns.map((column) => {
                    // 缓存写两列共用一个组表头，列宽按 5m / 1h 的数值收窄。
                    if (column.key === 'cacheWrite1h') return null
                    if (column.key === 'cacheWrite5m') {
                      return (
                        <th
                          key={column.key}
                          colSpan={modelColumns.some((item) => item.key === 'cacheWrite1h') ? 2 : 1}
                          className="whitespace-nowrap px-2 pt-1.5 pb-0.5 text-right font-medium"
                        >
                          缓存写
                        </th>
                      )
                    }
                    return (
                      <th
                        key={column.key}
                        rowSpan={2}
                        className="whitespace-nowrap px-2 py-1.5 text-right font-medium"
                      >
                        {column.label}
                      </th>
                    )
                  })}
                </tr>
                <tr className="border-b border-border text-[12px] text-muted">
                  <th className="px-2 pt-0 pb-1.5 text-left font-normal">Anthropic</th>
                  <th className="px-2 pt-0 pb-1.5 text-left font-normal">OpenAI</th>
                  {modelColumns
                    .filter((column) => column.key === 'cacheWrite5m' || column.key === 'cacheWrite1h')
                    .map((column) => (
                      <th
                        key={column.key}
                        className="whitespace-nowrap px-2 pt-0 pb-1.5 text-right font-normal"
                      >
                        {column.key === 'cacheWrite5m' ? '5m' : '1h'}
                      </th>
                    ))}
                </tr>
              </thead>
              <tbody>
                {vendor.models.map((entry) => {
                  const match = litellm?.matches[entry.model]
                  const custom = customEntryFor(table.custom, entry.model)
                  // 档位结构按「官方 → LiteLLM」取（MODEL-44）；有档位的型号每档一行（MODEL-45）。
                  const { tiers, fromLitellm } = priceTiersFor(entry, match)
                  const rows = tiers.length > 0 ? tiers : [undefined]
                  const maxOutput = resolveMaxOutput(custom, entry, match)
                  const context = resolveContextWindow(custom, entry, match)
                  return (
                    <Fragment key={entry.model}>
                      {rows.map((tier, index) => (
                        <tr
                          key={tier?.id ?? 'flat'}
                          data-price-tier-row={tier?.id}
                          className="group/row border-b border-border/60 last:border-0 hover:bg-[var(--t-bg-hover)]/50"
                        >
                          {index === 0 ? (
                            <>
                              <td rowSpan={rows.length} className="px-2 py-1.5 align-middle">
                                <span
                                  className="block max-w-[280px] truncate font-mono text-[12.5px] text-text"
                                  data-tip={entry.model}
                                >
                                  {entry.model}
                                </span>
                              </td>
                              <EffortCells
                                model={entry.model}
                                entry={entry}
                                custom={custom}
                                presets={table.presets}
                                rowSpan={rows.length}
                                onSave={(inputs) => void saveCells(inputs)}
                                onNewPreset={openNewPreset}
                              />
                              <PriceCell
                                model={entry.model}
                                field="maxOutputTokens"
                                resolved={maxOutput}
                                litellmEntry={match}
                                rowSpan={rows.length}
                                onCommit={(input) => void saveCells([input])}
                              />
                              <PriceCell
                                model={entry.model}
                                field="contextWindow"
                                resolved={context}
                                litellmEntry={match}
                                rowSpan={rows.length}
                                onCommit={(input) => void saveCells([input])}
                              />
                            </>
                          ) : null}
                          {showTierColumn ? (
                            <td className="whitespace-nowrap px-2 py-1.5 text-[12px] text-muted">
                              {tier ? (
                                <span
                                  data-price-tier-label
                                  data-tip={tier.kind === 'time' ? tierTip(tier) : undefined}
                                >
                                  {tierLabel(tier, context.value)}
                                </span>
                              ) : null}
                              {tier && fromLitellm && match ? <LitellmMark entry={match} /> : null}
                            </td>
                          ) : null}
                          {modelColumns.map((column) => (
                            <PriceCell
                              key={column.key}
                              model={entry.model}
                              field={column.key}
                              tier={tier}
                              resolved={resolveRate(custom, entry, match, column.key, tier)}
                              litellmEntry={match}
                              onCommit={(input) => void saveCells([input])}
                            />
                          ))}
                        </tr>
                      ))}
                    </Fragment>
                  )
                })}
              </tbody>
            </table>
          </div>
        </Card>
      ) : null}

      <Modal
        open={clearOpen && !!vendor}
        onClose={() => setClearOpen(false)}
        ariaLabel="清空手填值"
        title="清空手填值"
        description={`将清空「${vendor?.label ?? ''}」这一页全部手填内容：数值格子的手填值、手动选的默认档、新增的档位、选的预设。官方与 LiteLLM 的值不受影响。`}
        footer={
          <>
            <Button variant="ghost" onClick={() => setClearOpen(false)} disabled={clearing}>
              取消
            </Button>
            <Button
              variant="danger-ghost"
              data-price-custom-clear-confirm
              onClick={() => void clearCustom()}
              disabled={clearing}
            >
              {clearing ? <Spinner size={12} /> : null}
              清空手填值
            </Button>
          </>
        }
      >
        <p className="text-[13px] leading-5 text-text-soft">清空后这些格子回到官方或 LiteLLM 的值；这一页之外的手填值不动。</p>
      </Modal>

      {host ? (
        <EffortPresetManager
          open={presetsOpen}
          newRequest={newPresetRequest}
          host={host}
          presets={table?.presets ?? []}
          onClose={() => setPresetsOpen(false)}
          onPresets={(presets) => setTable((prev) => (prev ? { ...prev, presets } : prev))}
          onAffected={(incoming) => setAffected((prev) => mergeAffected(prev, incoming))}
        />
      ) : null}

      <Modal
        open={!!preview}
        onClose={() => setPreview(null)}
        ariaLabel="刷新预览"
        title="刷新预览（差异）"
        description="确认后写入价格表；页面上没出现的型号保留原价。手填过的格子不会被动，手填值与远端不同的逐处选择。"
        className="max-w-4xl"
        footer={
          <>
            <Button variant="ghost" onClick={() => setPreview(null)}>
              取消
            </Button>
            <Button
              variant="primary"
              data-price-apply
              onClick={() => void applyPreview()}
              disabled={applying || unresolvedConflicts > 0}
            >
              {applying ? <Spinner size={12} /> : null}
              写入价格
            </Button>
          </>
        }
      >
        {preview && table ? (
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
            {preview.conflicts.length > 0 ? (
              <PriceConflicts
                conflicts={preview.conflicts}
                preview={preview}
                custom={table.custom}
                presets={table.presets}
                choices={choices}
                onChoose={(key, choice) => setChoices((prev) => ({ ...prev, [key]: choice }))}
              />
            ) : null}
            {unresolvedConflicts > 0 ? (
              <p className="text-[12px] leading-4 text-warning">还有 {unresolvedConflicts} 处冲突没有选择，选完才能写入。</p>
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
                    <th className="whitespace-nowrap px-2 py-1.5 text-left font-medium">档位</th>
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
                    const normal = change.status === 'added'
                    const rows = previewRows(change)
                    return (
                      <Fragment key={change.model}>
                        {rows.map((row, index) => (
                          <tr key={row.key} className="border-b border-border/60 last:border-0">
                            {index === 0 ? (
                              <>
                                <td rowSpan={rows.length} className="px-2 py-1.5 align-top">
                                  <span
                                    className="block max-w-[280px] truncate font-mono text-[12.5px] text-text"
                                    data-tip={change.model}
                                  >
                                    {change.model}
                                  </span>
                                </td>
                                <td
                                  rowSpan={rows.length}
                                  className={cn(
                                    'whitespace-nowrap px-2 py-1.5 align-top text-[12px]',
                                    change.status === 'added'
                                      ? 'text-success'
                                      : change.status === 'removed'
                                        ? 'text-danger'
                                        : 'text-warning',
                                  )}
                                >
                                  {changeLabel(change)}
                                </td>
                                <td rowSpan={rows.length} className="px-2 py-1.5 align-top">
                                  <EffortsDiff
                                    before={before?.efforts}
                                    after={after?.efforts}
                                    changed={normal || change.fields.includes('efforts')}
                                    normal={normal}
                                  />
                                </td>
                                <td rowSpan={rows.length} className={rateCellClass('align-top')}>
                                  <ValueDiff
                                    before={before?.maxOutputTokens}
                                    after={after?.maxOutputTokens}
                                    changed={
                                      normal ||
                                      change.fields.includes('maxOutputTokens') ||
                                      before?.maxOutputTokens !== after?.maxOutputTokens
                                    }
                                    normal={normal}
                                    format={tokenText}
                                  />
                                </td>
                                <td rowSpan={rows.length} className={rateCellClass('align-top')}>
                                  <ValueDiff
                                    before={before?.contextWindow}
                                    after={after?.contextWindow}
                                    changed={
                                      normal ||
                                      change.fields.includes('contextWindow') ||
                                      before?.contextWindow !== after?.contextWindow
                                    }
                                    normal={normal}
                                    format={tokenText}
                                  />
                                </td>
                              </>
                            ) : null}
                            <td className="whitespace-nowrap px-2 py-1.5 text-[12px] text-muted">
                              {row.label ? <span data-tip={row.tip}>{row.label}</span> : null}
                            </td>
                            {previewColumns.map((column) => (
                              <td key={column.key} className={rateCellClass()}>
                                <ValueDiff
                                  before={row.before?.[column.key]}
                                  after={row.after?.[column.key]}
                                  changed={
                                    normal ||
                                    row.tierChanged ||
                                    row.before?.[column.key] !== row.after?.[column.key]
                                  }
                                  normal={normal}
                                />
                              </td>
                            ))}
                          </tr>
                        ))}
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
