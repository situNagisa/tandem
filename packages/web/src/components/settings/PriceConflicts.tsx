import type { ModelPriceConflict, ModelPricePreview } from '@tandem/protocol'
import { tierLabel } from '../../lib/modelPrices'
import { Button } from '../ui/Button'
import { money, tokenText, VALUE_FIELD_LABEL } from './PriceCell'

export type ConflictChoice = 'keep' | 'remote'

/** 冲突的键：`<模型名>|<格子键>`；格子键是数值格的 field（有档位时 `field:tierId`）。 */
export function conflictKey(conflict: ModelPriceConflict): string {
  const cell = conflict.cell
  return `${conflict.model}|${cell.tier ? `${cell.field}:${cell.tier}` : cell.field}`
}

/** 刷新预览里的冲突（MODEL-41）：手填值 → 远端值，每处两个选择（保留手填 / 采用远端）。 */
export function PriceConflicts({
  conflicts,
  preview,
  choices,
  onChoose,
}: {
  conflicts: ModelPriceConflict[]
  preview: ModelPricePreview
  choices: Record<string, ConflictChoice>
  onChoose: (key: string, choice: ConflictChoice) => void
}) {
  return (
    <div className="space-y-1.5 rounded-lg border border-warning/40 bg-bg/40 p-2.5" data-price-conflicts>
      <p className="text-[12px] leading-4 text-text-soft">
        下面这些手填值与这次刷新后的远端值不同，每一处都要选择保留手填还是采用远端：
      </p>
      {conflicts.map((conflict) => {
        const key = conflictKey(conflict)
        const choice = choices[key]
        const cell = conflict.cell
        const after = preview.models.find((entry) => entry.model === conflict.model)
        const source = conflict.remoteSource === 'official' ? '官方' : 'LiteLLM'
        const token = cell.field === 'maxOutputTokens' || cell.field === 'contextWindow'
        const tier = cell.tier ? after?.tiers?.find((item) => item.id === cell.tier) : undefined
        let label = VALUE_FIELD_LABEL[cell.field]
        if (tier) {
          label += ` ${tierLabel(tier, after?.contextWindow)}`
        }
        const manualText = token ? tokenText(conflict.manual) : money(conflict.manual)
        const remoteText =
          conflict.remote === undefined
            ? '—'
            : token
              ? tokenText(conflict.remote)
              : money(conflict.remote)
        return (
          <div
            key={key}
            data-price-conflict={key}
            className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] leading-5"
          >
            <span className="min-w-0 truncate font-mono text-text" data-tip={conflict.model}>
              {conflict.model}
            </span>
            <span className="text-muted">{label}</span>
            <span className="inline-flex items-baseline gap-1 font-mono tabular-nums">
              <s className="text-muted">{manualText}</s>
              <span className="text-muted">→</span>
              <span className={remoteText === '—' ? 'text-muted' : 'text-text'}>{remoteText}</span>
            </span>
            <span className="text-muted">（{source}）</span>
            <span className="flex-1" />
            <Button
              size="inline"
              variant={choice === 'keep' ? 'secondary' : 'ghost'}
              aria-pressed={choice === 'keep'}
              data-price-choice="keep"
              onClick={() => onChoose(key, 'keep')}
            >
              保留手填
            </Button>
            <Button
              size="inline"
              variant={choice === 'remote' ? 'secondary' : 'ghost'}
              aria-pressed={choice === 'remote'}
              data-price-choice="remote"
              onClick={() => onChoose(key, 'remote')}
            >
              采用远端
            </Button>
          </div>
        )
      })}
    </div>
  )
}
