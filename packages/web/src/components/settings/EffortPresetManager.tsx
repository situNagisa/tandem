import { useEffect, useState } from 'react'
import { X } from 'lucide-react'
import type {
  ModelEffortLevel,
  ModelEffortPreset,
  ModelEffortPresetInput,
  ModelEffortShape,
} from '@tandem/protocol'
import { api, type EffortPresetAffected } from '../../lib/api'
import { cn } from '../../lib/cn'
import { EFFORT_SHAPE_LABEL } from '../../lib/modelPrices'
import type { HostConfig } from '../../lib/types'
import { useUiStore } from '../../store/useUiStore'
import { Button, IconButton } from '../ui/Button'
import { ConfirmAction } from '../ui/ConfirmAction'
import { Input } from '../ui/Controls'
import { MenuSelect } from '../ui/Menu'
import { Modal } from '../ui/Modal'
import { SettingRow } from '../ui/SettingRow'
import { Spinner } from '../ui/Spinner'

interface LevelRow {
  level: string
  label: string
  budget: string
}

const EMPTY_ROW: LevelRow = { level: '', label: '', budget: '' }

const SHAPES = Object.keys(EFFORT_SHAPE_LABEL) as ModelEffortShape[]

function rowsOf(preset: ModelEffortPreset): LevelRow[] {
  return preset.levels.map((level) => ({
    level,
    label: preset.labels[level] ?? '',
    budget: preset.budgets?.[level] !== undefined ? String(preset.budgets[level]) : '',
  }))
}

/** 表单 → 请求体；只做能在这里说清楚的校验，其余由服务端校验并显示原因。 */
function buildInput(
  name: string,
  shape: ModelEffortShape,
  rows: LevelRow[],
): { input: ModelEffortPresetInput } | { error: string } {
  const levels: ModelEffortLevel[] = []
  const labels: Partial<Record<ModelEffortLevel, string>> = {}
  const budgets: Partial<Record<ModelEffortLevel, number>> = {}
  for (const row of rows) {
    const level = row.level.trim()
    const label = row.label.trim()
    const budget = row.budget.trim()
    if (!level && !label && !budget) continue
    if (!level) return { error: '有一行档位没有填名字' }
    levels.push(level)
    if (label) labels[level] = label
    if (budget) {
      const parsed = Number(budget)
      if (!Number.isInteger(parsed) || parsed <= 0) return { error: `档位 ${level} 的预算要是正整数` }
      budgets[level] = parsed
    }
  }
  return {
    input: {
      name: name.trim(),
      shape,
      levels,
      labels,
      ...(shape === 'anthropic-budget' ? { budgets } : {}),
    },
  }
}

/**
 * 思考档位预设的增删改查（MODEL-46）：新增（选形状）、改名、改档位与显示名、预算形状下每档的预算、删除。
 * 改了预设，引用它的模型立刻跟着变；受影响的模型由调用方列在价格页顶部。
 */
export function EffortPresetManager({
  open,
  newRequest = 0,
  host,
  presets,
  onClose,
  onPresets,
  onAffected,
}: {
  open: boolean
  /** 价格页的档位下拉里点「新增预设」时加一：直接进入新增表单。 */
  newRequest?: number
  host: HostConfig
  presets: ModelEffortPreset[]
  onClose: () => void
  onPresets: (presets: ModelEffortPreset[]) => void
  onAffected: (affected: EffortPresetAffected[]) => void
}) {
  const toast = useUiStore((s) => s.toast)
  const [selected, setSelected] = useState<string | 'new' | null>(null)
  const [name, setName] = useState('')
  const [shape, setShape] = useState<ModelEffortShape>('anthropic-budget')
  const [rows, setRows] = useState<LevelRow[]>([])
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [deleting, setDeleting] = useState(false)

  const current = selected && selected !== 'new' ? presets.find((item) => item.id === selected) : undefined
  const budgetShape = shape === 'anthropic-budget'

  const choose = (preset: ModelEffortPreset) => {
    setSelected(preset.id)
    setName(preset.name)
    setShape(preset.shape)
    setRows(rowsOf(preset))
    setError('')
  }
  const startNew = () => {
    setSelected('new')
    setName('')
    setShape('anthropic-budget')
    setRows([{ ...EMPTY_ROW }])
    setError('')
  }
  useEffect(() => {
    if (newRequest === 0) return
    setSelected('new')
    setName('')
    setShape('anthropic-budget')
    setRows([{ ...EMPTY_ROW }])
    setError('')
  }, [newRequest])
  const setRow = (index: number, patch: Partial<LevelRow>) => {
    setRows((prev) => prev.map((row, i) => (i === index ? { ...row, ...patch } : row)))
  }

  const save = async () => {
    if (saving || selected === null) return
    const built = buildInput(name, shape, rows)
    if ('error' in built) {
      setError(built.error)
      return
    }
    setSaving(true)
    setError('')
    try {
      if (selected === 'new') {
        const { preset } = await api.createEffortPreset(host, built.input)
        onPresets([...presets, preset])
        choose(preset)
        toast('预设已新增', 'success')
      } else {
        const result = await api.updateEffortPreset(host, selected, built.input)
        onPresets(presets.map((item) => (item.id === result.preset.id ? result.preset : item)))
        onAffected(result.affected)
        choose(result.preset)
        toast('预设已保存，引用它的模型已跟着更新', 'success')
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败')
    } finally {
      setSaving(false)
    }
  }

  const remove = async () => {
    if (!current) return false
    const result = await api.deleteEffortPreset(host, current.id)
    onPresets(result.presets)
    onAffected(result.affected)
    setSelected(null)
    setRows([])
    setName('')
    toast('预设已删除', 'success')
    return true
  }

  return (
    <>
      <Modal
        open={open}
        onClose={onClose}
        ariaLabel="管理思考档位预设"
        title="管理思考档位预设"
        description="预设决定档位发在哪个字段、这个模型有哪些档位；改了预设，引用它的模型立刻跟着变。"
        className="max-w-3xl"
        footer={
          <Button variant="ghost" onClick={onClose}>
            关闭
          </Button>
        }
      >
        <div className="grid gap-3 sm:grid-cols-[200px_minmax(0,1fr)]">
          <div className="space-y-1">
            {presets.map((preset) => (
              <button
                key={preset.id}
                data-raw-button
                type="button"
                onClick={() => choose(preset)}
                aria-pressed={selected === preset.id}
                className={cn(
                  'flex w-full min-w-0 flex-col rounded-md px-2 py-1 text-left outline-none transition-colors hover:bg-[var(--t-bg-hover)] focus-visible:outline-2 focus-visible:outline-[var(--t-focus-ring)]',
                  selected === preset.id && 'bg-[var(--t-bg-active)]',
                )}
              >
                <span className="min-w-0 truncate text-[13px] text-text">{preset.name}</span>
                <span className="text-[11.5px] text-muted">{EFFORT_SHAPE_LABEL[preset.shape]}</span>
              </button>
            ))}
            <Button size="inline" variant="secondary" onClick={startNew} className="w-full">
              新增预设
            </Button>
          </div>

          {selected === null ? (
            <p className="text-[13px] leading-5 text-muted">选择一份预设，或新增一份。</p>
          ) : (
            <div className="min-w-0 space-y-2">
              <SettingRow label="名字" htmlFor="effort-preset-name" stacked wide>
                <Input
                  id="effort-preset-name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="例如：anthropic"
                />
              </SettingRow>
              {selected === 'new' ? (
                <SettingRow label="请求形状" stacked wide>
                  <MenuSelect
                    value={shape}
                    onChange={(next) => setShape(next as ModelEffortShape)}
                    aria-label="请求形状"
                    options={SHAPES.map((value) => ({ value, label: EFFORT_SHAPE_LABEL[value] }))}
                  />
                </SettingRow>
              ) : (
                <p className="text-[12px] leading-4 text-muted">
                  请求形状：{EFFORT_SHAPE_LABEL[shape]}（新增后不能改）
                </p>
              )}

              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-[12.5px]">
                  <thead>
                    <tr className="border-b border-border text-[12px] text-muted">
                      <th className="px-1.5 py-1 text-left font-medium">档位名</th>
                      <th className="px-1.5 py-1 text-left font-medium">显示名</th>
                      {budgetShape ? (
                        <th className="px-1.5 py-1 text-left font-medium">预算（token）</th>
                      ) : null}
                      <th className="w-6" />
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((row, index) => (
                      <tr key={index} className="border-b border-border/60">
                        <td className="px-1 py-1">
                          <Input
                            size="sm"
                            value={row.level}
                            onChange={(e) => setRow(index, { level: e.target.value })}
                            aria-label={`第 ${index + 1} 行的档位名`}
                            className="font-mono"
                          />
                        </td>
                        <td className="px-1 py-1">
                          <Input
                            size="sm"
                            value={row.label}
                            onChange={(e) => setRow(index, { label: e.target.value })}
                            aria-label={`第 ${index + 1} 行的显示名`}
                            placeholder="可不填，显示档位名"
                          />
                        </td>
                        {budgetShape ? (
                          <td className="px-1 py-1">
                            <Input
                              size="sm"
                              value={row.budget}
                              onChange={(e) => setRow(index, { budget: e.target.value })}
                              aria-label={`第 ${index + 1} 行的预算`}
                              placeholder={row.level.trim() === 'off' ? '关不需要' : '正整数'}
                              className="font-mono"
                            />
                          </td>
                        ) : null}
                        <td className="px-1 py-1 text-right">
                          <IconButton
                            size="inline"
                            variant="danger-ghost"
                            label={`删除第 ${index + 1} 行`}
                            onClick={() => setRows((prev) => prev.filter((_, i) => i !== index))}
                          >
                            <X size={12} />
                          </IconButton>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <Button size="inline" variant="ghost" onClick={() => setRows((prev) => [...prev, { ...EMPTY_ROW }])}>
                添加档位
              </Button>

              {error ? <p className="text-[12px] leading-4 text-danger">{error}</p> : null}

              <div className="flex items-center gap-1.5">
                <Button variant="primary" onClick={() => void save()} disabled={saving}>
                  {saving ? <Spinner size={12} /> : null}
                  {selected === 'new' ? '新增' : '保存'}
                </Button>
                <span className="flex-1" />
                {current ? (
                  <Button variant="danger-ghost" onClick={() => setDeleting(true)} disabled={saving}>
                    删除
                  </Button>
                ) : null}
              </div>
            </div>
          )}
        </div>
      </Modal>
      <ConfirmAction
        open={deleting && !!current}
        title={`删除预设「${current?.name ?? ''}」`}
        description="引用它的模型会失去这份预设：手填的默认档若不在剩下的档位里也会失效，受影响的模型会列在价格页顶部。"
        confirmLabel="删除预设"
        danger
        onConfirm={remove}
        onClose={() => setDeleting(false)}
      />
    </>
  )
}
