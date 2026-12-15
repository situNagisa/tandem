import { useState } from 'react'
import { ChevronDown, Plus, X } from 'lucide-react'
import type {
  EffortProtocol,
  ModelEffortPreset,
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

interface Option {
  value: string
  label: string
  hint?: string
}

/** 单元格里的下拉：与 ui/Menu 的 MenuSelect 同一套触发器语义（combobox）与选项（单选菜单项）。 */
function CellSelect({
  ariaLabel,
  value,
  options,
  onChange,
  attr,
  muted = false,
  emptyLabel,
}: {
  ariaLabel: string
  value: string
  options: Option[]
  onChange: (value: string) => void
  attr: Record<string, true>
  /** 次要的一行（预设）：文字用弱一档的颜色。 */
  muted?: boolean
  /** 没有选中项时触发器上显示的文字（选项里仍用「不使用预设」）。 */
  emptyLabel?: string
}) {
  const currentLabel = options.find((option) => option.value === value)?.label ?? value
  const shown = value === '' && emptyLabel ? emptyLabel : currentLabel
  return (
    <Menu
      aria-label={ariaLabel}
      align="start"
      className="w-max min-w-[160px]"
      trigger={({ open }) => (
        <button
          {...attr}
          data-raw-button
          type="button"
          role="combobox"
          aria-expanded={open}
          aria-label={`${ariaLabel}：${currentLabel}`}
          data-tip={shown}
          className={cn(
            'flex h-6 w-auto max-w-full min-w-0 items-center gap-1 rounded-md px-1 text-left text-[12px] outline-none transition-colors duration-[120ms] hover:bg-[var(--t-bg-hover)] focus-visible:bg-[var(--t-bg-hover)]',
            muted ? 'text-muted hover:text-text-soft' : 'text-text',
            open && 'bg-[var(--t-bg-hover)]',
          )}
        >
          <span className="min-w-0 flex-1 truncate">{shown}</span>
          <ChevronDown size={12} aria-hidden className="shrink-0 text-muted" />
        </button>
      )}
    >
      <Menu.RadioGroup value={value} onValueChange={onChange}>
        {options.map((option) => (
          <Menu.RadioItem key={option.value} value={option.value} hint={option.hint}>
            {option.label}
          </Menu.RadioItem>
        ))}
      </Menu.RadioGroup>
    </Menu>
  )
}

/** 手填标记：这一格有手填内容（手动选的默认档、选的预设或新增的档位）。 */
function CustomMark() {
  return (
    <span
      data-price-custom="true"
      data-tip="自定义：手动选的默认档、选的预设或新增的档位"
      role="img"
      aria-label="自定义"
      className="size-1.5 shrink-0 rounded-full bg-text-tertiary"
    />
  )
}

/** 一种协议（或合并的两种协议）的思考档位：第一行默认档，第二行预设；新增档位在行尾悬停出现。 */
function EffortLine({
  model,
  view,
  protocols,
  presets,
  onSave,
}: {
  model: string
  view: EffortView
  /** 这次操作记到哪些协议下：合并成一个下拉时两个都记。 */
  protocols: EffortProtocol[]
  presets: ModelEffortPreset[]
  onSave: (inputs: ModelPriceCellInput[]) => void
}) {
  const [adding, setAdding] = useState(false)
  const merged = protocols.length === 2
  const by = merged ? '' : `（${EFFORT_PROTOCOL_LABEL[protocols[0]]}）`
  const options: Option[] = [
    // 「—」只在没有官方默认档可选时出现；选了它就是清空手填默认档。
    ...(view.officialDefault === undefined ? [{ value: '', label: '—' }] : []),
    ...view.levels.map((level) => ({ value: level, label: view.labels[level] ?? level })),
  ]
  const chooseDefault = (next: string) => {
    // 选回官方默认档（或「—」）即清空手填。
    const value = next === '' || next === view.officialDefault ? null : next
    onSave(protocols.map((effort) => ({ model, cell: { effort, defaultEffort: true as const }, value })))
  }
  const presetOptions: Option[] = [
    { value: '', label: '不使用预设' },
    ...presets
      .filter((preset) => merged || effortShapeProtocol(preset.shape) === protocols[0])
      .map((preset) => ({
        value: preset.id,
        label: merged ? `${preset.name}（${EFFORT_SHAPE_LABEL[preset.shape]}）` : preset.name,
        ...(merged
          ? { hint: `记到 ${EFFORT_PROTOCOL_LABEL[effortShapeProtocol(preset.shape)]} 协议下` }
          : {}),
      })),
  ]
  const choosePreset = (id: string) => {
    if (!id) {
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
    onSave(protocols.map((effort) => ({ model, cell: { effort, level }, value: true })))
  }
  const removeLevel = (level: string) => {
    onSave(protocols.map((effort) => ({ model, cell: { effort, level }, value: null })))
  }
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <div className="flex min-w-0 items-center gap-1">
        {view.custom ? <CustomMark /> : null}
        <div className="min-w-0 flex-1">
          <CellSelect
            attr={{ 'data-effort-select': true }}
            ariaLabel={`${model} 的默认思考档位${by}`}
            value={view.defaultEffort ?? ''}
            options={options}
            onChange={chooseDefault}
          />
        </div>
        {adding ? (
          <InlineEdit
            value=""
            onCommit={addLevel}
            onCancel={() => setAdding(false)}
            ariaLabel={`为 ${model} 新增档位${by}`}
            placeholder="档位名"
            className="h-6 w-20 px-1 font-mono text-[12px]"
          />
        ) : (
          <IconButton
            size="inline"
            variant="ghost"
            data-effort-add
            label={`为 ${model} 新增档位${by}`}
            className="size-5 text-muted opacity-0 transition-opacity group-hover/row:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100 [&_svg]:size-3"
            onClick={() => setAdding(true)}
          >
            <Plus />
          </IconButton>
        )}
      </div>
      <div className="flex min-w-0 items-center">
        <CellSelect
          attr={{ 'data-effort-preset': true }}
          ariaLabel={`${model} 的思考档位预设${by}`}
          value={view.preset?.id ?? ''}
          options={presetOptions}
          onChange={choosePreset}
          muted
          emptyLabel="选择预设"
        />
      </div>
      {view.addedLevels.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1">
          {view.addedLevels.map((level) => (
            <span
              key={level}
              className="inline-flex items-center gap-0.5 rounded border border-border px-1 font-mono text-[12px] text-text-soft"
            >
              {level}
              <IconButton
                size="inline"
                variant="danger-ghost"
                label={`删除档位 ${level}`}
                className="size-4 [&_svg]:size-[10px]"
                onClick={() => removeLevel(level)}
              >
                <X size={10} />
              </IconButton>
            </span>
          ))}
        </div>
      ) : null}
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
}: {
  model: string
  entry: ModelPriceEntry
  custom: ModelPriceCustomEntry | undefined
  presets: ModelEffortPreset[]
  rowSpan: number
  onSave: (inputs: ModelPriceCellInput[]) => void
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
          className="px-1 py-1 align-middle"
        >
          <div className="min-w-0 max-w-[96px]">
            <EffortLine
              model={model}
              view={group.view}
              protocols={group.protocols}
              presets={presets}
              onSave={onSave}
            />
          </div>
        </td>
      ))}
    </>
  )
}
