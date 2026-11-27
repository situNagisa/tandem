import { useEffect, useMemo, useState } from 'react'
import { ArrowUpRight, TriangleAlert } from 'lucide-react'
import { Spinner } from './ui/Spinner'
import type { ExternalSource, Message, Session } from '@tandem/protocol'
import { api } from '../lib/api'
import { useAppStore } from '../store/useAppStore'
import { useUiStore } from '../store/useUiStore'
import { navigate } from '../lib/router'
import { defaultChoiceFor } from '../lib/profileModels'
import type { ToolResultBlock } from '../lib/types'
import { ExternalSessionPanel } from './ExternalSessionPanel'
import { ReadOnlySessionView } from './readonly/ReadOnlySessionView'
import { Button } from './ui/Button'
import { Card } from './ui/Card'

const SOURCE_LABEL: Record<ExternalSource, string> = {
  'claude-code': 'Claude Code',
  codex: 'Codex',
}

function collectToolResults(messages: Message[]): Record<string, ToolResultBlock> {
  const map: Record<string, ToolResultBlock> = {}
  for (const m of messages) {
    for (const block of m.content) {
      if (block.type === 'tool_result') map[block.toolUseId] = block
    }
  }
  return map
}

/**
 * 外部会话只读页：对话区用统一只读视图，输入框位置换成"导入后继续"的说明。
 * 原始文件只读，导入才会复制出 Tandem 会话。
 */
export function ExternalSessionView({
  hostId,
  source,
  externalId,
}: {
  hostId: string
  source: ExternalSource
  externalId: string
}) {
  const host = useAppStore((s) => s.hosts.find((h) => h.id === hostId) ?? null)
  const runtime = useAppStore((s) => s.runtimes[hostId])
  const item = useAppStore(
    (s) =>
      s.externalSessions[hostId]?.find((x) => x.source === source && x.id === externalId) ??
      s.runtimes[hostId]?.externalSessions.find(
        (x) => x.source === source && x.id === externalId,
      ) ??
      null,
  )
  const refreshExternalSessions = useAppStore((s) => s.refreshExternalSessions)
  const importExternalSession = useAppStore((s) => s.importExternalSession)
  const toast = useUiStore((s) => s.toast)
  const openSettings = useUiStore((s) => s.openSettings)
  const panelOpen = useUiStore((s) => s.panelOpen)
  const setPanelOpen = useUiStore((s) => s.setPanelOpen)

  const [session, setSession] = useState<Session | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [importing, setImporting] = useState(false)

  useEffect(() => {
    if (!runtime?.externalLoaded && !runtime?.externalLoading) {
      void refreshExternalSessions(hostId)
    }
  }, [hostId, runtime?.externalLoaded, runtime?.externalLoading, refreshExternalSessions])

  useEffect(() => {
    if (!host) return
    let cancelled = false
    setLoading(true)
    setError(null)
    setSession(null)
    api
      .externalSession(host, source, externalId)
      .then((value) => {
        if (cancelled) return
        setSession(value)
        setLoading(false)
      })
      .catch((err) => {
        if (cancelled) return
        setError(err instanceof Error ? err.message : '读取外部会话失败')
        setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [host, source, externalId])

  const toolResults = useMemo(
    () => (session ? collectToolResults(session.messages) : {}),
    [session],
  )
  const importedSessionId = item?.importedSessionId
  const profiles = runtime?.profiles ?? []
  const label = SOURCE_LABEL[source]

  const continueInTandem = async () => {
    if (importedSessionId) {
      navigate({ kind: 'session', hostId, sessionId: importedSessionId })
      return
    }
    if (importing) return
    const profile = profiles[0]
    if (!profile) {
      toast('先在设置里添加一个账号，再导入会话', 'error')
      openSettings('profiles')
      return
    }
    const choice = defaultChoiceFor(profile)
    setImporting(true)
    await importExternalSession(hostId, source, externalId, {
      profileId: profile.id,
      ...(choice?.groupId ? { groupId: choice.groupId } : {}),
      ...(choice?.model ? { model: choice.model } : {}),
    })
    setImporting(false)
  }

  return (
    <ReadOnlySessionView
      view="external"
      data={{
        key: `external:${source}:${externalId}`,
        messages: session?.messages ?? [],
        turns: session?.turns ?? [],
        loading,
        toolResults,
        ...(session?.cwd ? { cwd: session.cwd } : {}),
        emptyText: error ?? '这个会话没有可显示的消息。',
      }}
      footer={
        <div className="shrink-0 border-t border-border bg-bg px-4 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-2.5 md:px-6 md:pb-5">
          <Card className="mx-auto flex w-full max-w-[760px] flex-col gap-2 sm:flex-row sm:items-center sm:gap-3">
            {error ? (
              <p className="flex min-w-0 flex-1 items-start gap-2 text-[13px] leading-5 text-danger">
                <TriangleAlert size={13} className="mt-0.5 shrink-0" />
                {error}
              </p>
            ) : (
              <p className="min-w-0 flex-1 text-[13px] leading-5 text-text-soft">
                {label} 原始会话，仅只读查看。导入后可在 Tandem 中继续对话，原文件不会被修改。
              </p>
            )}
            <Button
              variant={importedSessionId ? 'secondary' : 'primary'}
              onClick={() => void continueInTandem()}
              disabled={importing}
              className="min-h-10 shrink-0 px-3.5 sm:min-h-[32px]"
            >
              {importing && <Spinner size={14} />}
              {importedSessionId ? '已在 Tandem 中继续 · 打开' : '在 Tandem 中继续'}
              {!importing && <ArrowUpRight size={14} />}
            </Button>
          </Card>
        </div>
      }
      {...(panelOpen && session && !loading
        ? {
            panel: (
              <div className="anim-fade-in shrink-0">
                <ExternalSessionPanel
                  session={session}
                  source={source}
                  onClose={() => setPanelOpen(false)}
                />
              </div>
            ),
          }
        : {})}
    />
  )
}
