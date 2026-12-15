import {
  useEffect,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type SyntheticEvent,
} from 'react'
import { ChevronDown } from 'lucide-react'
import type {
  EffortProtocol,
  ModelEffortLevel,
  ModelEffortPreset,
  ModelEffortShape,
  ModelPriceCellInput,
  ModelPriceCustomEntry,
  ModelPriceEntry,
} from '@tandem/protocol'
import { AUTO_EFFORT, OFFICIAL_PRESET_ID } from '@tandem/protocol'
import { api } from '../../lib/api'
import { cn } from '../../lib/cn'
import {
  EFFORT_PROTOCOL_LABEL,
  effortShapeProtocol,
  effortViewFor,
  type EffortView,
} from '../../lib/modelPrices'
import type { HostConfig } from '../../lib/types'
import { useUiStore } from '../../store/useUiStore'
import { Button } from '../ui/Button'
import { InlineEdit } from '../ui/InlineEdit'
import { Menu, MenuItem } from '../ui/Menu'
import { Modal } from '../ui/Modal'

/** 预设列表里的一项：用户预设或「官方」。 */
interface PresetItem {
  id: string
  name: string
  readOnly: boolean
  levels: ModelEffortLevel[]
  defaultLevel?: ModelEffortLevel
}

/** 右键后显示「重命名」「删除」的那一行。 */
type Acting = { kind: 'preset'; id: string } | { kind: 'level'; presetId: string; level: string }

type Renaming = { kind: 'preset'; id: string } | { kind: 'level'; presetId: string; level: string }

interface Confirm {
  title: string
  description: string
  action: () => void
}

/** 菜单里的输入框：按键与指针事件不往菜单上冒（否则会被菜单的键盘导航接走）。 */
const stop = (event: SyntheticEvent) => event.stopPropagation()

/**
 * 右键后的那一行：名字留在原地，右边是「重命名」「删除」两个按钮，不另开浮层遮挡其它行。
 * 不可改的行（「官方」、auto）按钮是灰的，悬停说明为什么不能点。
 */
function ActionRow({
  name,
  readOnly,
  reason,
  onRename,
  onDelete,
}: {
  name: string
  readOnly: boolean
  reason: string
  onRename: () => void
  onDelete: () => void
}) {
  const buttons = (
    <>
      <Button size="inline" variant="ghost" disabled={readOnly} onClick={onRename}>
        重命名
      </Button>
      <Button size="inline" variant="danger-ghost" disabled={readOnly} onClick={onDelete}>
        删除
      </Button>
    </>
  )
  return (
    <div
      data-effort-actions
      className="flex h-[26px] w-full min-w-0 items-center gap-1 pl-1.5 pr-0.5 text-left text-[13px] leading-[1.45] text-text-soft"
      onContextMenu={(event) => event.preventDefault()}
    >
      <span className="min-w-0 flex-auto truncate">{name}</span>
      <span
        className={cn('inline-flex shrink-0 items-center gap-0.5', readOnly && 'cursor-not-allowed')}
        {...(readOnly ? { 'data-tip': reason } : {})}
      >
        {buttons}
      </span>
    </div>
  )
}

/**
 * 一种协议的思考档位（MODEL-30/46）：一个下拉，拉开就是预设列表。
 * 选预设；悬停预设展开它的档位列表（auto 加上预设的档位），用户预设可以新增档位；
 * 预设与档位都可以右键重命名、删除（「官方」与 auto 不可改）。
 */
function EffortLine({
  model,
  protocol,
  view,
  presets,
  host,
  onSave,
  onPresets,
  onPresetDeleted,
}: {
  model: string
  protocol: EffortProtocol
  view: EffortView
  presets: ModelEffortPreset[]
  host: HostConfig | null
  onSave: (inputs: ModelPriceCellInput[]) => void
  onPresets: (presets: ModelEffortPreset[]) => void
  onPresetDeleted: () => void
}) {
  const toast = useUiStore((s) => s.toast)
  const [open, setOpen] = useState(false)
  const [adding, setAdding] = useState<string | null>(null)
  const [renaming, setRenaming] = useState<Renaming | null>(null)
  const [acting, setActing] = useState<Acting | null>(null)
  const [confirm, setConfirm] = useState<Confirm | null>(null)
  const by = `（${EFFORT_PROTOCOL_LABEL[protocol]}）`
  const editing = renaming !== null || adding !== null
  // 菜单里正在行内输入（重命名 / 新增档位）时，Esc 只取消输入，不收起菜单。
  const onEscape = (event: KeyboardEvent) => {
    if (editing) event.preventDefault()
  }
  // 行内输入期间菜单不抢焦点：指针离开菜单项或菜单、悬停到别的项时，菜单默认会把焦点拉走，输入框一出现就被失焦提交。
  const calm = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (editing) event.preventDefault()
  }

  // 右键后的那一行：点到别处就恢复成普通行。
  useEffect(() => {
    if (!acting) return
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Element && event.target.closest('[data-effort-actions]')) return
      setActing(null)
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => document.removeEventListener('pointerdown', onPointerDown, true)
  }, [acting])

  const items: PresetItem[] = [
    ...(view.presetId === OFFICIAL_PRESET_ID
      ? [
          {
            id: OFFICIAL_PRESET_ID,
            name: '官方',
            readOnly: true,
            levels: view.levels,
            ...(view.defaultLevel !== undefined ? { defaultLevel: view.defaultLevel } : {}),
          },
        ]
      : []),
    ...presets
      .filter((preset) => effortShapeProtocol(preset.shape) === protocol)
      .map((preset) => ({ id: preset.id, name: preset.name, readOnly: false, levels: preset.levels })),
  ]

  const run = async (action: () => Promise<void>) => {
    try {
      await action()
    } catch (err) {
      toast(err instanceof Error ? err.message : '操作失败', 'error')
    }
  }
  const presetOf = (id: string | undefined) => presets.find((preset) => preset.id === id)
  const replacePreset = (preset: ModelEffortPreset) =>
    onPresets(presets.map((item) => (item.id === preset.id ? preset : item)))

  const choose = (item: PresetItem) => {
    setOpen(false)
    if (item.id === view.presetId) return
    onSave([{ model, cell: { effort: protocol, preset: item.id }, value: true }])
  }

  const createPreset = () =>
    run(async () => {
      if (!host) return
      // 新预设的请求形状沿用这一格当前选中的预设；选中「官方」时按这一格的协议定；什么都没选时定不了。
      const current = presetOf(view.presetId)
      const shape: ModelEffortShape | undefined =
        current?.shape ??
        (view.presetId === OFFICIAL_PRESET_ID
          ? protocol === 'anthropic'
            ? 'anthropic-adaptive'
            : 'openai'
          : undefined)
      if (!shape) {
        toast('先选一份预设：新的预设沿用它的请求形状', 'error')
        return
      }
      const { preset } = await api.createEffortPreset(host, { name: '新预设', shape, levels: [] })
      onPresets([...presets, preset])
      setRenaming({ kind: 'preset', id: preset.id })
    })

  const renamePreset = (id: string, raw: string) => {
    setRenaming(null)
    const name = raw.trim()
    if (!name || name === presetOf(id)?.name) return
    void run(async () => {
      if (!host) return
      const { preset } = await api.updateEffortPreset(host, id, { name })
      replacePreset(preset)
    })
  }

  const setLevels = (id: string, levels: ModelEffortLevel[]) =>
    run(async () => {
      if (!host) return
      const { preset } = await api.updateEffortPreset(host, id, { levels })
      replacePreset(preset)
    })

  const renameLevel = (presetId: string, level: string, raw: string) => {
    setRenaming(null)
    const name = raw.trim()
    const preset = presetOf(presetId)
    if (!preset || !name || name === level) return
    void setLevels(
      presetId,
      preset.levels.map((item) => (item === level ? name : item)),
    )
  }

  const addLevel = (presetId: string, raw: string) => {
    setAdding(null)
    const name = raw.trim()
    const preset = presetOf(presetId)
    if (!preset || !name || preset.levels.includes(name)) return
    void setLevels(presetId, [...preset.levels, name])
  }

  const openActions = (event: ReactMouseEvent<HTMLDivElement>, target: Acting) => {
    event.preventDefault()
    event.stopPropagation()
    setActing(target)
  }

  const askDelete = (target: Acting) => {
    setActing(null)
    setOpen(false)
    if (target.kind === 'preset') {
      const preset = presetOf(target.id)
      if (!preset) return
      setConfirm({
        title: '删除预设',
        description: `删除预设「${preset.name}」后，引用它的模型不再有这份档位。`,
        action: () =>
          void run(async () => {
            if (!host) return
            const { presets: rest } = await api.deleteEffortPreset(host, target.id)
            onPresets(rest)
            onPresetDeleted()
          }),
      })
      return
    }
    const preset = presetOf(target.presetId)
    if (!preset) return
    setConfirm({
      title: '删除档位',
      description: `从预设「${preset.name}」里删除档位 ${target.level}，引用它的模型不再有这一档。`,
      action: () => void setLevels(target.presetId, preset.levels.filter((item) => item !== target.level)),
    })
  }

  const levelList = (item: PresetItem) => {
    const actingLevel = (level: string) =>
      acting?.kind === 'level' && acting.presetId === item.id && acting.level === level
        ? (onRename: () => void, onDelete: () => void) => (
            <ActionRow
              name={level}
              readOnly={level === AUTO_EFFORT || item.readOnly}
              reason={level === AUTO_EFFORT ? 'auto 档位不能改' : '「官方」的档位不能改'}
              onRename={onRename}
              onDelete={onDelete}
            />
          )
        : null
    return (
      <Menu.SubContent
        aria-label={`预设 ${item.name} 的档位`}
        className="w-[184px]"
        onEscapeKeyDown={onEscape}
        onPointerLeave={calm}
      >
        {actingLevel(AUTO_EFFORT)?.(
          () => undefined,
          () => undefined,
        ) ?? (
          <Menu.Item
            keepOpen
            onSelect={() => undefined}
            onPointerLeave={calm}
            onPointerMove={calm}
            onContextMenu={(event) => openActions(event, { kind: 'level', presetId: item.id, level: AUTO_EFFORT })}
          >
            {AUTO_EFFORT}
          </Menu.Item>
        )}
        {item.levels.map((level) => {
          if (renaming?.kind === 'level' && renaming.presetId === item.id && renaming.level === level) {
            return (
              <div key={level} className="flex h-[26px] w-full min-w-0 items-center px-1.5" onKeyDown={stop} onPointerDown={stop} onClick={stop}>
                <InlineEdit
                  value={level}
                  ariaLabel={`重命名档位 ${level}`}
                  className="h-6! w-full min-w-0 px-1 text-[13px]"
                  onCommit={(raw) => renameLevel(item.id, level, raw)}
                  onCancel={() => setRenaming(null)}
                />
              </div>
            )
          }
          const actions = actingLevel(level)?.(
            () => {
              setActing(null)
              setRenaming({ kind: 'level', presetId: item.id, level })
            },
            () => askDelete({ kind: 'level', presetId: item.id, level }),
          )
          if (actions) return <div key={level}>{actions}</div>
          return (
            <Menu.Item
              key={level}
              keepOpen
              onSelect={() => undefined}
              onPointerLeave={calm}
              onPointerMove={calm}
              trailing={level === item.defaultLevel ? '默认' : undefined}
              onContextMenu={(event) => openActions(event, { kind: 'level', presetId: item.id, level })}
            >
              {level}
            </Menu.Item>
          )
        })}
        {item.readOnly ? null : adding === item.id ? (
          <div className="flex h-[26px] w-full min-w-0 items-center px-1.5" onKeyDown={stop} onPointerDown={stop} onClick={stop}>
            <InlineEdit
              value=""
              placeholder="档位名"
              ariaLabel={`为预设 ${item.name} 新增档位`}
              className="h-6! w-full min-w-0 px-1 text-[13px]"
              onCommit={(raw) => addLevel(item.id, raw)}
              onCancel={() => setAdding(null)}
            />
          </div>
        ) : (
          <>
            <Menu.Separator />
            <Menu.Item keepOpen onSelect={() => setAdding(item.id)} onPointerLeave={calm} onPointerMove={calm}>
              <span data-effort-add>新增档位</span>
            </Menu.Item>
          </>
        )}
      </Menu.SubContent>
    )
  }

  return (
    <div className="min-w-0">
      <Menu
        open={open}
        onOpenChange={(next) => {
          setOpen(next)
          if (!next) {
            setActing(null)
            setAdding(null)
          }
        }}
        aria-label={`${model} 的思考档位预设${by}`}
        align="start"
        className="w-[224px]"
        onEscapeKeyDown={onEscape}
        onPointerLeave={calm}
        trigger={({ open: isOpen }) => (
          <button
            data-effort-select
            data-raw-button
            type="button"
            role="combobox"
            aria-expanded={isOpen}
            aria-label={`${model} 的思考档位预设${by}：${view.name ?? '未选择'}`}
            data-tip={view.name}
            className={cn(
              'flex h-6 w-[128px] min-w-0 items-center gap-1 rounded-md border border-border bg-surface px-1.5 text-left text-[12px] text-text outline-none transition-[border-color] duration-[120ms] focus-visible:border-border-strong',
              isOpen && 'border-border-strong',
            )}
          >
            <span className={cn('min-w-0 flex-1 truncate', view.presetId === undefined && 'text-muted')}>
              {view.name ?? '—'}
            </span>
            <ChevronDown size={12} aria-hidden className="shrink-0 text-muted" />
          </button>
        )}
      >
        {items.map((item) => {
          if (renaming?.kind === 'preset' && renaming.id === item.id) {
            return (
              <div key={item.id} className="flex h-[26px] w-full min-w-0 items-center px-1.5" onKeyDown={stop} onPointerDown={stop} onClick={stop}>
                <InlineEdit
                  value={item.name}
                  ariaLabel={`重命名预设 ${item.name}`}
                  className="h-6! w-full min-w-0 px-1 text-[13px]"
                  onCommit={(raw) => renamePreset(item.id, raw)}
                  onCancel={() => setRenaming(null)}
                />
              </div>
            )
          }
          if (acting?.kind === 'preset' && acting.id === item.id) {
            return (
              <ActionRow
                key={item.id}
                name={item.name}
                readOnly={item.readOnly}
                reason="「官方」预设不能改"
                onRename={() => {
                  setActing(null)
                  setRenaming({ kind: 'preset', id: item.id })
                }}
                onDelete={() => askDelete({ kind: 'preset', id: item.id })}
              />
            )
          }
          return (
            <Menu.Sub key={item.id}>
              <Menu.SubTrigger
                selected={view.presetId === item.id}
                chevronOnHover
                onClick={() => choose(item)}
                onContextMenu={(event) => openActions(event, { kind: 'preset', id: item.id })}
                onPointerLeave={calm}
                onPointerMove={calm}
              >
                <span data-effort-preset={item.id}>{item.name}</span>
              </Menu.SubTrigger>
              {levelList(item)}
            </Menu.Sub>
          )
        })}
        <Menu.Separator />
        <Menu.Item keepOpen onSelect={() => void createPreset()} onPointerLeave={calm} onPointerMove={calm}>
          <span data-effort-preset-add>新增预设</span>
        </Menu.Item>
      </Menu>

      <Modal
        open={confirm !== null}
        onClose={() => setConfirm(null)}
        title={confirm?.title}
        description={confirm?.description}
        className="max-w-sm"
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirm(null)}>
              取消
            </Button>
            <Button
              variant="danger-ghost"
              data-effort-delete-confirm
              onClick={() => {
                confirm?.action()
                setConfirm(null)
              }}
            >
              删除
            </Button>
          </>
        }
      >
        <p className="text-[13px] leading-5 text-text-soft">删除后不能恢复。</p>
      </Modal>
    </div>
  )
}

/**
 * 表格里的思考档位格（MODEL-30/46）：Anthropic 协议与 OpenAI 协议各一格、各一个下拉，各选各的预设。
 */
export function EffortCells({
  model,
  entry,
  custom,
  presets,
  host,
  rowSpan,
  onSave,
  onPresets,
  onPresetDeleted,
}: {
  model: string
  entry: ModelPriceEntry
  custom: ModelPriceCustomEntry | undefined
  presets: ModelEffortPreset[]
  host: HostConfig | null
  rowSpan: number
  onSave: (inputs: ModelPriceCellInput[]) => void
  onPresets: (presets: ModelEffortPreset[]) => void
  onPresetDeleted: () => void
}) {
  return (
    <>
      {(['anthropic', 'openai'] as const).map((protocol) => (
        <td
          key={protocol}
          data-effort-cell
          data-effort-protocol={protocol}
          rowSpan={rowSpan}
          className="px-2 py-1 align-middle"
        >
          <EffortLine
            model={model}
            protocol={protocol}
            view={effortViewFor(entry, custom, presets, protocol)}
            presets={presets}
            host={host}
            onSave={onSave}
            onPresets={onPresets}
            onPresetDeleted={onPresetDeleted}
          />
        </td>
      ))}
    </>
  )
}
