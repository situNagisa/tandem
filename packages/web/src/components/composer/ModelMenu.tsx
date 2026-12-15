import { useEffect, useMemo, useRef } from 'react'
import type {
  DelegationStrategy,
  LongContextChoice,
  ModelEffortLevel,
  ModelPriceInfo,
  Profile,
  RoutePreference,
} from '@tandem/protocol'
import { ChevronDown, Sparkles } from 'lucide-react'
import { Spinner } from '../ui/Spinner'
import { cn } from '../../lib/cn'
import { effortLabel } from '../../lib/effort'
import { formatTokens } from '../../lib/format'
import { valueSourceLabel, type ModelLimitView, type ModelValueSource } from '../../lib/modelPrices'
import { prettyModel, shortModelName } from '../../lib/modelName'
import { groupName, profileModelGroups } from '../../lib/profileModels'
import { rankRecentModels } from '../../lib/recentModels'
import {
  DELEGATION_META,
  DELEGATION_ORDER,
  ROUTE_BIAS_META,
  ROUTE_BIAS_ORDER,
  delegationLabel,
  routeBiasLabel,
} from '../../lib/routeLabels'
import { Button } from '../ui/Button'
import { Menu } from '../ui/Menu'
import { ModelCascade } from '../ui/ModelCascade'

/** 参考单价：每百万 token 美元；只保留必要的小数位。 */
function priceText(price: ModelPriceInfo): string {
  const fmt = (value: number) => String(Number(value.toFixed(4)))
  const cache =
    price.cacheRead !== undefined && price.cacheRead > 0
      ? ` · 缓存读 $${fmt(price.cacheRead)}`
      : ''
  const write =
    price.cacheWrite !== undefined && price.cacheWrite > 0
      ? ` · 缓存写 $${fmt(price.cacheWrite)}（5m）`
      : ''
  // 倍率只属于分组（MODEL-3）：只展示单价与分组倍率，不展示乘出来的单价。
  const sourceLabel = price.source === 'litellm' ? 'LiteLLM' : price.source === 'custom' ? '自定义' : '官方'
  const group = price.groupMultiplier ?? 1
  if (price.baseInput !== undefined && group !== 1) {
    return `${sourceLabel} $${fmt(price.baseInput)} · 输出 $${fmt(price.baseOutput ?? 0)} / 百万 tok × 分组 ${fmt(group)}`
  }
  // 官方模型表标「参考价」，LiteLLM 标「LiteLLM 参考价」，价格页手填标「自定义」。
  const prefix =
    price.source === 'litellm'
      ? 'LiteLLM 参考价 · '
      : price.source === 'custom'
        ? '自定义 · '
        : '参考价 · '
  return `${prefix}输入 $${fmt(price.input)} · 输出 $${fmt(price.output)} / 百万 tok${cache}${write}`
}

interface ModelPanelProps {
  profiles: Profile[]
  profileId: string
  groupId?: string
  model: string
  autoRoute: boolean
  autoModel?: string
  prices?: Record<string, ModelPriceInfo>
  pricesLoading?: boolean
  effort?: ModelEffortLevel
  efforts: ModelEffortLevel[]
  /** 各档位的显示名（来自选中的预设或上游声明）。 */
  effortLabels?: Partial<Record<ModelEffortLevel, string>>
  /** 未显式选择时显示的默认档位。 */
  defaultEffort?: ModelEffortLevel
  /** 该协议下思考强度是否真的生效的说明（如 OpenAI 兼容中转）。 */
  effortNote?: string
  /** 会话选了 200K 时为 false；缺省或 true 按来源值（MODEL-26）。 */
  longContext?: boolean
  /** 当前模型的上下文长度与来源（MODEL-23）；没有返回时显示「未知」。 */
  contextWindow?: number
  contextWindowSource?: ModelValueSource
  /** 上下文长度超过 200K 时才有：可以选 200K（MODEL-26）。 */
  longContextInfo?: LongContextChoice
  /** 当前模型的单次输出上限与来源（MODEL-19）；没有返回时显示「未知」。 */
  outputLimit?: ModelLimitView
  /** 分工与取向：与模型设置放在同一个菜单里，选择即写入当前会话。 */
  delegation: DelegationStrategy
  routeBias: RoutePreference | undefined
  onDelegationChange: (strategy: DelegationStrategy) => void
  onRouteBiasChange: (bias: RoutePreference) => void
  loading: boolean
  onSelect: (profileId: string, groupId: string | undefined, model: string) => void
  onSelectAuto: () => void
  onLoadPrices?: (profileId: string, groupId: string | undefined) => void
  onEffortChange: (effort: ModelEffortLevel) => void
  onLongContextChange: (longContext: boolean) => void
  onManage: () => void
  /** 单价未知：打开「模型价格」页手填。 */
  onSetupPrice: (model: string, groupId?: string) => void
}

/**
 * 模型菜单的内容：主体（自动/分工 + 模型列表）与底部固定操作区分开渲染。
 * 行只有单行标题；模型 id、单价与说明都走 tooltip（用户第 5 轮反馈 #15/#17）。
 */
function useModelPanel({
  profiles,
  profileId,
  groupId,
  model,
  autoRoute,
  autoModel,
  prices,
  pricesLoading,
  effort,
  efforts,
  effortLabels,
  defaultEffort,
  effortNote,
  longContext,
  contextWindow,
  contextWindowSource,
  longContextInfo,
  outputLimit,
  delegation,
  routeBias,
  onDelegationChange,
  onRouteBiasChange,
  loading,
  onSelect,
  onSelectAuto,
  onLoadPrices,
  onEffortChange,
  onLongContextChange,
  onManage,
  onSetupPrice,
}: ModelPanelProps) {
  const currentProfile = profiles.find((p) => p.id === profileId) ?? profiles[0] ?? null
  const currentGroups = useMemo(
    () => (currentProfile ? profileModelGroups(currentProfile) : []),
    [currentProfile],
  )
  const currentGroup =
    currentGroups.find((group) => (group.groupId ?? undefined) === (groupId ?? undefined)) ??
    currentGroups[0]
  // 未选过或该型号不支持所存档位时，不假装选中某一档：显示模型官方默认。
  const selectedEffort = effort && efforts.includes(effort) ? effort : undefined
  const defaultEffortLabel = defaultEffort ? effortLabel(defaultEffort) : undefined
  // 只有「跟随模型」与「200K」两种；没选过按来源值。
  const effectiveLongContext = longContext !== false

  useEffect(() => {
    // 按会话实际使用的分组取价：没有分组时按账号级（官方价）计费，不能用展示用的首个分组兜底。
    if (currentProfile) onLoadPrices?.(currentProfile.id, groupId)
    // 只在账号/会话分组变化时加载，避免 prices 回调引用变化导致重复请求
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentProfile?.id, groupId])

  // 顶部只放最近使用 / 常用的模型（最多 6 个，可跨账号分组）；第一次使用时回退到当前分组。
  // 每次渲染重新读取 localStorage：记录发生在发送消息时，菜单再次打开要立刻反映。
  const recent = (() => {
    const ranked = rankRecentModels(profiles, 6)
    if (ranked.length > 0) return ranked
    if (!currentProfile || !currentGroup) return []
    return currentGroup.models.map((item) => ({
      profileId: currentProfile.id,
      ...(currentGroup.groupId ? { groupId: currentGroup.groupId } : {}),
      model: item,
      count: 1,
      lastUsedAt: 0,
    }))
  })()

  const currentPick = currentProfile
    ? {
        profileId: currentProfile.id,
        ...(currentGroup?.groupId ? { groupId: currentGroup.groupId } : {}),
        model,
      }
    : undefined

  const isCurrent = (pick: { profileId: string; groupId?: string; model: string }) =>
    !!currentPick &&
    pick.profileId === currentPick.profileId &&
    (pick.groupId ?? '') === (currentPick.groupId ?? '') &&
    pick.model === currentPick.model

  const body = (
    <>
      {loading && profiles.length === 0 && (
        <div className="flex h-[32px] items-center gap-2 px-2 text-[12px] text-muted">
          <Spinner size={13} /> 加载账号…
        </div>
      )}
      {!loading && profiles.length === 0 && (
        <div className="px-2 py-2 text-[12px] leading-5 text-muted">这台主机还没有配置账号。</div>
      )}
      {profiles.length > 0 && (
        <>
          <Menu.Item
            selected={autoRoute}
            textValue="自动"
            icon={<Sparkles size={12} />}
            onSelect={() => onSelectAuto()}
            hint={
              autoModel
                ? `当前 ${prettyModel(autoModel)} · 按本轮难度在「设置 → 自动路由」候选池中选择，失败自动升级`
                : '每轮按难度在「设置 → 自动路由」候选池中选择，失败自动升级、简单任务回落'
            }
          >
            自动
          </Menu.Item>
          <Menu.Separator />
        </>
      )}
      {profiles.length > 0 && recent.length === 0 && (
        <div className="px-2 py-2 text-[12px] leading-5 text-muted">没有可用模型。</div>
      )}
      {recent.map((pick) => {
        const profile = profiles.find((p) => p.id === pick.profileId)
        const groups = profile ? profileModelGroups(profile) : []
        const group = groups.find((item) => (item.groupId ?? '') === (pick.groupId ?? ''))
        const groupLabel = group?.name ?? profile?.name ?? ''
        const friendly = prettyModel(pick.model)
        const current = !autoRoute && isCurrent(pick)
        const price = isCurrent(pick) ? prices?.[pick.model] : undefined
        const limitText =
          current
            ? outputLimit
              ? `输出 ${formatTokens(outputLimit.maxOutputTokens)}（${valueSourceLabel(outputLimit.source)}）`
              : '输出 未知'
            : undefined
        const contextText = current
          ? contextWindow !== undefined
            ? `上下文 ${formatTokens(contextWindow)}（${valueSourceLabel(contextWindowSource ?? 'official')}）`
            : '上下文 未知'
          : undefined
        const baseHint = price
          ? `${pick.model} · ${priceText(price)}`
          : isCurrent(pick) && pricesLoading
            ? `${pick.model} · 单价读取中…`
            : isCurrent(pick)
              ? `${pick.model} · 该型号尚未收录官方价，请到「模型价格」页手填单价`
              : `${pick.model} · ${profile?.name ?? ''}${groupLabel ? ` › ${groupLabel}` : ''}`
        const hint = [baseHint, limitText, contextText].filter(Boolean).join(' · ')
        return (
          <Menu.Item
            key={`${pick.profileId}:${pick.groupId ?? ''}:${pick.model}`}
            selected={current}
            textValue={`${friendly} ${groupLabel}`}
            hint={hint}
            onSelect={() => onSelect(pick.profileId, pick.groupId, pick.model)}
            trailing={
              isCurrent(pick) && !price && !pricesLoading ? (
                <button data-raw-button
                  type="button"
                  tabIndex={-1}
                  aria-label={`到「模型价格」页为 ${pick.model} 手填单价`}
                  onPointerDown={(e) => e.stopPropagation()}
                  onPointerUp={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.preventDefault()
                    e.stopPropagation()
                    onSetupPrice(pick.model, pick.groupId)
                  }}
                  className="pointer-events-none rounded px-0.5 text-[12px] text-muted opacity-0 outline-none transition-opacity duration-[120ms] hover:text-text group-hover/row:pointer-events-auto group-hover/row:opacity-100 focus-visible:pointer-events-auto focus-visible:opacity-100"
                >
                  去设置
                </button>
              ) : undefined
            }
          >
            {friendly}
            {groupLabel ? <span className="ml-1 text-muted">· {groupLabel}</span> : null}
          </Menu.Item>
        )
      })}
    </>
  )

  const footer = (
    <>
      <Menu.Sub>
        <Menu.SubTrigger trailing={delegationLabel(delegation)} hint="是否派子代理">
          分工
        </Menu.SubTrigger>
        <Menu.SubContent className="w-[220px]" aria-label="分工">
          <Menu.RadioGroup
            value={delegation}
            onValueChange={(value) => onDelegationChange(value as DelegationStrategy)}
          >
            {DELEGATION_ORDER.map((value) => (
              <Menu.RadioItem
                key={value}
                value={value}
                hint={DELEGATION_META[value].hint}
              >
                {DELEGATION_META[value].label}
              </Menu.RadioItem>
            ))}
          </Menu.RadioGroup>
        </Menu.SubContent>
      </Menu.Sub>
      <Menu.Sub>
        <Menu.SubTrigger trailing={routeBiasLabel(routeBias)} hint="执行者与子代理用什么模型">
          取向
        </Menu.SubTrigger>
        <Menu.SubContent className="w-[220px]" aria-label="取向">
          <Menu.RadioGroup
            value={routeBias}
            onValueChange={(value) => onRouteBiasChange(value as RoutePreference)}
          >
            {ROUTE_BIAS_ORDER.map((value) => (
              <Menu.RadioItem
                key={value}
                value={value}
                hint={ROUTE_BIAS_META[value].hint}
              >
                {ROUTE_BIAS_META[value].label}
              </Menu.RadioItem>
            ))}
          </Menu.RadioGroup>
        </Menu.SubContent>
      </Menu.Sub>
      {/* 分工与取向是一组；用分隔线与思考强度及之后的账号设置分开（反馈1724#02）。 */}
      <Menu.Separator />
      {!autoRoute && efforts.length > 0 && (
        <Menu.Sub>
          <Menu.SubTrigger
            trailing={
              selectedEffort
                ? (effortLabels?.[selectedEffort] ?? effortLabel(selectedEffort))
                : defaultEffortLabel
                  ? `默认（${defaultEffortLabel}）`
                  : '未指定'
            }
          >
            思考强度
          </Menu.SubTrigger>
          <Menu.SubContent className="w-[230px]" aria-label="思考强度">
            {!selectedEffort && defaultEffortLabel && (
              <Menu.Label>默认（{defaultEffortLabel}）· 未选时按模型官方默认</Menu.Label>
            )}
            <Menu.RadioGroup
              value={selectedEffort ?? ''}
              onValueChange={(next) => onEffortChange(next)}
            >
              {efforts.map((value) => (
                <Menu.RadioItem key={value} value={value} hint="投入越高，回复越详尽，耗时与用量越多">
                  {effortLabels?.[value] ?? effortLabel(value)}
                </Menu.RadioItem>
              ))}
            </Menu.RadioGroup>
            {effortNote && <Menu.Label>{effortNote}</Menu.Label>}
          </Menu.SubContent>
        </Menu.Sub>
      )}
      {!autoRoute && longContextInfo && (
        <Menu.Sub>
          <Menu.SubTrigger
            trailing={effectiveLongContext ? '完整' : '200K'}
            hint="上下文窗口：只影响压缩阈值与上下文卡，不改请求"
          >
            上下文
          </Menu.SubTrigger>
          <Menu.SubContent className="w-[250px]" aria-label="上下文">
            <Menu.RadioGroup
              value={effectiveLongContext ? 'full' : '200k'}
              onValueChange={(next) => onLongContextChange(next === 'full')}
            >
              <Menu.RadioItem value="full" hint="按模型的上下文长度计算">
                跟随模型
              </Menu.RadioItem>
              <Menu.RadioItem value="200k" hint="压缩阈值与上下文卡按 200K 计算">
                200K
              </Menu.RadioItem>
            </Menu.RadioGroup>
            {longContextInfo.threshold !== undefined && (
              <Menu.Label>
                超过 {formatTokens(longContextInfo.threshold)} token 的提示按更高的价格计费
              </Menu.Label>
            )}
            {longContextInfo.timeTiers && <Menu.Label>高峰与低谷价格不同</Menu.Label>}
          </Menu.SubContent>
        </Menu.Sub>
      )}
      {profiles.length > 0 && (
        <Menu.Sub>
          <Menu.SubTrigger
            trailing={[currentProfile?.name, currentGroup?.groupId ? currentGroup.name : null]
              .filter(Boolean)
              .join(' › ')}
          >
            {profiles.length > 1
              ? '切换账号'
              : currentGroups.length > 1
                ? '切换分组'
                : '全部模型'}
          </Menu.SubTrigger>
          <Menu.SubContent className="min-w-[220px]" aria-label="切换账号">
            <ModelCascade
              mode="single"
              profiles={profiles}
              current={currentPick}
              onPick={(pick) => onSelect(pick.profileId, pick.groupId, pick.model)}
            />
          </Menu.SubContent>
        </Menu.Sub>
      )}
      <Menu.Item onSelect={onManage}>管理账号…</Menu.Item>
    </>
  )

  return { body, footer }
}

export function ModelMenu({
  profiles,
  profileId,
  groupId,
  model,
  autoRoute = false,
  autoModel,
  prices,
  pricesLoading,
  effort,
  efforts,
  effortLabels,
  defaultEffort,
  effortNote,
  longContext,
  contextWindow,
  contextWindowSource,
  longContextInfo,
  outputLimit,
  delegation,
  routeBias,
  onDelegationChange,
  onRouteBiasChange,
  loading,
  disabled,
  onSelect,
  onSelectAuto,
  onLoadPrices,
  onEffortChange,
  onLongContextChange,
  onManage,
  onSetupPrice,
  onOpen,
  open,
  onOpenChange,
  compact = false,
}: ModelPanelProps & {
  disabled?: boolean
  autoRoute?: boolean
  onSelectAuto: () => void
  onOpen?: () => void
  open: boolean
  onOpenChange: (open: boolean) => void
  compact?: boolean
}) {
  const currentProfile = profiles.find((p) => p.id === profileId) ?? null
  const currentGroup = groupName(currentProfile ?? undefined, groupId)
  // 反馈14#02（R52 复发）：账号数据还没到就打开菜单，内容随后从占位变成列表，
  // 面板高度跳变、Radix 重新定位（向上生长）看起来就是抖一下；数据就绪后再打开。
  const pendingOpen = useRef(false)
  useEffect(() => {
    if (!loading && pendingOpen.current) {
      pendingOpen.current = false
      onOpenChange(true)
    }
  }, [loading, onOpenChange])
  const requestOpen = (next: boolean) => {
    if (next && loading && profiles.length === 0) {
      pendingOpen.current = true
      onOpen?.()
      return
    }
    onOpenChange(next)
  }
  const showEffort = !autoRoute && !!effort && efforts.length > 0 && efforts.includes(effort)
  const effortName = showEffort ? (effortLabels?.[effort] ?? effortLabel(effort)) : undefined
  // 模型芯片只显示模型名；思考强度用一个小点表示，具体档位在 tooltip 里（反馈8#11）。
  const label = autoRoute
    ? `自动${autoModel ? ` · ${shortModelName(autoModel)}` : ''}`
    : model
      ? shortModelName(model)
      : '选择模型'
  const panel = useModelPanel({
    profiles,
    profileId,
    groupId,
    model,
    autoRoute,
    autoModel,
    prices,
    pricesLoading,
    effort,
    efforts,
    effortLabels,
    defaultEffort,
    effortNote,
    longContext,
    contextWindow,
    contextWindowSource,
    longContextInfo,
    outputLimit,
    delegation,
    routeBias,
    onDelegationChange,
    onRouteBiasChange,
    loading,
    onSelect,
    onSelectAuto,
    onLoadPrices,
    onEffortChange,
    onLongContextChange,
    onManage,
    onSetupPrice,
  })
  return (
    <Menu
      side="top"
      align="end"
      open={open}
      onOpenChange={(next) => {
        if (next) onOpen?.()
        onOpenChange(next)
      }}
      aria-label="选择模型"
      className="w-[320px]"
      footer={panel.footer}
      trigger={({ open: isOpen }) => (
        <Button
          variant="ghost"
          disabled={disabled}
          aria-expanded={isOpen}
          aria-haspopup="menu"
          tooltip={
            isOpen
              ? undefined
              : autoRoute
                ? `自动路由 · 当前 ${autoModel ?? model}（候选池在设置 → 自动路由）`
                : currentProfile
                  ? `${currentProfile.name}${currentGroup ? ` › ${currentGroup}` : ''} · ${model}${showEffort ? ` · 思考强度 ${effortName}` : ''}`
                  : '选择账号与模型'
          }
          tooltipSide="top"
          data-effort={effort}
          aria-label={`选择模型：${label}${showEffort ? `（思考强度：${effortName}）` : ''}`}
          className={cn(
            'min-w-0 max-w-[220px] justify-start gap-1 px-2 font-normal max-sm:min-h-11 max-sm:max-w-[36vw]',
            compact && 'max-w-[128px] px-1.5',
            isOpen && 'bg-[var(--t-bg-hover)] text-text-soft',
          )}
        >
          {/* 反馈14#03：芯片只显示模型名，思考强度只在菜单与 tooltip/aria-label 里体现。 */}
          <span className="min-w-0 truncate">{label}</span>
          {!compact && <ChevronDown size={12} className="shrink-0 opacity-60" />}
        </Button>
      )}
    >
      {panel.body}
    </Menu>
  )
}
