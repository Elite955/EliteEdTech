import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { api, recordAttendance } from '../api/client'
import StatusBadge from '../components/StatusBadge'
import CompletionEffect from '../components/CompletionEffect'
import JoinClassDialog from '../components/JoinClassDialog'
import ClassResourcesPanel from '../components/ClassResourcesPanel'
import { Icon } from '../components/icons'
import { formatBookingDate } from '../lib/dates'

function SessionCountdown({ startAt }) {
  const [remaining, setRemaining] = useState(() => Math.max(0, new Date(startAt).getTime() - Date.now()))

  useEffect(() => {
    const timer = window.setInterval(() => {
      setRemaining(Math.max(0, new Date(startAt).getTime() - Date.now()))
    }, 1000)
    return () => window.clearInterval(timer)
  }, [startAt])

  if (remaining <= 0) return <span>Session has started</span>
  const seconds = Math.floor(remaining / 1000)
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  const secs = seconds % 60
  return <span>Starts in {hours}h {minutes}m {secs}s</span>
}

export default function SessionHistory() {
  const [sessions, setSessions] = useState(null)
  const [err, setErr] = useState('')
  const [joining, setJoining] = useState(null)
  const [resourcesFor, setResourcesFor] = useState(null)
  const [now, setNow] = useState(Date.now())
  const [retry, setRetry] = useState(0)

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [])

  useEffect(() => {
    let active = true
    const loadSessions = () => {
      api
        .get('/sessions/mine')
        .then((res) => {
          if (active) {
            setSessions(res.sessions || [])
            setErr('')
          }
        })
        .catch((e) => { if (active) setErr(e.message) })
    }
    loadSessions()
    const timer = window.setInterval(loadSessions, 30000)
    window.addEventListener('focus', loadSessions)
    return () => {
      active = false
      window.clearInterval(timer)
      window.removeEventListener('focus', loadSessions)
    }
  }, [retry])

  async function openSession(session) {
    await recordAttendance(session.session_id, 'join')
    setJoining(session)
  }

  async function closeSession() {
    if (joining) await recordAttendance(joining.session_id, 'leave')
    setJoining(null)
  }

  return (
    <div>
      <h1>Session history</h1>
      <p className="page-sub">Attendance, duration and meeting links for every class. Recordings appear only when consent was given.</p>

      {err && sessions !== null && <div className="alert error" role="alert">{err}</div>}

      {sessions === null ? (
        err ? (
          <div className="card empty data-error" role="alert">
            <strong>We couldn’t load your sessions.</strong>
            <p>{err}</p>
            <button
              type="button"
              className="btn small ghost"
              onClick={() => {
                setErr('')
                setRetry((value) => value + 1)
              }}
            >
              Try again
            </button>
          </div>
        ) : (
          <div className="loading" role="status">Loading sessions…</div>
        )
      ) : sessions.length === 0 ? (
        <div className="card empty data-empty">
          <strong>No sessions yet</strong>
          <p>Your scheduled and completed classes will appear here.</p>
          <Link className="btn small" to="/teachers">Browse teachers →</Link>
        </div>
      ) : (
        <div className="slist">
          {sessions.map((s) => {
            const canJoin =
              s.session_id &&
              ['scheduled', 'ongoing'].includes(s.status) &&
              !['cancelled', 'rejected', 'completed'].includes(s.booking_status)
            const canOpenMaterials =
              s.session_id && ['paid', 'completed'].includes(s.booking_status) && s.status !== 'cancelled'
            const live = Boolean(s.start_at && now >= new Date(s.start_at).getTime())
            return (
              <div key={s.booking_id} className="card session-card">
                {s.status === 'completed' && (
                  <CompletionEffect bookingId={s.booking_id} detail={`Class with ${s.teacher?.name || 'your teacher'} is in the books.`} />
                )}
                <div className="spread">
                  <div className="session-summary">
                    <strong>{s.teacher?.name || 'Teacher'}</strong> <StatusBadge status={s.status || 'completed'} />
                    <div className="meta">
                      <span>{formatBookingDate(s.date)}</span>
                      <span>
                        {s.started_at ? new Date(s.started_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '-'}
                        {' - '}
                        {s.ended_at ? new Date(s.ended_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '-'}
                      </span>
                      {s.duration_minutes != null && <span>Duration: {s.duration_minutes} min</span>}
                      {s.attendance_count != null && <span>Attendance: {s.attendance_count}</span>}
                    </div>
                  </div>
                  <div className="session-aside">
                    <div className="session-control">
                      {canJoin && s.start_at && (
                        <span className={`session-timer${live ? ' is-live' : ''}`}>
                          <span className="session-timer-dot" aria-hidden="true" />
                          <SessionCountdown startAt={s.start_at} />
                        </span>
                      )}
                      <div className="session-actions">
                        {canJoin && (
                          <button
                            className="btn small session-join"
                            type="button"
                            disabled={Boolean(s.start_at && now < new Date(s.start_at).getTime())}
                            onClick={() => openSession(s)}
                          >
                            <Icon name="video" size={15} /> Join class
                          </button>
                        )}
                        {canOpenMaterials && (
                          <button className="btn small ghost" type="button" onClick={() => setResourcesFor(s)}>
                            <Icon name="cap" size={15} /> Class materials
                          </button>
                        )}
                        {s.status === 'completed' && s.booking_id && (
                          <Link className="btn small ghost" to={`/feedback?booking=${encodeURIComponent(s.booking_id)}`}>
                            <Icon name="star" size={15} /> Leave feedback
                          </Link>
                        )}
                        {s.recording_url && (
                          <a className="btn small ghost" href={s.recording_url} target="_blank" rel="noreferrer">
                            <Icon name="video" size={15} /> Watch recording
                          </a>
                        )}
                      </div>
                    </div>
                    {!s.recording_url && s.recording_consent && (
                      <p className="session-note"><Icon name="video" size={14} /> Recording will appear after class</p>
                    )}
                    {!s.recording_url && !s.recording_consent && s.status === 'completed' && (
                      <p className="session-note"><Icon name="video" size={14} /> Recording not enabled</p>
                    )}
                  </div>
                </div>
              </div>
            )
          })}
        </div>
      )}
      {joining && <JoinClassDialog session={joining} onClose={closeSession} />}
      {resourcesFor && (
        <div className="join-dialog-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setResourcesFor(null) }}>
          <section className="join-dialog class-resources-dialog" role="dialog" aria-modal="true" aria-labelledby="class-resources-title">
            <div className="join-dialog-head">
              <div>
                <p className="join-dialog-label">Class resources</p>
                <h2 id="class-resources-title">Class materials</h2>
              </div>
              <button type="button" className="icon-button" aria-label="Close class materials" onClick={() => setResourcesFor(null)}>&times;</button>
            </div>
            <p className="join-dialog-meta">{resourcesFor.teacher?.name || 'Your teacher'}{resourcesFor.date ? ` - ${resourcesFor.date}` : ''}</p>
            <ClassResourcesPanel sessionId={resourcesFor.session_id} teacherName={resourcesFor.teacher?.name} />
          </section>
        </div>
      )}
    </div>
  )
}
