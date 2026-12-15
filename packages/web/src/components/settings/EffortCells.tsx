import { useState, type MouseEvent as ReactMouseEvent, type SyntheticEvent } from 'react'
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
  EFFORT_SHAPE_LABEL,
  effortShapeProtocol,
  effortViewFor,
  sameEffortView,
  type EffortView,
} from '../../lib/modelPrices'
import type { HostConfig } from '../../lib/types'
import { useUiStore } from '../../store/useUiStore'
import { Button } from '../ui/Button'
import { InlineEdit } from '../ui/InlineEdit'
import { Menu } from '../ui/Menu'
import { Modal } from '../ui/Modal'

/** 预设列表里的一项：用户预设或「官方」。 */
interface PresetItem {
  id: string
  name: string
  readOnly: boolean
  levels: ModelEffortLevel[]
  defaultLevel?: ModelEffortLevel
  shape?: ModelEffortShape
}

type ContextBase =
  | { kind: 'preset'; id: string; readOnly: boolean }
  | { kind: 'level'; presetId: string; level: string; readOnly: boolean }

type ContextTarget = ContextBase & { x: number; y: number }

type Renaming = { kind: 'preset'; id: string } | { kind: 'level'; presetId: string; level: string }

interface Confirm {
  title: string
  description: string
  action: () => void
}

/** 菜单里的输入框：按键与指针事件不往菜单上冒（否则会被菜单的键盘导航接走）。 */
const stop = (event: SyntheticEvent) => event.stopPropagation()

/**
 * 一种协议（或合并的两种协议）的思考档位（MODEL-30/46）：一个下拉，拉开就是预设列表。
 * 选预设；悬停预设展开它的档位列表（auto 加上预设的档位），用户预设可以新增档位；
 * 预设与档位都可以右键重命名、删除（「官方」与 auto 不可改）。
 */
function EffortLine({
  model,
  view,
  protocols,
  presets,
  host,
  onSave,
  onPresets,
  onPresetDeleted,
}: {
  model: string
  view: EffortView
  /** 这次操作记到哪些协议下：合并成一个下拉时两个都记。 */
  protocols: EffortProtocol[]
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
  const [context, setContext] = useState<ContextTarget | null>(null)
  const [confirm, setConfirm] = useState<Confirm | null>(null)
  const merged = protocols.length === 2
  const by = merged ? '' : `（${EFFORT_PROTOCOL_LABEL[protocols[0]]}）`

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
      .filter((preset) => merged || effortShapeProtocol(preset.shape) === protocols[0])
      .map((preset) => ({
        id: preset.id,
        name: preset.name,
        readOnly: false,
        levels: preset.levels,
        shape: preset.shape,
      })),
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
    if (item.id === OFFICIAL_PRESET_ID) {
      onSave(protocols.map((effort) => ({ model, cell: { effort, preset: OFFICIAL_PRESET_ID }, value: true })))
      return
    }
    // 合并格里预设只记到形状对应的那个协议下。
    const effort = merged && item.shape ? effortShapeProtocol(item.shape) : protocols[0]
    onSave([{ model, cell: { effort, preset: item.id }, value: true }])
  }

  const createPreset = () =>
    run(async () => {
      if (!host) return
      // 新预设的请求形状沿用这一格当前选中的预设；两种协议共用一格或什么都没选时定不了。
      const current = presetOf(view.presetId)
      const shape =
        current?.shape ??
        (merged || view.presetId !== OFFICIAL_PRESET_ID
          ? undefined
          : protocols[0] === 'anthropic'
            ? 'anthropic-adaptive'
            : 'openai')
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
    void setLevels(presetId, preset.levels.map((item) => (item === level ? name : item)))
  }

  const addLevel = (presetId: string, raw: string) => {
    setAdding(null)
    const name = raw.trim()
    const preset = presetOf(presetId)
    if (!preset || !name) return
    void setLevels(presetId, [...preset.levels, name])
  }

  const openContext = (event: ReactMouseEvent<HTMLDivElement>, target: ContextBase) => {
    event.preventDefault()
    event.stopPropagation()
    event.nativeEvent.stopImmediatePropagation()
    setContext({ ...target, x: event.clientX, y: event.clientY })
  }

  const askDelete = (target: ContextTarget) => {
    setContext(null)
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

  const levelList = (item: PresetItem) => (
    <Menu.SubContent aria-label={`预设 ${item.name} 的档位`}>
      <Menu.Item
        keepOpen
        onSelect={() => undefined}
        onContextMenu={(event) =>
          openContext(event, { kind: 'level', presetId: item.id, level: AUTO_EFFORT, readOnly: true })
        }
      >
        {AUTO_EFFORT}
      </Menu.Item>
      {item.levels.map((level) =>
        renaming?.kind === 'level' && renaming.presetId === item.id && renaming.level === level ? (
          <div key={level} className="px-1.5 py-0.5" onKeyDown={stop} onPointerDown={stop} onClick={stop}>
            <InlineEdit
              value={level}
              ariaLabel={`重命名档位 ${level}`}
              className="h-6 w-full px-1 text-[13px]"
              onCommit={(raw) => renameLevel(item.id, level, raw)}
              onCancel={() => setRenaming(null)}
            />
          </div>
        ) : (
          <Menu.Item
            key={level}
            keepOpen
            onSelect={() => undefined}
            trailing={level === item.defaultLevel ? '默认' : undefined}
            onContextMenu={(event) =>
              openContext(event, { kind: 'level', presetId: item.id, level, readOnly: item.readOnly })
            }
          >
            {level}
          </Menu.Item>
        ),
      )}
      {item.readOnly ? null : (
        <>
          <Menu.Separator />
          <Menu.Item
            keepOpen
            onSelect={() => {
              setAdding(item.id)
              setOpen(false)
            }}
          >
            <span data-effort-add>新增档位</span>
          </Menu.Item>
        </>
      )}
    </Menu.SubContent>
  )

  return (
    <div className="min-w-0">
      {adding !== null ? (
        <InlineEdit
          value=""
          onCommit={(raw) => addLevel(adding, raw)}
          onCancel={() => setAdding(null)}
          ariaLabel={`为预设 ${presetOf(adding)?.name ?? ''} 新增档位`}
          placeholder="档位名"
          className="h-6 w-[128px] px-1.5 text-[12px]"
        />
      ) : (
        <Menu
          open={open}
          onOpenChange={setOpen}
          dismissOnFocusOutside={false}
          aria-label={`${model} 的思考档位预设${by}`}
          align="start"
          className="w-max min-w-[180px]"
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
          {items.map((item) =>
            renaming?.kind === 'preset' && renaming.id === item.id ? (
              <div key={item.id} className="px-1.5 py-0.5" onKeyDown={stop} onPointerDown={stop} onClick={stop}>
                <InlineEdit
                  value={item.name}
                  ariaLabel={`重命名预设 ${item.name}`}
                  className="h-6 w-full px-1 text-[13px]"
                  onCommit={(raw) => renamePreset(item.id, raw)}
                  onCancel={() => setRenaming(null)}
                />
              </div>
            ) : (
              <Menu.Sub key={item.id}>
                <Menu.SubTrigger
                  selected={view.presetId === item.id}
                  chevronOnHover
                  trailing={merged && item.shape ? EFFORT_SHAPE_LABEL[item.shape] : undefined}
                  onClick={() => choose(item)}
                  onContextMenu={(event) =>
                    openContext(event, { kind: 'preset', id: item.id, readOnly: item.readOnly })
                  }
                >
                  <span data-effort-preset={item.id}>{item.name}</span>
                </Menu.SubTrigger>
                {levelList(item)}
              </Menu.Sub>
            ),
          )}
          <Menu.Separator />
          <Menu.Item keepOpen onSelect={() => void createPreset()}>
            <span data-effort-preset-add>新增预设</span>
          </Menu.Item>
        </Menu>
      )}

      {context ? (
        <Menu
          open
          onOpenChange={(next) => {
            if (!next) setContext(null)
          }}
          align="start"
          trigger={
            <button
              data-raw-button
              type="button"
              tabIndex={-1}
              aria-label="编辑"
              style={{ position: 'fixed', left: context.x, top: context.y, width: 1, height: 1, opacity: 0 }}
            />
          }
        >
          <Menu.Item
            disabled={context.readOnly}
            onSelect={() =>
              setRenaming(
                context.kind === 'preset'
                  ? { kind: 'preset', id: context.id }
                  : { kind: 'level', presetId: context.presetId, level: context.level },
              )
            }
          >
            重命名
          </Menu.Item>
          <Menu.Item disabled={context.readOnly} danger onSelect={() => askDelete(context)}>
            删除
          </Menu.Item>
        </Menu>
      ) : null}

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
 * 表格里的思考档位格（MODEL-30/46）：两种协议当前生效的预设与档位相同时只画一个下拉（data-effort-protocol="both"，跨两列），
 * 不同时按协议各一个。表头第二行标出两列各是哪一种协议。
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
  const anthropic = effortViewFor(entry, custom, presets, 'anthropic')
  const openai = effortViewFor(entry, custom, presets, 'openai')
  const groups: Array<{ key: 'both' | EffortProtocol; view: EffortView; protocols: EffortProtocol[] }> =
    sameEffortView(anthropic, openai)
      ? [{ key: 'both', view: anthropic, protocols: ['anthropic', 'openai'] }]
      : [
          { key: 'anthropic', view: anthropic, protocols: ['anthropic'] },
          { key: 'openai', view: openai, protocols: ['openai'] },
        ]
  return (
    <>
      {groups.map((group) => (
        <td
          key={group.key}
          data-effort-cell
          data-effort-protocol={group.key}
          rowSpan={rowSpan}
          colSpan={group.key === 'both' ? 2 : undefined}
          className="px-2 py-1 align-middle"
        >
          <EffortLine
            model={model}
            view={group.view}
            protocols={group.protocols}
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
