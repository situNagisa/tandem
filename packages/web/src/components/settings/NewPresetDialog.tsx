import { useEffect, useState } from 'react'
import type { ModelEffortPreset, ModelEffortShape } from '@tandem/protocol'
import { api } from '../../lib/api'
import type { HostConfig } from '../../lib/types'
import { Button } from '../ui/Button'
import { Input } from '../ui/Controls'
import { Modal } from '../ui/Modal'
import { Spinner } from '../ui/Spinner'

/** 新增预设（MODEL-46）：只填名字，提交即新增；档位先为空，之后在模型的下拉里用「新增档位」补。 */
export function NewPresetDialog({
  open,
  host,
  shape,
  onClose,
  onCreated,
}: {
  open: boolean
  host: HostConfig
  /** 新预设的请求形状：与打开它的那个单元格当前用的预设相同。 */
  shape: ModelEffortShape
  onClose: () => void
  onCreated: (preset: ModelEffortPreset) => void
}) {
  const [name, setName] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!open) return
    setName('')
    setError('')
    setSaving(false)
  }, [open])

  const submit = async () => {
    if (saving) return
    const trimmed = name.trim()
    if (!trimmed) {
      setError('预设名称不能为空')
      return
    }
    setSaving(true)
    try {
      const { preset } = await api.createEffortPreset(host, { name: trimmed, shape, levels: [] })
      onCreated(preset)
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : '新增失败')
      setSaving(false)
    }
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="新增预设"
      className="max-w-sm"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={saving}>
            取消
          </Button>
          <Button
            variant="primary"
            data-new-preset-confirm
            onClick={() => void submit()}
            disabled={saving}
          >
            {saving ? <Spinner size={12} /> : null}
            新增
          </Button>
        </>
      }
    >
      <label className="block text-[13px] leading-5 text-text-soft" htmlFor="new-preset-name">
        名字
      </label>
      <Input
        id="new-preset-name"
        className="mt-1 w-full"
        value={name}
        placeholder="例如：anthropic"
        onChange={(e) => {
          setName(e.target.value)
          setError('')
        }}
        onKeyDown={(e) => {
          if (e.key !== 'Enter') return
          e.preventDefault()
          void submit()
        }}
      />
      {error ? <p className="mt-1.5 text-[12px] leading-5 text-danger">{error}</p> : null}
    </Modal>
  )
}
