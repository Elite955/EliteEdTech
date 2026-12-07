import { useEffect, useRef, useState, type FormEvent, type RefObject } from 'react'
import {
  AlertTriangle, BookOpen, Calendar, CheckCircle2, ExternalLink, Save, User, X,
} from 'lucide-react'
import { useAuth } from '../auth/useAuth'
import { api, getErrorMessage } from '../lib/api'
import { playUiSound } from '../lib/sound'
import type { GoogleCalendarStatus, TeacherProfile } from '../lib/types'

export type ProfileDialogNotice = { type: 'success' | 'error'; message: string }

interface ProfileDialogProps {
  onClose: () => void
  returnFocusRef?: RefObject<HTMLButtonElement | null>
  initialNotice?: ProfileDialogNotice | null
}

export function ProfileDialog({ onClose, returnFocusRef, initialNotice = null }: ProfileDialogProps) {
  const { updateUser } = useAuth()
  const [profile, setProfile] = useState<TeacherProfile | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const [calendarStatus, setCalendarStatus] = useState<GoogleCalendarStatus | null>(null)
  const [calendarLoading, setCalendarLoading] = useState(true)
  const [calendarBusy, setCalendarBusy] = useState(false)
  const [calendarError, setCalendarError] = useState('')
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  const [bio, setBio] = useState('')
  const [subjects, setSubjects] = useState('')
  const nameRef = useRef<HTMLInputElement>(null)
  const previousFocus = useRef<HTMLElement | null>(null)

  useEffect(() => {
    previousFocus.current = returnFocusRef?.current ?? (document.activeElement as HTMLElement | null)
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'

    let active = true
    async function load() {
      try {
        const data = await api<{ profile: TeacherProfile }>('/teacher/profile')
        if (!active) return
        setProfile(data.profile)
        setName(data.profile.name ?? '')
        setPhone(data.profile.phone ?? '')
        setBio(data.profile.bio ?? '')
        setSubjects((data.profile.subjects ?? []).join(', '))
      } catch (err) {
        if (active) setError(getErrorMessage(err))
      } finally {
        if (active) setLoading(false)
      }
    }
    void load()

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => {
      active = false
      document.body.style.overflow = previousOverflow
      window.removeEventListener('keydown', handleKeyDown)
      previousFocus.current?.focus()
    }
  }, [])

  useEffect(() => {
    let active = true
    async function loadCalendar() {
      try {
        const data = await api<GoogleCalendarStatus>('/teacher/integrations/google/status')
        if (active) setCalendarStatus(data)
      } catch (err) {
        if (active) setCalendarError(getErrorMessage(err))
      } finally {
        if (active) setCalendarLoading(false)
      }
    }
    void loadCalendar()
    return () => { active = false }
  }, [])

  useEffect(() => {
    if (!initialNotice) return
    if (initialNotice.type === 'success') {
      setSuccess(initialNotice.message)
      playUiSound('success')
    } else {
      setError(initialNotice.message)
      playUiSound('error')
    }
  }, [initialNotice])

  useEffect(() => {
    if (!loading) nameRef.current?.focus()
  }, [loading])

  function closeDialog() {
    if (saving) return
    onClose()
  }

  async function connectGoogleCalendar() {
    setCalendarBusy(true)
    setCalendarError('')
    setError('')
    setSuccess('')
    try {
      const data = await api<{ authUrl: string }>('/teacher/integrations/google/connect')
      if (!data.authUrl) throw new Error('Google did not return a connection URL.')
      window.location.assign(data.authUrl)
    } catch (err) {
      setCalendarError(getErrorMessage(err))
      playUiSound('error')
      setCalendarBusy(false)
    }
  }

  async function disconnectGoogleCalendar() {
    if (!window.confirm('Disconnect Google Calendar? New paid classes will not receive a Meet link until you reconnect.')) return
    setCalendarBusy(true)
    setCalendarError('')
    setError('')
    setSuccess('')
    try {
      await api('/teacher/integrations/google/disconnect', { method: 'POST' })
      const data = await api<GoogleCalendarStatus>('/teacher/integrations/google/status')
      setCalendarStatus(data)
      setSuccess('Google Calendar disconnected.')
      playUiSound('success')
    } catch (err) {
      setCalendarError(getErrorMessage(err))
      playUiSound('error')
    } finally {
      setCalendarBusy(false)
    }
  }

  async function handleSave(event: FormEvent) {
    event.preventDefault()
    setError('')
    setSuccess('')
    setSaving(true)
    try {
      const payload = {
        name: name.trim(),
        phone: phone.trim() || null,
        bio: bio.trim() || null,
        subjects: subjects.split(',').map((subject) => subject.trim()).filter(Boolean),
      }
      const data = await api<{ profile: TeacherProfile }>('/teacher/profile', {
        method: 'PATCH',
        body: JSON.stringify(payload),
      })
      if (data.profile?.name) updateUser({ name: data.profile.name })
      if (data.profile) setProfile(data.profile)
      setSuccess('Profile updated.')
      playUiSound('success')
    } catch (err) {
      setError(getErrorMessage(err))
      playUiSound('error')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div
      className="profile-dialog-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) closeDialog()
      }}
    >
      <div
        className="profile-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="profile-dialog-title"
        aria-describedby="profile-dialog-description"
      >
        <div className="profile-dialog-heading">
          <div>
            <p className="profile-dialog-eyebrow">Teacher account</p>
            <h2 id="profile-dialog-title">Edit profile</h2>
            <p id="profile-dialog-description">Update the teaching details students see when they book a class.</p>
          </div>
          <button type="button" className="icon-button" onClick={closeDialog} aria-label="Close profile dialog">
            <X size={17} />
          </button>
        </div>

        {error && <div className="profile-dialog-alert error">{error}</div>}
        {success && <div className="profile-dialog-alert success">{success}</div>}

        {loading ? (
          <div className="profile-dialog-loading">
            <span className="spinner" aria-hidden="true" />
            Loading profile...
          </div>
        ) : (
          <form className="profile-dialog-form" onSubmit={handleSave}>
            {!profile?.approved && (
              <div className="profile-dialog-alert warn">
                Your profile is awaiting admin approval. You can still update these details.
              </div>
            )}

            <div className="profile-dialog-section">
              <h3><User size={16} /> Basic information</h3>
              <div className="profile-dialog-grid">
                <label className="profile-dialog-field">
                  <span>Full name</span>
                  <input
                    ref={nameRef}
                    type="text"
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    minLength={2}
                    maxLength={80}
                    required
                    autoComplete="name"
                  />
                </label>
                <label className="profile-dialog-field">
                  <span>Phone</span>
                  <input
                    type="tel"
                    value={phone}
                    onChange={(event) => setPhone(event.target.value)}
                    maxLength={20}
                    placeholder="+91 98765 43210"
                    autoComplete="tel"
                  />
                  <small>Used for account verification and support.</small>
                </label>
              </div>
              <label className="profile-dialog-field">
                <span>Email</span>
                <input type="email" value={profile?.email ?? ''} disabled />
                <small>Email changes are handled by support.</small>
              </label>
            </div>

            <div className="profile-dialog-section">
              <h3><BookOpen size={16} /> Teaching details</h3>
              <label className="profile-dialog-field">
                <span>Subjects</span>
                <input
                  type="text"
                  value={subjects}
                  onChange={(event) => setSubjects(event.target.value)}
                  maxLength={320}
                  placeholder="Math, Physics, Chemistry"
                />
                <small>Separate multiple subjects with commas.</small>
              </label>
              <label className="profile-dialog-field">
                <span>Bio</span>
                <textarea
                  value={bio}
                  onChange={(event) => setBio(event.target.value)}
                  rows={4}
                  maxLength={600}
                  placeholder="Share your teaching experience, qualifications, and style."
                />
              </label>
            </div>

            <div className="profile-dialog-section">
              <h3><Calendar size={16} /> Google Calendar &amp; Meet</h3>
              {calendarError && <div className="profile-dialog-alert error">{calendarError}</div>}
              {calendarLoading ? (
                <div className="profile-dialog-loading">
                  <span className="spinner" aria-hidden="true" />
                  Checking Google Calendar...
                </div>
              ) : calendarStatus ? (
                <>
                  {!calendarStatus.configured && (
                    <div className="profile-dialog-alert warn">
                      <AlertTriangle size={15} />
                      Google Calendar is not configured on this deployment yet.
                      {calendarStatus.missingKeys.length ? ` Missing: ${calendarStatus.missingKeys.join(', ')}.` : ''}
                    </div>
                  )}
                  {calendarStatus.connected ? (
                    <div className="profile-dialog-calendar connected">
                      <CheckCircle2 size={19} />
                      <div>
                        <strong>{calendarStatus.googleEmail ?? 'Google account connected'}</strong>
                        <small>
                          Calendar: {calendarStatus.calendarId}
                          {calendarStatus.connectedAt
                            ? ` · Connected ${new Date(calendarStatus.connectedAt).toLocaleDateString('en-IN')}`
                            : ''}
                        </small>
                      </div>
                    </div>
                  ) : (
                    <div className="profile-dialog-alert warn">
                      <AlertTriangle size={15} />
                      Connect your own Google account so ELITE can create each paid class on your calendar and invite the student.
                      {calendarStatus.status === 'revoked' ? ' Your previous access was revoked and must be granted again.' : ''}
                    </div>
                  )}
                  {calendarStatus.lastError && calendarStatus.connected && (
                    <div className="profile-dialog-alert warn">{calendarStatus.lastError}</div>
                  )}
                  <p className="profile-dialog-hint">
                    Students receive a normal Google Calendar invitation. The Meet link belongs to your account, so you are the host.
                    Disconnecting stops new links but keeps classes that are already scheduled.
                  </p>
                  <div className="profile-dialog-calendar-actions">
                    {calendarStatus.connected ? (
                      <button
                        type="button"
                        className="profile-dialog-secondary"
                        onClick={() => void disconnectGoogleCalendar()}
                        disabled={calendarBusy || saving}
                      >
                        {calendarBusy ? <span className="spinner" /> : null}
                        {calendarBusy ? 'Disconnecting...' : 'Disconnect Google Calendar'}
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="profile-dialog-primary"
                        onClick={() => void connectGoogleCalendar()}
                        disabled={calendarBusy || saving || !calendarStatus.configured}
                      >
                        {calendarBusy ? <span className="spinner" /> : <ExternalLink size={15} />}
                        {calendarBusy ? 'Opening Google...' : 'Connect Google Calendar'}
                      </button>
                    )}
                  </div>
                </>
              ) : (
                <div className="profile-dialog-alert warn">Google Calendar status is unavailable right now.</div>
              )}
            </div>

            <div className="profile-dialog-section">
              <p className="profile-dialog-hint">Your hourly rate and subjects are set when you publish an availability slot on the Availability page.</p>
            </div>

            <div className="profile-dialog-actions">
              <button type="button" className="profile-dialog-secondary" onClick={closeDialog} disabled={saving}>Close</button>
              <button type="submit" className="profile-dialog-primary" disabled={saving}>
                {saving ? <span className="spinner" /> : <Save size={15} />}
                {saving ? 'Saving...' : 'Save changes'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  )
}
