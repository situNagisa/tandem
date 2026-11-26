import { useState } from 'react'
import type { Profile, ProfileGroup, ProfileInput, ProfileKey } from '@tandem/protocol'
import { Check, KeyRound, Trash2, TriangleAlert, Wifi } from 'lucide-react'
import { useUiStore } from '../../../store/useUiStore'
import { useNow } from '../../../lib/hooks'
import { cn } from '../../../lib/cn'
import { IconButton } from '../../ui/Button'
import { Tooltip } from '../../ui/Tooltip'
import { groupInputOf, keyInputOf, keyStatus, profileInputOf } from './shared'

/**
 * 分组 Key：每个分组只显示一个 Key（反馈1323#02）。
 * 旧数据里一个分组有多个 Key 时只显示第一个可用的那个；删除只改这一个，
 * 其余 Key 原样回传（服务端按 id 保留），不显示也不删除。
 * 更换 Key 在分组编辑界面里（分组行的铅笔），这里只负责显示、测试与删除。
 */
export function KeysPanel({
  profile,
  group,
  saveProfile,
  testProfile,
}: {
  profile: Profile
  group: ProfileGroup
  /** 工作站模式走账号级 API，本地模式走主机 API（由设置页决定）。 */
  saveProfile: (input: ProfileInput) => Promise<unknown>
  testProfile: (groupId: string, keyId?: string) => Promise<{ ok: boolean; error?: string }>
}) {
  const toast = useUiStore((s) => s.toast)
  const now = useNow(true)
  const [busy, setBusy] = useState(false)
  const [test, setTest] = useState<{ ok: boolean; error?: string } | null>(null)

  const shown: ProfileKey | undefined = group.keys.find((key) => !key.disabled) ?? group.keys[0]
  const status = shown ? keyStatus(shown, now) : null

  /** 只删除当前显示的 Key；其余（旧数据的隐藏 Key）原样保留。 */
  const remove = async () => {
    if (busy || !shown) return
    setBusy(true)
    try {
      const rest = group.keys.filter((key) => key.id !== shown.id).map(keyInputOf)
      const groups = (profile.groups ?? []).map((item) =>
        item.id === group.id ? { ...groupInputOf(item), apiKeys: rest } : groupInputOf(item),
      )
      await saveProfile(profileInputOf(profile, groups))
      setTest(null)
    } catch (err) {
      toast(err instanceof Error ? err.message : '删除 Key 失败', 'error')
    } finally {
      setBusy(false)
    }
  }

  const runTest = async (key: ProfileKey) => {
    try {
      setTest(await testProfile(group.id, key.id))
    } catch (err) {
      setTest({ ok: false, error: err instanceof Error ? err.message : '测试失败' })
    }
  }

  if (!shown) {
    return (
      <div className="flex min-w-0 items-center gap-1.5" data-group-key={group.id}>
        <KeyRound size={12} className="shrink-0 text-text-tertiary" />
        <span className="min-w-0 flex-1 truncate text-[12.5px] text-muted">还没有 Key，分组不可用</span>
      </div>
    )
  }

  return (
    <div className="flex min-w-0 items-center gap-1.5" data-group-key={group.id}>
      <KeyRound size={12} className="shrink-0 text-text-tertiary" />
      <span
        className="min-w-0 flex-1 truncate font-mono text-[12.5px] text-text-soft"
        data-key-masked={shown.apiKeyMasked}
        data-tip={shown.label?.trim() || undefined}
      >
        {shown.apiKeyMasked || '已设置 Key'}
      </span>
      {test && (
        <span
          data-tip={test.ok ? '测试通过' : test.error || '测试失败'}
          className={cn('shrink-0', test.ok ? 'text-text-tertiary' : 'text-danger')}
        >
          {test.ok ? <Check size={11} /> : <TriangleAlert size={11} />}
        </span>
      )}
      <Tooltip
        label={shown.lastError?.trim() || status?.text || ''}
        className={cn('shrink-0 text-[12px] leading-none', status?.tone)}
      >
        <span className="cursor-default" data-key-status="">
          {status?.text}
        </span>
      </Tooltip>
      <span className="flex shrink-0 items-center gap-0.5">
        <IconButton
          size="sm"
          onClick={() => void runTest(shown)}
          label="测试 Key"
          tooltip="测试"
          className="size-6 [&_svg]:size-3"
        >
          <Wifi size={11} />
        </IconButton>
        <IconButton
          size="sm"
          variant="danger-ghost"
          onClick={() => void remove()}
          label="删除 Key"
          tooltip="删除"
          disabled={busy}
          data-key-delete=""
          className="size-6 [&_svg]:size-3"
        >
          <Trash2 size={11} />
        </IconButton>
      </span>
    </div>
  )
}
