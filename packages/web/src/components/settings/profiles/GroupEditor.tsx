import { useEffect, useMemo, useRef, useState } from 'react'
import type { ModelCapabilities, ProviderKind } from '@tandem/protocol'
import {
  ArrowDown,
  ArrowUp,
  Check,
  Eye,
  EyeOff,
  Layers,
  RefreshCw,
  Search,
  TriangleAlert,
  X,
} from 'lucide-react'
import { Spinner } from '../../ui/Spinner'
import { SettingRow } from '../../ui/SettingRow'
import { api } from '../../../lib/api'
import { cn } from '../../../lib/cn'
import { formatTokens } from '../../../lib/format'
import { nodeContains } from '../../../lib/overlay'
import { selectLatestModels } from '../../../lib/modelSelection'
import type { HostConfig } from '../../../lib/types'
import { Button, IconButton } from '../../ui/Button'
import { MenuSelect } from '../../ui/Menu'
import { ModelMapList, type ModelMapRow } from './ModelMapList'
import { PriceOverrides } from './PriceOverrides'
import {
  GROUP_KIND_LABELS,
  type GroupDraft,
  type PriceMap,
  groupBaseUrlPlaceholder,
  inferGroupBaseUrl,
  inputCls,
} from './shared'

/** 拉取列表的一行：只有上游模型 id 与是否勾选，行内不再放输入框（MODEL-11）。 */
interface ModelRow {
  upstream: string
  checked: boolean
}

const hasOwn = (record: Record<string, string>, key: string) =>
  Object.prototype.hasOwnProperty.call(record, key)

/**
 * 由已存分组还原拉取列表：`models` 里不在映射表键（模型名）中的才是普通勾选行；
 * 映射表每一项单独回填到映射列表（MODEL-11）。
 */
function rowsFromDraft(draft: GroupDraft | undefined): ModelRow[] {
  const modelMap = draft?.modelMap ?? {}
  return (draft?.models ?? [])
    .filter((model) => !hasOwn(modelMap, model))
    .map((upstream) => ({ upstream, checked: true }))
}

function mapRowsFromDraft(draft: GroupDraft | undefined): ModelMapRow[] {
  return Object.entries(draft?.modelMap ?? {}).map(([name, upstream]) => ({ name, upstream }))
}

function longContextOf(draft: GroupDraft | undefined): 'auto' | '200k' {
  return draft?.longContext === false ? '200k' : 'auto'
}

export function GroupEditor({
  host,
  kind: profileKind,
  profileId,
  profileBaseUrl,
  existing,
  siblingGroups = [],
  onSave,
  onCancel,
}: {
  host: HostConfig
  /** 账号协议，分组未选协议时继承 */
  kind: ProviderKind
  profileId?: string
  profileBaseUrl?: string
  existing?: GroupDraft
  /** 同一账号下已保存的其他分组，可加入备用链。 */
  siblingGroups?: Array<{ id: string; name: string }>
  onSave: (draft: GroupDraft) => void
  onCancel: () => void
}) {
  const [name, setName] = useState(existing?.name ?? '')
  const [kind, setKind] = useState<ProviderKind>(existing?.kind ?? profileKind)
  const [apiKey, setApiKey] = useState('')
  const [keyInput, setKeyInput] = useState('')
  const [baseUrl, setBaseUrl] = useState(existing?.baseUrl ?? '')
  const [showKey, setShowKey] = useState(false)
  // 已有 Key 只显示掩码；点掩码进入输入状态，回车/确认写入草稿，Esc 或点到外面放弃。
  // 未修改 Key 时保存不会回传 apiKey，服务端保留原值（反馈10#05 / R39，MODEL-15）。
  const [editingKey, setEditingKey] = useState(!existing)
  const keyMask = existing?.apiKeyMasked?.trim()
  // 没有可显示的 Key（既无掩码，也不沿用账号 Key）时始终是输入状态，避免只剩一个空的可点击框。
  const hasKey = !!(apiKey || keyMask || existing?.inheritedKey)
  const draftMask = (key: string) =>
    key.length <= 8 ? '****' : `${key.slice(0, 4)}****${key.slice(-4)}`
  const shownMask = apiKey
    ? draftMask(apiKey)
    : existing?.inheritedKey && !keyMask
      ? '沿用账号 Key'
      : keyMask || ''
  const [rows, setRows] = useState<ModelRow[]>(() => rowsFromDraft(existing))
  /** 独立的模型映射列表：上游 id → 模型名（MODEL-11）。 */
  const [mapRows, setMapRows] = useState<ModelMapRow[]>(() => mapRowsFromDraft(existing))
  /** 用户手动改过勾选：再次拉取时保留这些选择，只对新增模型应用「最新一代」规则。 */
  const [selectionTouched, setSelectionTouched] = useState(false)
  /** 默认模型记的是模型名（含映射名，MODEL-10/12）。 */
  const [defaultModel, setDefaultModel] = useState(existing?.defaultModel ?? '')
  const [query, setQuery] = useState('')
  const [manualInput, setManualInput] = useState('')
  const [fetching, setFetching] = useState(false)
  const [fetchError, setFetchError] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [fallbackIds, setFallbackIds] = useState<string[]>(existing?.fallbackGroupIds ?? [])
  const [multiplier, setMultiplier] = useState(String(existing?.multiplier ?? 1))
  const [price, setPrice] = useState<PriceMap>(existing?.price ?? {})
  /** 分组的模型能力覆盖：单次输出上限（MODEL-18）与上下文长度（MODEL-24）。 */
  const [caps, setCaps] = useState<Record<string, ModelCapabilities>>(existing?.modelCapabilities ?? {})
  /** 已选模型继承的输出上限与上下文长度，用作输入框占位符；表里没有的模型不在其中。 */
  const [inheritedLimits, setInheritedLimits] = useState<Record<string, number>>({})
  const [officialContexts, setOfficialContexts] = useState<Record<string, number>>({})
  /** 占位符要显示的就是生效的值：能力接口返回之前不渲染这两列，避免先闪一个「未知」（MODEL-19）。 */
  const [limitsSettled, setLimitsSettled] = useState(false)
  const [longContext, setLongContext] = useState<'auto' | '200k'>(
    longContextOf(existing),
  )

  // 账号数据在编辑期间变化时，只把用户没改过的字段换成新值；改过的字段保留草稿。
  const draftSignature = JSON.stringify(existing ?? null)
  const lastDraft = useRef(existing)
  useEffect(() => {
    const prev = lastDraft.current
    lastDraft.current = existing
    if (!existing) return
    if (JSON.stringify(prev ?? null) === draftSignature) return
    const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
    if (same(name, prev?.name ?? '')) setName(existing.name)
    if (same(kind, prev?.kind ?? profileKind)) setKind(existing.kind)
    if (same(baseUrl, prev?.baseUrl ?? '')) setBaseUrl(existing.baseUrl)
    if (same(rows, rowsFromDraft(prev))) setRows(rowsFromDraft(existing))
    if (same(mapRows, mapRowsFromDraft(prev))) setMapRows(mapRowsFromDraft(existing))
    if (same(defaultModel, prev?.defaultModel ?? '')) setDefaultModel(existing.defaultModel)
    if (same(fallbackIds, prev?.fallbackGroupIds ?? [])) {
      setFallbackIds(existing.fallbackGroupIds ?? [])
    }
    if (same(multiplier, String(prev?.multiplier ?? 1))) {
      setMultiplier(String(existing.multiplier ?? 1))
    }
    if (same(price, prev?.price ?? {})) setPrice(structuredClone(existing.price ?? {}))
    if (same(longContext, longContextOf(prev))) setLongContext(longContextOf(existing))
    setCaps((current) => {
      const next = structuredClone(existing.modelCapabilities ?? {})
      const models = new Set([
        ...Object.keys(current),
        ...Object.keys(prev?.modelCapabilities ?? {}),
      ])
      for (const model of models) {
        if (same(current[model], prev?.modelCapabilities?.[model])) continue
        const item = current[model]
        if (item) next[model] = item
        else delete next[model]
      }
      return next
    })
    // 只在服务端草稿内容变化时合并，避免用户正在输入时被其它重渲染覆盖。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftSignature])

  const enterKeyEdit = () => {
    setEditingKey(true)
    setKeyInput('')
    setShowKey(false)
  }

  const cancelKeyEdit = () => {
    setEditingKey(false)
    setKeyInput('')
    setShowKey(false)
  }

  const commitKeyEdit = () => {
    const next = keyInput.trim()
    if (!next) return
    setApiKey(next)
    setEditingKey(false)
    setKeyInput('')
    setShowKey(false)
  }

  /** 填完整的映射项：两边都填了才生效，留空/未填完整的项保存时忽略。 */
  const completeMap = useMemo(
    () =>
      mapRows
        .map((row) => ({ upstream: row.upstream.trim(), name: row.name.trim() }))
        .filter((row) => row.upstream && row.name),
    [mapRows],
  )
  const mappedUpstreams = useMemo(
    () => new Set(completeMap.map((row) => row.upstream)),
    [completeMap],
  )

  /**
   * 分组 `models`（也就是界面、价格、默认模型读到的名字集合，MODEL-12）：
   * 勾选的上游 id 原样 + 映射项的模型名；被映射的上游 id 不再以自身名字出现。
   */
  const selectedNames = useMemo(() => {
    const names: string[] = []
    for (const row of rows) {
      if (!row.checked || mappedUpstreams.has(row.upstream)) continue
      if (!names.includes(row.upstream)) names.push(row.upstream)
    }
    for (const row of completeMap) if (!names.includes(row.name)) names.push(row.name)
    return names
  }, [rows, mappedUpstreams, completeMap])

  const defaultName = selectedNames.includes(defaultModel)
    ? defaultModel
    : (selectedNames[0] ?? '')

  // 已选模型继承的输出上限与上下文长度（留空时显示为占位符）；只在模型集合或分组变化时重拉。
  // 输出上限是不含分组设置时生效的值：官方模型表的值，或官方没有公布时的全局默认值（MODEL-19）。
  const selectedSignature = selectedNames.join('\u0000')
  useEffect(() => {
    if (!profileId || !selectedSignature) {
      setInheritedLimits({})
      setOfficialContexts({})
      setLimitsSettled(true)
      return
    }
    let cancelled = false
    setLimitsSettled(false)
    void Promise.all(
      selectedSignature.split('\u0000').map(async (name) => {
        try {
          const info = await api.modelCapabilities(host, profileId, existing?.id, name)
          return [name, info] as const
        } catch {
          return null
        }
      }),
    ).then((rows) => {
      if (cancelled) return
      const limits: Record<string, number> = {}
      const contexts: Record<string, number> = {}
      for (const row of rows) {
        if (!row) continue
        const [name, info] = row
        if (info.inheritedMaxOutputTokens !== undefined) limits[name] = info.inheritedMaxOutputTokens
        if (info.inheritedContextWindow !== undefined) contexts[name] = info.inheritedContextWindow
      }
      setInheritedLimits(limits)
      setOfficialContexts(contexts)
      setLimitsSettled(true)
    })
    return () => {
      cancelled = true
    }
  }, [host, profileId, existing?.id, selectedSignature])

  /** 写入/清除某个模型的输出上限或上下文长度；留空 = 不覆盖。 */
  const setCapabilityNumber = (model: string, field: 'maxOutputTokens' | 'contextWindow', raw: string) => {
    const n = raw.trim() === '' ? undefined : Number(raw)
    setCaps((prev) => {
      const next = { ...prev }
      const item = { ...(next[model] ?? {}) }
      if (n !== undefined && Number.isInteger(n) && n > 0) item[field] = n
      else delete item[field]
      if (Object.keys(item).length) next[model] = item
      else delete next[model]
      return next
    })
  }

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return rows
    return rows.filter((row) => row.upstream.toLowerCase().includes(q))
  }, [rows, query])

  const toggleModel = (upstream: string) => {
    setSelectionTouched(true)
    setRows((prev) =>
      prev.map((row) => (row.upstream === upstream ? { ...row, checked: !row.checked } : row)),
    )
  }

  const fetchModels = async () => {
    if (fetching) return
    const typed = apiKey.trim()
    const canUseStoredKey = !typed && !!profileId && (!!existing?.id || !!existing?.inheritedKey)
    if (!typed && !canUseStoredKey) {
      setFetchError('先填写这个分组的 Key，再获取模型。')
      return
    }
    setFetching(true)
    setFetchError(null)
    try {
      const targetBase =
        baseUrl.trim() ||
        (kind !== profileKind
          ? inferGroupBaseUrl(profileBaseUrl, kind)
          : profileBaseUrl) ||
        undefined
      const res = await api.listModels(host, {
        kind,
        baseUrl: targetBase,
        ...(typed
          ? { apiKey: typed }
          : {
              profileId: profileId!,
              ...(existing?.id ? { groupId: existing.id } : {}),
            }),
      })
      if (!res.ok) throw new Error(res.error || '无法获取模型列表')
      const fetched = (res.models ?? [])
        .slice()
        .sort((a, b) => (a.displayName ?? a.id).localeCompare(b.displayName ?? b.id, 'zh-Hans-CN'))
        .map((m) => m.id)
      if (fetched.length === 0) {
        setFetchError('服务商没有返回可用模型，可以手动输入模型 ID。')
        return
      }
      // 拉下来的每一项一行（只有勾选 + 上游 id）；已存行按上游 id 合并，随后按
      // 「每个系列最新一代」勾选，用户手动改过勾选后只对新出现的模型应用规则。
      // 映射项是独立的，不受重新拉取影响（MODEL-11）。
      const fetchedSet = new Set(fetched)
      setRows((prev) => {
        const fresh = selectionTouched ? fetched.filter((id) => !prev.some((row) => row.upstream === id)) : fetched
        const latest = new Set(selectLatestModels(fresh))
        const merged = fetched.map((upstream) => {
          const old = prev.find((row) => row.upstream === upstream)
          const checked = old && selectionTouched ? old.checked : latest.has(upstream)
          return { upstream, checked }
        })
        // 这次没拉到的已存行保留，避免重新拉取丢掉已勾选的模型。
        for (const row of prev) if (!fetchedSet.has(row.upstream)) merged.push(row)
        return merged
      })
    } catch (err) {
      setFetchError(
        err instanceof Error && err.message ? err.message : '无法获取模型列表，请检查 Key 与 Base URL。',
      )
    } finally {
      setFetching(false)
    }
  }

  const addManual = () => {
    const id = manualInput.trim()
    if (!id) return
    setSelectionTouched(true)
    setRows((prev) =>
      prev.some((row) => row.upstream === id)
        ? prev.map((row) => (row.upstream === id ? { ...row, checked: true } : row))
        : [...prev, { upstream: id, checked: true }],
    )
    setManualInput('')
  }

  const save = () => {
    if (!name.trim()) {
      setError('请填写分组名称')
      return
    }
    if (!existing?.id && !existing?.inheritedKey && !apiKey.trim()) {
      setError('新分组需要填写 Key')
      return
    }
    if (selectedNames.length === 0) {
      setError('至少选择一个模型')
      return
    }
    // 分组 `models` = 勾选的上游 id ∪ 映射项的模型名；被映射的上游 id 不再以自身名字出现。
    // 模型名必须唯一对应一个上游 id，否则报冲突（不静默丢模型）。
    const owners = new Map<string, string>()
    const claim = (name: string, upstream: string) => {
      const other = owners.get(name)
      if (other !== undefined && other !== upstream) {
        setError(`「${name}」同时对应 ${other} 和 ${upstream}，请改成不同的模型名`)
        return false
      }
      owners.set(name, upstream)
      return true
    }
    const modelMap: Record<string, string> = {}
    for (const row of rows) {
      if (!row.checked || mappedUpstreams.has(row.upstream)) continue
      if (!claim(row.upstream, row.upstream)) return
    }
    for (const row of completeMap) {
      if (!claim(row.name, row.upstream)) return
      modelMap[row.name] = row.upstream
    }
    onSave({
      id: existing?.id,
      name: name.trim(),
      kind,
      apiKey: apiKey.trim(),
      apiKeyMasked: existing?.apiKeyMasked,
      inheritedKey: existing?.inheritedKey,
      baseUrl: baseUrl.trim(),
      models: selectedNames,
      defaultModel: defaultName,
      ...(Number.isFinite(Number(multiplier)) ? { multiplier: Number(multiplier) } : {}),
      ...(Object.keys(price).length ? { price } : {}),
      ...(Object.keys(caps).length ? { modelCapabilities: caps } : {}),
      modelMap,
      ...(longContext === 'auto' ? {} : { longContext: false }),
      ...(fallbackIds.length
        ? { fallbackGroupIds: fallbackIds.filter((id) => id !== existing?.id) }
        : {}),
    })
  }

  return (
    <div data-group-editor="" className="rounded-xl border border-border-strong/60 bg-bg/40 p-3">
      <div className="mb-2 flex items-center gap-1.5">
        <Layers size={13} className="text-text-soft" />
        <span className="text-[13px] font-medium">
          {existing ? `编辑分组「${existing.name}」` : '添加分组'}
        </span>
      </div>
      <div className="grid gap-2 sm:grid-cols-3">
        <SettingRow label="分组名称" stacked wide>
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="例如：官方渠道 / 低价渠道"
            className={inputCls}
          />
        </SettingRow>
        <SettingRow label="协议类型" stacked wide>
          <MenuSelect
            value={kind}
            onChange={(next) => setKind(next as ProviderKind)}
            aria-label="分组协议类型"
            options={Object.entries(GROUP_KIND_LABELS).map(([value, label]) => ({
              value,
              label,
            }))}
          />
        </SettingRow>
        <SettingRow label="分组 Key" stacked wide>
          {hasKey && !editingKey ? (
            <button
              data-raw-button
              type="button"
              onClick={enterKeyEdit}
              data-group-key-mask=""
              className="flex h-8 w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-lg border border-border bg-surface px-2.5 text-left transition-colors hover:border-border-strong hover:bg-[var(--t-bg-hover)]"
            >
              <span className="min-w-0 flex-1 truncate font-mono text-[13px] text-text-soft">
                {shownMask}
              </span>
            </button>
          ) : (
            <div
              className="relative"
              onBlur={(e) => {
                if (!existing) return
                if (!nodeContains(e.currentTarget, e.relatedTarget)) cancelKeyEdit()
              }}
            >
              <input
                value={existing ? keyInput : apiKey}
                onChange={(e) =>
                  existing ? setKeyInput(e.target.value) : setApiKey(e.target.value)
                }
                onKeyDown={(e) => {
                  if (!existing) return
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    commitKeyEdit()
                  }
                  if (e.key === 'Escape') {
                    e.preventDefault()
                    e.stopPropagation()
                    cancelKeyEdit()
                  }
                }}
                type={showKey ? 'text' : 'password'}
                placeholder={existing ? '粘贴新的 Key' : 'sk-…'}
                spellCheck={false}
                autoComplete="off"
                autoFocus={!!existing}
                className={cn(inputCls, 'pr-16 font-mono text-[13px]')}
              />
              <span className="absolute right-1 top-1/2 flex -translate-y-1/2 items-center gap-0.5">
                {existing && (
                  <IconButton
                    size="sm"
                    onClick={commitKeyEdit}
                    label="确认 Key"
                    disabled={!keyInput.trim()}
                    className="size-7 [&_svg]:size-[13px]"
                  >
                    <Check size={13} />
                  </IconButton>
                )}
                <IconButton
                  size="sm"
                  onClick={() => setShowKey((v) => !v)}
                  label={showKey ? '隐藏 Key' : '显示 Key'}
                  className="size-7 [&_svg]:size-[13px]"
                >
                  {showKey ? <EyeOff size={13} /> : <Eye size={13} />}
                </IconButton>
              </span>
            </div>
          )}
        </SettingRow>
      </div>
      <div className="mt-2">
        <SettingRow
          label="Base URL（可选，缺省沿用账号）"
          stacked
          wide
          hint={kind === 'anthropic'
            ? 'Anthropic 协议会自动拼接 /v1/messages；填完整端点也可以。'
            : 'OpenAI 系协议会自动拼接 /chat/completions。'}
        >
        <input
          value={baseUrl}
          onChange={(e) => setBaseUrl(e.target.value)}
          placeholder={profileBaseUrl || groupBaseUrlPlaceholder(kind)}
          spellCheck={false}
          className={cn(inputCls, 'font-mono text-[13px]')}
        />
        </SettingRow>
      </div>

      <div className="mt-2 grid gap-2 sm:grid-cols-3">
        <SettingRow
          label="价格倍率"
          stacked
          wide
          hint="默认 1.0；实际价 = 官方价 × 分组倍率，如 0.8。倍率只属于分组。"
        >
          <input
            id={`group-multiplier-${existing?.id ?? 'new'}`}
            type="number"
            min={0}
            step={0.1}
            value={multiplier}
            onChange={(e) => setMultiplier(e.target.value)}
            className={cn(inputCls, 'w-28 font-mono')}
          />
        </SettingRow>
        <SettingRow
          label="新会话上下文"
          stacked
          wide
          hint="只影响压缩阈值与上下文卡分母；「跟随模型」按模型的上下文长度。"
        >
          <MenuSelect
            value={longContext}
            onChange={(next) => setLongContext(next as 'auto' | '200k')}
            aria-label="新会话上下文"
            size="sm"
            options={[
              { value: 'auto', label: '跟随模型' },
              { value: '200k', label: '只用 200K' },
            ]}
            wrapperClassName="w-28"
          />
        </SettingRow>
      </div>

      <div data-setting-id="profiles.prices">
        <PriceOverrides models={selectedNames} price={price} onChange={setPrice} />
      </div>

      {selectedNames.length > 0 && limitsSettled && (
        <div className="mt-3 rounded-lg border border-border bg-bg/40 px-2.5 py-2">
          <div className="flex items-center gap-1.5">
            <span className="min-w-0 flex-1 text-[13px] font-medium text-text-soft">模型</span>
            <span className="w-20 text-right text-[13px] font-medium text-text-soft">输出上限</span>
            <span className="w-20 text-right text-[13px] font-medium text-text-soft">上下文长度</span>
          </div>
          <div className="mt-1.5 space-y-1">
            {selectedNames.map((model) => {
              const value = caps[model]?.maxOutputTokens
              const inherited = inheritedLimits[model]
              const context = caps[model]?.contextWindow
              const officialContext = officialContexts[model]
              return (
                <div key={model} className="flex items-center gap-1.5">
                  <span
                    className="min-w-0 flex-1 truncate font-mono text-[13px] text-text-soft"
                    data-tip={model}
                  >
                    {model}
                  </span>
                  <input
                    type="number"
                    min={1}
                    step={1}
                    value={value ?? ''}
                    onChange={(e) => setCapabilityNumber(model, 'maxOutputTokens', e.target.value)}
                    aria-label={`${model} 的输出上限`}
                    placeholder={inherited !== undefined ? formatTokens(inherited) : '未知'}
                    className="h-6 w-20 rounded border border-border bg-surface px-1 text-right font-mono text-[13px] outline-none focus:border-border-strong"
                  />
                  <input
                    type="number"
                    min={1}
                    step={1}
                    value={context ?? ''}
                    onChange={(e) => setCapabilityNumber(model, 'contextWindow', e.target.value)}
                    aria-label={`${model} 的上下文长度`}
                    placeholder={officialContext !== undefined ? formatTokens(officialContext) : '未知'}
                    className="h-6 w-20 rounded border border-border bg-surface px-1 text-right font-mono text-[13px] outline-none focus:border-border-strong"
                  />
                </div>
              )
            })}
          </div>
        </div>
      )}

      <div className="mt-2">
        <SettingRow label="备用分组（额度将尽时按顺序交接）" stacked wide>
        {fallbackIds.length > 0 ? (
          <div className="space-y-1">
            {fallbackIds.map((id, index) => {
              const name = siblingGroups.find((item) => item.id === id)?.name ?? id
              return (
                <div
                  key={id}
                  className="flex items-center gap-1.5 rounded-md border border-border bg-bg/40 px-2 py-1"
                >
                  <span className="w-4 shrink-0 text-center font-mono text-[12px] text-muted">
                    {index + 1}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-[13px] text-text-soft">{name}</span>
                  <IconButton
                    size="sm"
                    label={`上移备用分组 ${name}`}
                    className="size-6 [&_svg]:size-[11px]"
                    disabled={index === 0}
                    onClick={() =>
                      setFallbackIds((prev) => {
                        const next = [...prev]
                        ;[next[index - 1], next[index]] = [next[index]!, next[index - 1]!]
                        return next
                      })
                    }
                  >
                    <ArrowUp size={11} />
                  </IconButton>
                  <IconButton
                    size="sm"
                    label={`下移备用分组 ${name}`}
                    className="size-6 [&_svg]:size-[11px]"
                    disabled={index === fallbackIds.length - 1}
                    onClick={() =>
                      setFallbackIds((prev) => {
                        const next = [...prev]
                        ;[next[index], next[index + 1]] = [next[index + 1]!, next[index]!]
                        return next
                      })
                    }
                  >
                    <ArrowDown size={11} />
                  </IconButton>
                  <IconButton
                    size="sm"
                    variant="danger-ghost"
                    label={`移除备用分组 ${name}`}
                    className="size-6 [&_svg]:size-[11px]"
                    onClick={() => setFallbackIds((prev) => prev.filter((item) => item !== id))}
                  >
                    <X size={11} />
                  </IconButton>
                </div>
              )
            })}
          </div>
        ) : (
          <p className="text-[12px] leading-4 text-muted">未配置；额度将尽时按设置里的默认策略处理。</p>
        )}
        {siblingGroups.filter((item) => item.id !== existing?.id && !fallbackIds.includes(item.id)).length > 0 && (
          <div className="mt-1.5">
            <MenuSelect
              value=""
              onChange={(id) => {
                if (id) setFallbackIds((prev) => (prev.includes(id) ? prev : [...prev, id]))
              }}
              aria-label="添加备用分组"
              size="sm"
              options={[
                { value: '', label: '添加备用分组…' },
                ...siblingGroups
                  .filter((item) => item.id !== existing?.id && !fallbackIds.includes(item.id))
                  .map((item) => ({ value: item.id, label: item.name })),
              ]}
            />
          </div>
        )}
        </SettingRow>
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        <Button onClick={() => void fetchModels()} disabled={fetching}>
          {fetching ? <Spinner size={12} /> : <RefreshCw size={12} />}
          自动拉取模型
        </Button>
      </div>
      {fetchError && (
        <p className="mt-1.5 flex items-start gap-1 text-[13px] leading-4 text-danger">
          <TriangleAlert size={11} className="mt-0.5 shrink-0" /> {fetchError}
        </p>
      )}

      {rows.length > 0 && (
        <>
          <div className="relative mt-2">
            <Search
              size={11}
              className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-muted"
            />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索模型"
              className="h-7 w-full rounded-md border border-border bg-bg pl-6 pr-2 text-[13px] outline-none focus:border-border-strong"
            />
          </div>
          <div className="mt-1.5 max-h-[150px] overflow-y-auto rounded-lg border border-border bg-bg/30 p-1">
            {filtered.map((row) => {
              const checked = row.checked
              return (
                <label
                  key={row.upstream}
                  // relative：sr-only 复选框没有定位偏移，包含块取最近的定位祖先。不在这里定位时
                  // 它落到弹层面板（动画的 transform 让它成为包含块）下方很远，点行时浏览器
                  // 聚焦它会滚动内容区与面板（反馈1201#01）。
                  className="relative flex cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 transition-colors hover:bg-[var(--t-bg-hover)]"
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleModel(row.upstream)}
                    className="sr-only"
                  />
                  <span
                    className={cn(
                      'flex size-3.5 shrink-0 items-center justify-center rounded border transition-colors',
                      checked
                        ? 'border-[var(--t-text)] bg-[var(--t-text)] text-[var(--t-bg)]'
                        : 'border-border-strong bg-surface',
                    )}
                  >
                    {checked && <Check size={9} strokeWidth={3} />}
                  </span>
                  <span className="min-w-0 flex-1 truncate font-mono text-[13px] text-text-soft">
                    {row.upstream}
                  </span>
                  {checked && row.upstream === defaultName && (
                    <span className="shrink-0 rounded bg-[var(--t-bg-active)] px-1 text-[12px] text-text-secondary">默认</span>
                  )}
                </label>
              )
            })}
            {filtered.length === 0 && (
              <p className="px-2 py-3 text-center text-[13px] text-muted">没有匹配的模型</p>
            )}
          </div>
        </>
      )}

      <div className="mt-1.5 flex gap-1.5">
        <input
          value={manualInput}
          onChange={(e) => setManualInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              addManual()
            }
          }}
          placeholder="手动添加模型 ID"
          spellCheck={false}
          className={cn(inputCls, 'h-7 font-mono text-[13px]')}
        />
        <button data-raw-button
          onClick={addManual}
          disabled={!manualInput.trim()}
          className="h-7 shrink-0 rounded-md border border-border px-2 text-[13px] text-text-soft transition-colors hover:bg-[var(--t-bg-hover)] disabled:opacity-50"
        >
          添加
        </button>
      </div>

      <ModelMapList
        candidates={rows.map((row) => row.upstream)}
        rows={mapRows}
        onChange={setMapRows}
      />

      {selectedNames.length > 0 && (
        <div className="mt-2 flex items-center gap-2">
          <span className="text-[13px] text-muted">已选 {selectedNames.length} 个</span>
          <span className="flex-1" />
          <span className="text-[13px] text-muted">默认</span>
          <MenuSelect
            value={defaultName}
            onChange={setDefaultModel}
            aria-label="默认模型"
            size="sm"
            options={selectedNames.map((name) => ({ value: name, label: name }))}
            wrapperClassName="w-auto max-w-[200px]"
            className="font-mono text-[13px]"
          />
        </div>
      )}

      {error && (
        <p className="mt-1.5 flex items-start gap-1 text-[13px] text-danger">
          <TriangleAlert size={11} className="mt-0.5 shrink-0" /> {error}
        </p>
      )}

      <div className="mt-2.5 flex justify-end gap-1.5">
        <Button variant="ghost" onClick={onCancel}>
          取消
        </Button>
        <Button variant="primary" onClick={save}>
          保存分组
        </Button>
      </div>
    </div>
  )
}
