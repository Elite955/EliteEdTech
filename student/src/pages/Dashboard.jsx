import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { api, recordAttendance } from '../api/client'
import { useAuth } from '../context/AuthContext'
import { startRazorpayCheckout } from '../lib/razorpay'
import { playUiSound } from '../lib/sound'
import StatusBadge from '../components/StatusBadge'
import JoinClassDialog from '../components/JoinClassDialog'
import { Icon } from '../components/icons'

export default function Dashboard() {
  const { user } = useAuth()
  const [bookings, setBookings] = useState(null)
  const [sessions, setSessions] = useState(null)
  const [payingId, setPayingId] = useState(null)
  const [joining, setJoining] = useState(null)
  const [error, setError] = useState('')

  const load = () => {
    setError('')
    Promise.all([api.get('/bookings/mine'), api.get('/sessions/mine')])
      .then(([bookingResponse, sessionResponse]) => {
        setBookings(bookingResponse.bookings || [])
        setSessions(sessionResponse.sessions || [])
      })
      .catch((e) => setError(e.message))
  }

  useEffect(() => {
    load()
  }, [])

  async function payNow(booking) {
    setPayingId(booking.id)
    setError('')
    try {
      const result = await startRazorpayCheckout(booking, user, { onSuccess: load })
      if (result instanceof Error) setError(`Payment verification failed: ${result.message}`)
    } catch (e) {
      setError(e.message)
      playUiSound('error')
    } finally {
      setPayingId(null)
    }
  }

  const all = bookings || []
  const pending = all.filter((b) => b.status === 'pending').length
  const awaiting = all.filter((b) => b.status === 'approved').length
  const firstName = user?.name?.trim().split(/\s+/)[0] || 'there'
  const upcoming = all
    .filter((b) => ['approved', 'paid'].includes(b.status))
    .sort((a, b) => `${a.date}${a.start_time}`.localeCompare(`${b.date}${b.start_time}`))
    .slice(0, 3)
  const sessionByBooking = new Map((sessions || []).map((s) => [s.booking_id, s]))

  async function openSession(session) {
    await recordAttendance(session.session_id, 'join')
    setJoining(session)
  }

  async function closeSession() {
    if (joining) await recordAttendance(joining.session_id, 'leave')
    setJoining(null)
  }

  return (
    <div className="dashboard-page">
      <header className="dashboard-welcome">
        <div>
          <p className="dashboard-kicker">Student overview</p>
          <h1 className="dashboard-title">Welcome back, {firstName}.</h1>
          <p className="dashboard-description">Your lessons, bookings, and next steps—all in one place.</p>
        </div>
        <Link className="btn dashboard-browse-cta" to="/teachers">
          <Icon name="search" size={17} /> Browse teachers <span aria-hidden="true">→</span>
        </Link>
      </header>
      {error && (bookings !== null || sessions !== null) && <div className="alert error" role="alert">{error}</div>}

      <section className="cards stats dashboard-stats" aria-label="Learning overview">
        <article className="card stat dashboard-stat dashboard-stat--pending">
          <span className="dashboard-stat-icon"><Icon name="calendar" size={19} /></span>
          <div className="num">{bookings === null ? '…' : pending}</div>
          <div className="lbl">Pending teacher approval</div>
          <Link className="dashboard-stat-link" to="/bookings">View bookings <span aria-hidden="true">→</span></Link>
        </article>
        <article className="card stat dashboard-stat dashboard-stat--payment">
          <span className="dashboard-stat-icon"><Icon name="card" size={19} /></span>
          <div className="num">{bookings === null ? '…' : awaiting}</div>
          <div className="lbl">Approved, awaiting payment</div>
          {awaiting > 0 ? (
            <button
              type="button"
              className="link-button dashboard-stat-link"
              disabled={payingId !== null}
              onClick={() => payNow(all.find((booking) => booking.status === 'approved'))}
            >
              {payingId ? 'Opening checkout…' : <>Pay now <span aria-hidden="true">→</span></>}
            </button>
          ) : (
            <Link className="dashboard-stat-link" to="/bookings">View bookings <span aria-hidden="true">→</span></Link>
          )}
        </article>
        <article className="card stat dashboard-stat dashboard-stat--sessions">
          <span className="dashboard-stat-icon"><Icon name="video" size={19} /></span>
          <div className="num">{sessions?.length ?? '…'}</div>
          <div className="lbl">Completed sessions</div>
          <Link className="dashboard-stat-link" to="/sessions">Session history <span aria-hidden="true">→</span></Link>
        </article>
      </section>

      <section className="dashboard-upcoming" aria-labelledby="dashboard-upcoming-title">
        <div className="dashboard-section-heading">
          <div>
            <p className="dashboard-kicker">Your schedule</p>
            <h2 id="dashboard-upcoming-title">Up next</h2>
          </div>
          <Link to="/bookings">All bookings <span aria-hidden="true">→</span></Link>
        </div>
        <div className="slist dashboard-appointments">
          {bookings === null ? (
            error ? (
              <div className="card dashboard-loading dashboard-load-error" role="alert">
                <strong>We couldn’t load your classes.</strong>
                <p>{error}</p>
                <button type="button" className="link-button" onClick={load}>Try again →</button>
              </div>
            ) : (
              <div className="card dashboard-loading" role="status">Loading your upcoming classes…</div>
            )
          ) : upcoming.length === 0 ? (
            <div className="card empty dashboard-empty">
              <span className="dashboard-empty-icon"><Icon name="calendar" size={23} /></span>
              <div>
                <strong>No confirmed classes yet</strong>
                <p>Find a teacher and request a time for your first lesson.</p>
              </div>
              <Link className="btn small" to="/teachers">Browse teachers <span aria-hidden="true">→</span></Link>
            </div>
          ) : (
            upcoming.map((b) => {
              const session = sessionByBooking.get(b.id)
              return (
                <article key={b.id} className="card session-card dashboard-appointment">
                  <div className="dashboard-appointment-details">
                    <div className="dashboard-appointment-title">
                      <strong>{b.teacher?.name || 'Teacher'}</strong>{' '}
                      <StatusBadge status={b.status} />
                    </div>
                    <div className="dashboard-appointment-meta">
                      <span>
                        {b.date} · {b.start_time}–{b.end_time} · ₹{b.amount}
                      </span>
                    </div>
                  </div>
                  <div className="dashboard-appointment-actions">
                    {b.status === 'approved' && (
                      <button
                        className="btn small"
                        type="button"
                        disabled={payingId === b.id}
                        onClick={() => payNow(b)}
                      >
                        {payingId === b.id ? 'Opening checkout…' : 'Pay now'}
                      </button>
                    )}
                    {session?.session_id && (session.meeting_url || b.status === 'paid') && (
                      <button
                        className="btn small ghost"
                        type="button"
                        onClick={() => openSession(session)}
                      >
                        Join class
                      </button>
                    )}
                  </div>
                </article>
              )
            })
          )}
        </div>
      </section>
      {joining && <JoinClassDialog session={joining} onClose={closeSession} />}
    </div>
  )
}
