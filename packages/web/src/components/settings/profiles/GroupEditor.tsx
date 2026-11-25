import { useMemo, useState } from 'react'
import type { ProviderKind } from '@tandem/protocol'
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
import { selectLatestModels } from '../../../lib/modelSelection'
import type { HostConfig } from '../../../lib/types'
import { Button, IconButton } from '../../ui/Button'
import { MenuSelect } from '../../ui/Menu'
import { PriceOverrides } from './PriceOverrides'
import {
  GROUP_KIND_LABELS,
  type GroupDraft,
  type PriceMap,
  groupBaseUrlPlaceholder,
  inferGroupBaseUrl,
  inputCls,
  labelCls,
} from './shared'

/** 拉取列表的一行：上游模型 id，以及它在界面里显示的名字（留空就是上游 id 本身）。 */
interface ModelRow {
  upstream: string
  name: string
  checked: boolean
}

const rowNameCls =
  'h-6 w-[150px] shrink-0 rounded-md border border-border bg-surface px-1.5 font-mono text-[12px] text-text outline-none transition-colors placeholder:text-muted focus:border-border-strong'

/** 界面与分组 `models` 里用的名字：填了就用填的，没填就是上游 id（MODEL-9/11）。 */
const nameOf = (row: ModelRow) => row.name.trim() || row.upstream

/** 由已存分组还原行：每个已存模型名 n 对应上游 `modelMap[n] ?? n`；一个上游 id 只留一行。 */
function rowsFromDraft(draft: GroupDraft | undefined): ModelRow[] {
  const modelMap = draft?.modelMap ?? {}
  const rows: ModelRow[] = []
  for (const model of draft?.models ?? []) {
    const upstream = modelMap[model] ?? model
    if (rows.some((row) => row.upstream === upstream)) continue
    rows.push({ upstream, name: model === upstream ? '' : model, checked: true })
  }
  return rows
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
  const [baseUrl, setBaseUrl] = useState(existing?.baseUrl ?? '')
  const [showKey, setShowKey] = useState(false)
  // 已有 Key 时不渲染明文输入框，只显示掩码；点「更换 Key」才进入输入状态。
  // 未修改 Key 时保存不会回传 apiKey，服务端保留原值（反馈10#05 / R39）。
  const [editingKey, setEditingKey] = useState(!existing)
  const maskedKey = existing?.apiKeyMasked?.trim()
  const keyLast4 = maskedKey?.match(/([^*\s]{4})$/)?.[1]
  const [rows, setRows] = useState<ModelRow[]>(() => rowsFromDraft(existing))
  /** 用户手动改过勾选：再次拉取时保留这些选择，只对新增模型应用「最新一代」规则。 */
  const [selectionTouched, setSelectionTouched] = useState(false)
  /** 默认模型记的上游 id；显示时换成这一行的名字。 */
  const [defaultUpstream, setDefaultUpstream] = useState(() => {
    const target = existing?.defaultModel ?? existing?.models?.[0] ?? ''
    return target ? existing?.modelMap?.[target] ?? target : ''
  })
  const [query, setQuery] = useState('')
  const [manualInput, setManualInput] = useState('')
  const [fetching, setFetching] = useState(false)
  const [fetchError, setFetchError] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [fallbackIds, setFallbackIds] = useState<string[]>(existing?.fallbackGroupIds ?? [])
  const [multiplier, setMultiplier] = useState(String(existing?.multiplier ?? 1))
  const [price, setPrice] = useState<PriceMap>(existing?.price ?? {})
  const [longContext, setLongContext] = useState<'auto' | '1m' | '200k'>(
    existing?.longContext === undefined ? 'auto' : existing.longContext ? '1m' : '200k',
  )

  /** 勾选的行形成的模型名；价格、默认模型、保存都用它（MODEL-12）。 */
  const selectedNames = useMemo(() => {
    const names: string[] = []
    for (const row of rows) {
      if (!row.checked) continue
      const name = nameOf(row)
      if (!names.includes(name)) names.push(name)
    }
    return names
  }, [rows])

  const defaultName = useMemo(() => {
    const row = rows.find((item) => item.checked && item.upstream === defaultUpstream)
    return row ? nameOf(row) : selectedNames[0] ?? ''
  }, [rows, defaultUpstream, selectedNames])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return rows
    return rows.filter(
      (row) => row.upstream.toLowerCase().includes(q) || row.name.toLowerCase().includes(q),
    )
  }, [rows, query])

  const toggleModel = (upstream: string) => {
    setSelectionTouched(true)
    setRows((prev) =>
      prev.map((row) => (row.upstream === upstream ? { ...row, checked: !row.checked } : row)),
    )
  }

  const renameModel = (upstream: string, name: string) => {
    setRows((prev) => prev.map((row) => (row.upstream === upstream ? { ...row, name } : row)))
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
      // 拉下来的每一项一行：已存行按上游 id 合并，保留填的名字；填过名字的行保留勾选，
      // 其余按「每个系列最新一代」勾选，用户手动改过勾选后只对新出现的模型应用规则。
      const fetchedSet = new Set(fetched)
      setRows((prev) => {
        const fresh = selectionTouched ? fetched.filter((id) => !prev.some((row) => row.upstream === id)) : fetched
        const latest = new Set(selectLatestModels(fresh))
        const merged = fetched.map((upstream) => {
          const old = prev.find((row) => row.upstream === upstream)
          // 填过对应名字的行是用户明确的选择：重新拉取不改它的勾选；其余按「每个系列最新一代」收敛。
          const keep = !!old && (selectionTouched || old.name.trim() !== '')
          const checked = keep ? old.checked : latest.has(upstream)
          return { upstream, name: old?.name ?? '', checked }
        })
        // 这次没拉到的已存行保留，避免重新拉取丢掉已写的映射。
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
        : [...prev, { upstream: id, name: '', checked: true }],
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
    // 勾选的上游模型进入分组：models 放名字，modelMap 只在名字与上游 id 不同时写入。
    const modelMap: Record<string, string> = {}
    const owners = new Map<string, string>()
    for (const row of rows) {
      if (!row.checked) continue
      const name = nameOf(row)
      const other = owners.get(name)
      if (other !== undefined && other !== row.upstream) {
        setError(`「${name}」同时对应 ${other} 和 ${row.upstream}，请改成不同的模型名`)
        return
      }
      owners.set(name, row.upstream)
      if (name !== row.upstream) modelMap[name] = row.upstream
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
      ...(Object.keys(modelMap).length ? { modelMap } : {}),
      ...(longContext === 'auto' ? {} : { longContext: longContext === '1m' }),
      ...(fallbackIds.length
        ? { fallbackGroupIds: fallbackIds.filter((id) => id !== existing?.id) }
        : {}),
    })
  }

  return (
    <div className="rounded-xl border border-border-strong/60 bg-bg/40 p-3">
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
          {existing && !editingKey ? (
            <div className="flex h-8 items-center gap-1.5 rounded-lg border border-border bg-surface px-2.5">
              <span className="min-w-0 flex-1 truncate font-mono text-[13px] text-text-soft">
                {existing.inheritedKey && !maskedKey
                  ? '沿用账号 Key'
                  : `已保存 · ••••${keyLast4 ?? '••••'}`}
              </span>
              <button data-raw-button
                type="button"
                onClick={() => {
                  setEditingKey(true)
                  setApiKey('')
                }}
                className="shrink-0 rounded px-1 text-[12px] text-muted transition-colors hover:bg-[var(--t-bg-hover)] hover:text-text"
              >
                更换 Key
              </button>
            </div>
          ) : (
            <div className="relative">
              <input
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                type={showKey ? 'text' : 'password'}
                placeholder={existing ? '粘贴新的 Key' : 'sk-…'}
                spellCheck={false}
                autoComplete="off"
                className={cn(inputCls, 'pr-9 font-mono text-[13px]')}
              />
              <span className="absolute right-1 top-1/2 flex -translate-y-1/2 items-center gap-0.5">
                {existing && (
                  <button data-raw-button
                    type="button"
                    onClick={() => {
                      setEditingKey(false)
                      setApiKey('')
                      setShowKey(false)
                    }}
                    className="rounded px-1 text-[12px] text-muted transition-colors hover:bg-[var(--t-bg-hover)] hover:text-text"
                  >
                    取消
                  </button>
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
          hint="只影响压缩阈值与上下文卡分母；「跟随模型」按型号能力（原生 1M 默认 1M）。"
        >
          <MenuSelect
            value={longContext}
            onChange={(next) => setLongContext(next as 'auto' | '1m' | '200k')}
            aria-label="新会话上下文"
            size="sm"
            options={[
              { value: 'auto', label: '跟随模型' },
              { value: '1m', label: '1M' },
              { value: '200k', label: '200K' },
            ]}
            wrapperClassName="w-28"
          />
        </SettingRow>
      </div>

      <div data-setting-id="profiles.prices">
        <PriceOverrides models={selectedNames} price={price} onChange={setPrice} />
      </div>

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
        {existing && (
          <span className="text-[13px] text-muted">留空 Key 时使用已保存的 Key</span>
        )}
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
          <p className="mt-1 text-[12px] leading-4 text-muted">
            每行是上游模型 id；填上「对应的模型名」后，界面与模型菜单只显示这个名字，发请求时才换回上游 id。
          </p>
          <div className="mt-1.5 max-h-[150px] overflow-y-auto rounded-lg border border-border bg-bg/30 p-1">
            {filtered.map((row) => {
              const checked = row.checked
              return (
                <label
                  key={row.upstream}
                  className="flex cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 transition-colors hover:bg-[var(--t-bg-hover)]"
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
                  {checked && row.upstream === defaultUpstream && (
                    <span className="shrink-0 rounded bg-[var(--t-bg-active)] px-1 text-[12px] text-text-secondary">默认</span>
                  )}
                  <input
                    value={row.name}
                    onChange={(e) => renameModel(row.upstream, e.target.value)}
                    placeholder="对应的模型名（可空）"
                    spellCheck={false}
                    aria-label={`${row.upstream} 对应的模型名`}
                    className={rowNameCls}
                  />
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

      {selectedNames.length > 0 && (
        <div className="mt-2 flex items-center gap-2">
          <span className="text-[13px] text-muted">已选 {selectedNames.length} 个</span>
          <span className="flex-1" />
          <span className="text-[13px] text-muted">默认</span>
          <MenuSelect
            value={defaultName}
            onChange={(next) => {
              const row = rows.find((item) => item.checked && nameOf(item) === next)
              if (row) setDefaultUpstream(row.upstream)
            }}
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
