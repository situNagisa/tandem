import type {
  ClipboardEvent as ReactClipboardEvent,
  Dispatch,
  KeyboardEvent as ReactKeyboardEvent,
  MutableRefObject,
  SetStateAction,
} from 'react'
import type { ConversationQuote, PreviewSelection } from '@tandem/protocol'
import { ComposerChips } from './ComposerChips'
import { ComposerEditor, type ComposerEditorHandle } from './ComposerEditor'
import type { Completion } from './completion'
import type { Attachment, PastedText } from './composerTypes'

interface ComposerInputAreaProps {
  previewSelections: PreviewSelection[]
  onRemoveSelection: (selection: PreviewSelection) => void
  attachments: Attachment[]
  onRemoveAttachment: (id: string) => void
  replies: ConversationQuote[]
  onRemoveReply: (index: number) => void
  pasted: PastedText[]
  onRemovePasted: (id: string) => void
  text: string
  composing: boolean
  disabled: boolean
  placeholder: string | undefined
  running: boolean
  editorRef: MutableRefObject<ComposerEditorHandle | null>
  elementRef: MutableRefObject<HTMLElement | null>
  composingRef: MutableRefObject<boolean>
  setComposing: Dispatch<SetStateAction<boolean>>
  setCompletion: Dispatch<SetStateAction<Completion | null>>
  onChange: (value: string, caret: number) => void
  onKeyDown: (e: ReactKeyboardEvent<HTMLDivElement>) => void
  onPaste: (e: ReactClipboardEvent<HTMLDivElement>) => void
}

export function ComposerInputArea({
  previewSelections,
  onRemoveSelection,
  attachments,
  onRemoveAttachment,
  replies,
  onRemoveReply,
  pasted,
  onRemovePasted,
  ...editor
}: ComposerInputAreaProps) {
  return (
    <div className="px-3.5 pb-0.5 pt-3">
      <ComposerChips
        previewSelections={previewSelections}
        onRemoveSelection={onRemoveSelection}
        attachments={attachments}
        onRemoveAttachment={onRemoveAttachment}
        replies={replies}
        onRemoveReply={onRemoveReply}
        pasted={pasted}
        onRemovePasted={onRemovePasted}
      />
      <ComposerEditor {...editor} />
    </div>
  )
}
