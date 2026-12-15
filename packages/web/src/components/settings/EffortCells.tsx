import { useState } from 'react'
import { ChevronDown, Plus, X } from 'lucide-react'
import type {
  EffortProtocol,
  ModelEffortLevel,
  ModelEffortPreset,
  ModelEffortShape,
  ModelPriceCellInput,
  ModelPriceCustomEntry,
  ModelPriceEntry,
} from '@tandem/protocol'
import { cn } from '../../lib/cn'
import {
  EFFORT_PROTOCOL_LABEL,
  EFFORT_SHAPE_LABEL,
  effortShapeProtocol,
  effortViewFor,
  sameEffortView,
  type EffortView,
} from '../../lib/modelPrices'
import { IconButton } from '../ui/Button'
import { InlineEdit } from '../ui/InlineEdit'
import { Menu } from '../ui/Menu'

const NEW_LEVEL_TIP = '新增的档位名要能被上游模型识别，否则发送时上游会报错'

/**
 * 一种协议（或合并的两种协议）的思考档位（MODEL-30/46）：一个下拉。
 * 上面是档位单选（再点一次已选项即取消）；横线下面是预设（悬停可预览它的档位）与新增档位。
 */
function EffortLine({
  model,
  view,
  protocols,
  presets,
  onSave,
  onNewPreset,
}: {
  model: string
  view: EffortView
  /** 这次操作记到哪些协议下：合并成一个下拉时两个都记。 */
  protocols: EffortProtocol[]
  presets: ModelEffortPreset[]
  onSave: (inputs: ModelPriceCellInput[]) => void
  onNewPreset: (shape: ModelEffortShape) => void
}) {
  const [adding, setAdding] = useState(false)
  const [open, setOpen] = useState(false)
  const merged = protocols.length === 2
  const by = merged ? '' : `（${EFFORT_PROTOCOL_LABEL[protocols[0]]}）`
  const shown = view.defaultEffort
  const chooseDefault = (level: string) => {
    // 选官方默认档、再点一次已选的手填档位，都清空手填。
    const value = level === view.officialDefault || level === view.manualDefault ? null : level
    onSave(protocols.map((effort) => ({ model, cell: { effort, defaultEffort: true as const }, value })))
  }
  const choosePreset = (id: string | null) => {
    if (id === null) {
      if (!view.preset) return
      onSave(protocols.map((effort) => ({ model, cell: { effort, preset: view.preset!.id }, value: null })))
      return
    }
    const preset = presets.find((item) => item.id === id)
    if (!preset) return
    // 预设只记到形状对应的那个协议下。
    const effort = merged ? effortShapeProtocol(preset.shape) : protocols[0]
    onSave([{ model, cell: { effort, preset: id }, value: true }])
  }
  const addLevel = (raw: string) => {
    setAdding(false)
    const level = raw.trim()
    if (!level) return
    // 新增的档位直接成为默认档。
    const inputs: ModelPriceCellInput[] = [
      ...protocols.map((effort) => ({ model, cell: { effort, level }, value: true as const })),
      ...protocols.map((effort) => ({
        model,
        cell: { effort, defaultEffort: true as const },
        value: level as ModelEffortLevel,
      })),
    ]
    onSave(inputs)
  }
  const removeLevel = (level: string) => {
    onSave(protocols.map((effort) => ({ model, cell: { effort, level }, value: null })))
  }
  const presetOptions = presets.filter(
    (preset) => merged || effortShapeProtocol(preset.shape) === protocols[0],
  )
  // 新增预设的请求形状：沿用这一格当前的预设；没有预设时按协议定。
  const newPresetShape: ModelEffortShape =
    view.preset?.shape ?? (merged || protocols[0] === 'anthropic' ? 'anthropic-budget' : 'openai')
  return (
    <div className="min-w-[200px]">
      {adding ? (
        <InlineEdit
          value=""
          onCommit={addLevel}
          onCancel={() => setAdding(false)}
          ariaLabel={`为 ${model} 新增档位${by}`}
          placeholder="档位名"
          className="h-6 w-full px-1.5 text-[12px]"
        />
      ) : (
        <Menu
          open={open}
          onOpenChange={setOpen}
          aria-label={`${model} 的默认思考档位${by}`}
          align="start"
          className="w-max min-w-[200px]"
          trigger={({ open }) => (
            <button
              data-effort-select
              data-raw-button
              type="button"
              role="combobox"
              aria-expanded={open}
              aria-label={`${model} 的默认思考档位${by}：${shown ?? '未设置'}`}
              className={cn(
                'flex h-6 w-full min-w-0 items-center gap-1 rounded-md border border-border bg-surface px-1.5 text-left text-[12px] text-text outline-none transition-[border-color] duration-[120ms] focus-visible:border-border-strong',
                open && 'border-border-strong',
              )}
            >
              <span className={cn('min-w-0 flex-1 truncate', view.manualDefault === undefined && 'text-muted')}>
                {shown ?? '—'}
              </span>
              <ChevronDown size={12} aria-hidden className="shrink-0 text-muted" />
            </button>
          )}
        >
          <Menu.RadioGroup value={shown ?? ''}>
            {view.levels.map((level) => (
              <Menu.RadioItem
                key={level}
                value={level}
                onSelect={() => chooseDefault(level)}
                trailing={
                  view.addedLevels.includes(level) ? (
                    <IconButton
                      size="inline"
                      variant="danger-ghost"
                      label={`删除档位 ${level}`}
                      className="size-4 opacity-0 transition-opacity group-hover/row:opacity-100 focus-visible:opacity-100 [&_svg]:size-[10px]"
                      onClick={(e) => {
                        e.stopPropagation()
                        removeLevel(level)
                      }}
                    >
                      <X />
                    </IconButton>
                  ) : undefined
                }
              >
                {level}
              </Menu.RadioItem>
            ))}
          </Menu.RadioGroup>
          <Menu.Separator />
          <Menu.Sub>
            <Menu.SubTrigger>选择预设</Menu.SubTrigger>
            <Menu.SubContent aria-label={`${model} 的思考档位预设${by}`}>
              <Menu.Item onSelect={() => choosePreset(null)}>不使用预设</Menu.Item>
              {presetOptions.map((preset) => (
                <Menu.Sub key={preset.id}>
                  <Menu.SubTrigger
                    selected={view.preset?.id === preset.id}
                    chevronOnHover
                    trailing={merged ? EFFORT_SHAPE_LABEL[preset.shape] : undefined}
                    onClick={() => {
                      choosePreset(preset.id)
                      setOpen(false)
                    }}
                  >
                    <span data-effort-preset={preset.id}>{preset.name}</span>
                  </Menu.SubTrigger>
                  <Menu.SubContent aria-label={`预设 ${preset.name} 的档位`}>
                    {preset.levels.length > 0 ? (
                      preset.levels.map((level) => <Menu.Label key={level}>{level}</Menu.Label>)
                    ) : (
                      <Menu.Label>还没有档位</Menu.Label>
                    )}
                  </Menu.SubContent>
                </Menu.Sub>
              ))}
              <Menu.Separator />
              <Menu.Item icon={<Plus />} onSelect={() => onNewPreset(newPresetShape)}>
                新增预设
              </Menu.Item>
            </Menu.SubContent>
          </Menu.Sub>
          <Menu.Item icon={<Plus />} hint={NEW_LEVEL_TIP} onSelect={() => setAdding(true)}>
            <span data-effort-add>新增档位</span>
          </Menu.Item>
        </Menu>
      )}
    </div>
  )
}

/**
 * 表格里的思考档位格（MODEL-30/46）：两种协议当前的档位与默认档相同时只画一个下拉（data-effort-protocol="both"，跨两列），
 * 不同时按协议各一个。表头第二行标出两列各是哪一种协议。
 */
export function EffortCells({
  model,
  entry,
  custom,
  presets,
  rowSpan,
  onSave,
  onNewPreset,
}: {
  model: string
  entry: ModelPriceEntry
  custom: ModelPriceCustomEntry | undefined
  presets: ModelEffortPreset[]
  rowSpan: number
  onSave: (inputs: ModelPriceCellInput[]) => void
  onNewPreset: (shape: ModelEffortShape) => void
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
            onSave={onSave}
            onNewPreset={onNewPreset}
          />
        </td>
      ))}
    </>
  )
}
