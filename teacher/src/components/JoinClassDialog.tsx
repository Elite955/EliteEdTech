import { useEffect, useRef, useState, type FormEvent } from 'react'
import { ExternalLink, Video, X } from 'lucide-react'
import { api, getErrorMessage } from '../lib/api'
import { useAuth } from '../auth/useAuth'
import { SharedWhiteboard } from './SharedWhiteboard'
import { ClassResourcesPanel } from './ClassResourcesPanel'
import type { ClassSession } from '../lib/types'

const JITSI_DOMAIN = 'meet.jit.si'

function GoogleMeetLogo({ className = 'h-6 w-6' }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 87.5 72" aria-hidden="true" focusable="false">
      <path fill="#00832d" d="M49.5 36l8.53 9.75 11.47 7.33 2-17.02-2-16.64-11.69 6.44z" />
      <path fill="#0066da" d="M0 51.5V66c0 3.315 2.685 6 6 6h14.5l3-10.96-3-9.54-9.95-3z" />
      <path fill="#e94235" d="M20.5 0L0 20.5l10.55 3 9.95-3 2.95-9.41z" />
      <path fill="#2684fc" d="M20.5 20.5H0v31h20.5z" />
      <path fill="#00ac47" d="M82.6 8.68L69.5 19.42v33.66l13.16 10.79c1.97 1.54 4.85.135 4.85-2.37V11c0-2.535-2.945-3.925-4.91-2.32z" />
      <path fill="#ffba00" d="M49.5 36v15.5h-29V72h43c3.315 0 6-2.685 6-6V53.08z" />
      <path fill="#0066da" d="M63.5 0h-43v20.5h29V36l20-16.57V6c0-3.315-2.685-6-6-6z" />
    </svg>
  )
}

interface JitsiApiOptions {
  roomName: string
  width: string
  height: string
  parentNode: HTMLElement
  jwt?: string
  userInfo?: { displayName: string }
  lang: string
  configOverwrite?: Record<string, unknown>
  interfaceConfigOverwrite?: Record<string, unknown>
}

declare global {
  interface JitsiApiInstance { dispose: () => void; executeCommand?: (command: string, ...args: unknown[]) => void }
  interface Window {
    JitsiMeetExternalAPI?: new (domain: string, options: JitsiApiOptions) => JitsiApiInstance
  }
}

type MeetingReply = {
  status: string
  joinUrl: string | null
  meetingId: string | null
  error: string | null
  jaas?: { domain: string; roomName: string; jwt: string; moderator: boolean } | null
}

const jitsiApiScripts = new Map<string, Promise<void>>()

function loadJitsiApi(domain = JITSI_DOMAIN): Promise<void> {
  if (typeof window.JitsiMeetExternalAPI === 'function') return Promise.resolve()
  if (!jitsiApiScripts.has(domain)) {
    const scriptPromise = new Promise<void>((resolve, reject) => {
      const script = document.createElement('script')
      script.src = `https://${domain}/external_api.js`
      script.async = true
      script.onload = () => resolve()
      script.onerror = () => {
        script.remove()
        reject(new Error('Jitsi could not be loaded.'))
      }
      document.head.appendChild(script)
    }).catch((error: unknown) => {
      jitsiApiScripts.delete(domain)
      throw error
    })
    jitsiApiScripts.set(domain, scriptPromise)
  }
  return jitsiApiScripts.get(domain)!
}

function jitsiRoomName(joinUrl: string | null): string {
  if (!joinUrl) return ''
  try {
    const url = new URL(joinUrl)
    const path = url.pathname.split('/').filter(Boolean)
    return url.protocol === 'https:' && url.hostname === JITSI_DOMAIN && path.length === 1 ? path[0] : ''
  } catch (error) {
    if (error instanceof TypeError) return ''
    throw error
  }
}

function JitsiMeetingFrame({
  roomName,
  displayName,
  jaas,
  onError,
  onApiReady,
}: {
  roomName: string
  displayName?: string
  jaas?: MeetingReply['jaas']
  onError: (message: string) => void
  onApiReady?: (api: JitsiApiInstance) => void
}) {
  const containerRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let active = true
    let meetingApi: JitsiApiInstance | null = null
    const domain = jaas?.domain || JITSI_DOMAIN
    void loadJitsiApi(domain)
      .then(() => {
        if (!active || !containerRef.current) return
        if (!window.JitsiMeetExternalAPI) throw new Error('Jitsi could not be initialized.')
        meetingApi = new window.JitsiMeetExternalAPI(domain, {
          roomName: jaas?.roomName || roomName,
          jwt: jaas?.jwt,
          width: '100%',
          height: '100%',
          parentNode: containerRef.current,
          userInfo: displayName ? { displayName } : undefined,
          lang: 'en',
          configOverwrite: {
            prejoinPageEnabled: false,
            disableDeepLinking: true,
          },
          interfaceConfigOverwrite: {
            TILE_VIEW_MAX_COLUMNS: 2,
            TOOLBAR_BUTTONS: [
              'microphone',
              'camera',
              'desktop',
              'tileview',
              'fullscreen',
              'hangup',
            ],
          },
        })
        onApiReady?.(meetingApi)
      })
      .catch(() => {
        if (active) onError('Jitsi could not open inside the portal. You can open the meeting in a new tab instead.')
      })

    return () => {
      active = false
      meetingApi?.dispose()
    }
  }, [displayName, jaas, onApiReady, onError, roomName])

  return (
    <div
      ref={containerRef}
      className="w-full overflow-hidden rounded-lg bg-slate-950"
      style={{ height: 'min(62dvh, 580px)', minHeight: '320px' }}
      aria-label="Jitsi class meeting"
    />
  )
}

export function JoinClassDialog({
  session,
  onClose,
  onStarted,
  onEnded,
}: {
  session: ClassSession
  onClose: () => void
  onStarted?: () => void
  onEnded?: () => void
}) {
  const { user } = useAuth()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [joinUrl, setJoinUrl] = useState<string | null>(null)
  const [jaas, setJaas] = useState<MeetingReply['jaas']>(null)
  const meetingApiRef = useRef<JitsiApiInstance | null>(null)
  const [ending, setEnding] = useState(false)
  const [status, setStatus] = useState('')
  const [embedError, setEmbedError] = useState('')
  const [manualUrl, setManualUrl] = useState('')
  const [savingManualLink, setSavingManualLink] = useState(false)
  const [manualError, setManualError] = useState('')
  const startedRef = useRef(false)
  const onStartedRef = useRef(onStarted)
  onStartedRef.current = onStarted
  const onEndedRef = useRef(onEnded)
  onEndedRef.current = onEnded
  const roomName = jaas?.roomName || jitsiRoomName(joinUrl)
  const isJitsi = Boolean(roomName)
  const providerName = isJitsi
    ? 'Jitsi Meet'
    : session.meeting_provider === 'zoom'
      ? 'Zoom'
      : session.meeting_provider === 'jitsi'
        ? 'Jitsi Meet'
        : session.meeting_provider === 'manual'
          ? 'Meeting link'
          : 'Google Meet'
  const isGoogleMeet = providerName === 'Google Meet'

  useEffect(() => {
    let active = true
    setEmbedError('')
    async function prepareMeeting() {
      try {
        let started = false
        if (session.status === 'scheduled' && !startedRef.current) {
          try {
            await api(`/teacher/sessions/${session.id}/start`, { method: 'POST' })
            startedRef.current = true
            started = true
          } catch {
            // The meeting request below reports the actionable error if the class
            // cannot start; an already-started session still opens normally.
          }
        }
        const result = await api<MeetingReply>(`/teacher/sessions/${session.id}/meeting`, { method: 'POST' })
        if (!active) return
        if (started) {
          setStatus('ongoing')
          onStartedRef.current?.()
        } else {
          setStatus(result.status)
        }
        if (!result.joinUrl) {
          setError(result.error ?? 'The meeting link is not ready yet. Please try again shortly.')
          return
        }
        setJoinUrl(result.joinUrl)
        setJaas(result.jaas ?? null)
      } catch (err) {
        if (active) setError(getErrorMessage(err))
      } finally {
        if (active) setLoading(false)
      }
    }
    void prepareMeeting()
    return () => { active = false }
  }, [session.id, session.status])

  async function endClass() {
    if (!window.confirm('End this class for everyone? The session will be marked completed.')) return
    setEnding(true)
    try {
      await api(`/teacher/sessions/${session.id}/end`, { method: 'POST' })
      meetingApiRef.current?.executeCommand?.('endConference')
      onEndedRef.current?.()
      onClose()
    } catch (err) {
      setError(getErrorMessage(err))
    } finally {
      setEnding(false)
    }
  }

  async function saveManualLink(event: FormEvent) {
    event.preventDefault()
    const value = manualUrl.trim()
    if (!value) {
      setManualError('Paste a full HTTPS meeting link first.')
      return
    }
    setSavingManualLink(true)
    setManualError('')
    try {
      const result = await api<{ joinUrl: string; warning: string | null }>(
        `/teacher/sessions/${session.id}/meeting-link`,
        { method: 'POST', body: JSON.stringify({ meetingUrl: value }) },
      )
      setJoinUrl(result.joinUrl)
      setJaas(null)
      setError('')
      setStatus('created')
      setLoading(false)
      if (result.warning) setManualError(result.warning)
    } catch (err) {
      setManualError(getErrorMessage(err))
    } finally {
      setSavingManualLink(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/55 p-4"
      role="presentation"
      onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}
    >
      <section className={`w-full ${isJitsi ? 'max-w-[1500px] max-h-[calc(100vh-2rem)] overflow-y-auto' : 'max-w-lg'} rounded-2xl border border-slate-200 bg-white p-6 shadow-xl`} role="dialog" aria-modal="true" aria-labelledby="join-class-title">
        <div className="flex items-start justify-between gap-4">
          <div>
            <p className="text-xs font-medium uppercase tracking-wide text-blue-600">Live class</p>
            <h2 id="join-class-title" className="mt-1 text-xl font-bold text-slate-900">Join your class</h2>
          </div>
          <button type="button" onClick={onClose} aria-label="Close join class dialog" className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600">
            <X size={18} />
          </button>
        </div>

        <p className="mt-2 text-sm text-slate-500">
          {session.student_name ?? 'Student'}
          {session.starts_at ? ` · ${new Date(session.starts_at).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}` : ''}
        </p>

        <div className={`mt-5 ${isJitsi ? '' : 'rounded-xl border border-slate-200 bg-slate-50 p-4'}`}>
          {loading ? (
            <div className="flex flex-col items-center gap-3 py-4 text-sm text-slate-500">
              <span className="spinner" />
              Preparing your meeting…
            </div>
          ) : error ? (
            <div className="space-y-2">
              <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>
              <p className="text-sm text-slate-600">You can close this window and try again, or paste a meeting link you already created.</p>
              <form onSubmit={(event) => void saveManualLink(event)} className="space-y-2 rounded-lg border border-slate-200 bg-white p-3 text-left">
                <label className="block text-xs font-medium text-slate-700" htmlFor="manual-meeting-link">
                  Meeting link (Google Meet, Zoom, Teams, Jitsi)
                </label>
                <input
                  id="manual-meeting-link"
                  type="url"
                  inputMode="url"
                  placeholder="https://meet.google.com/..."
                  value={manualUrl}
                  onChange={(event) => setManualUrl(event.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 outline-none focus:border-blue-500"
                  maxLength={500}
                />
                {manualError && <p className="text-xs text-red-700">{manualError}</p>}
                <button
                  type="submit"
                  disabled={savingManualLink}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs font-medium text-blue-700 hover:bg-blue-100 disabled:opacity-50"
                >
                  {savingManualLink ? 'Saving link…' : 'Use this meeting link'}
                </button>
              </form>
            </div>
          ) : isJitsi ? (
            <div className="grid gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(300px,2fr)]">
              <SharedWhiteboard sessionId={session.id} />
              <div className="min-w-0 space-y-3">
                {embedError ? (
                  <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
                    {embedError}{' '}
                    <a href={joinUrl ?? '#'} target="_blank" rel="noopener noreferrer" className="underline">Open Jitsi in a new tab</a>
                  </p>
                ) : (
                  <JitsiMeetingFrame roomName={roomName} jaas={jaas} displayName={user?.name} onError={setEmbedError} onApiReady={(api) => { meetingApiRef.current = api }} />
                )}
                {!embedError && (
                  <p className="text-xs text-slate-600">
                    To show the board to Jitsi attendees,{' '}
                    <a
                      href={`/classroom/whiteboard/${encodeURIComponent(session.id)}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="font-medium text-blue-700 underline"
                    >
                      open a board-only tab
                    </a>
                    , then use Jitsi’s Share screen control to select that tab.
                  </p>
                )}
              </div>
            </div>
          ) : (
            <div className="space-y-4 text-center">
              <div className="flex items-center gap-3 rounded-lg border border-blue-200 bg-blue-50 p-3 text-left">
                <span className={`grid h-10 w-10 flex-none place-items-center rounded-xl ${isGoogleMeet ? 'border border-slate-200 bg-white' : 'bg-blue-600 text-white'}`}>
                  {isGoogleMeet ? <GoogleMeetLogo /> : <Video size={18} />}
                </span>
                <strong className="text-sm text-slate-900">{providerName} meeting ready</strong>
              </div>
              <a
                href={joinUrl ?? '#'}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-blue-700"
              >
                <ExternalLink size={15} />
                Open {providerName} meeting
              </a>
              <p className="text-sm text-slate-600">{providerName} opens in a new tab. Keep this portal open to return to your session.</p>
            </div>
          )}
        </div>

        {!loading && !error && (
          <div className="mt-4">
            <ClassResourcesPanel sessionId={session.id} studentName={session.student_name} />
          </div>
        )}

        {!loading && (
          <div className="mt-5 flex flex-col gap-2">
            <button
              type="button"
              onClick={() => void endClass()}
              disabled={ending}
              className="w-full rounded-lg border border-red-300 px-4 py-2.5 text-sm font-medium text-red-700 hover:bg-red-50 disabled:opacity-50"
            >
              {ending ? 'Ending class…' : 'End class for everyone'}
            </button>
            <button type="button" onClick={onClose} className="w-full rounded-lg border border-slate-300 px-4 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-50">
              Close
            </button>
          </div>
        )}
        {status === 'creating' && !error && !loading && (
          <p className="mt-3 text-center text-sm text-slate-600">Meeting creation is still in progress. Close and reopen this dialog shortly.</p>
        )}
      </section>
    </div>
  )
}
