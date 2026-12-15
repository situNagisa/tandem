import { useEffect, useRef, useState } from 'react'
import { cn } from '../../lib/cn'

export interface InlineEditProps {
  /** 进入编辑时的初始内容。 */
  value: string
  /** Enter 或失焦时提交一次，提交的是输入框里的原文；Esc 取消。 */
  onCommit: (value: string) => void
  onCancel?: () => void
  ariaLabel: string
  className?: string
  placeholder?: string
}

/** 就地编辑：进入时聚焦并全选，Enter 或失焦提交且只提交一次，Esc 取消。 */
export function InlineEdit({
  value,
  onCommit,
  onCancel,
  ariaLabel,
  className,
  placeholder,
}: InlineEditProps) {
  const ref = useRef<HTMLInputElement>(null)
  const [draft, setDraft] = useState(value)
  const settled = useRef(false)
  useEffect(() => {
    ref.current?.focus()
    ref.current?.select()
  }, [])
  const commit = () => {
    if (settled.current) return
    settled.current = true
    onCommit(draft)
  }
  const cancel = () => {
    if (settled.current) return
    settled.current = true
    onCancel?.()
  }
  return (
    <input
      ref={ref}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onClick={(e) => e.stopPropagation()}
      onBlur={commit}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Enter') {
          e.preventDefault()
          commit()
        } else if (e.key === 'Escape') {
          e.preventDefault()
          cancel()
        }
      }}
      placeholder={placeholder}
      className={cn(
        'h-7 min-w-0 rounded-md border border-border-strong bg-surface px-1.5 text-[13px] outline-none',
        className,
      )}
      aria-label={ariaLabel}
    />
  )
}
