import { useState } from 'react'
import { Link } from 'react-router-dom'
import { api } from '../api/client'
import { Icon } from '../components/icons'
import { playUiSound } from '../lib/sound'

const teacherPortalUrl =
  import.meta.env.VITE_TEACHER_PORTAL_URL ||
  `${window.location.protocol}//${window.location.hostname}:5174`

export default function Register() {
  const [form, setForm] = useState({
    name: '',
    email: '',
    phone: '',
    password: '',
    age: '',
    grade: ''
  })
  const [error, setError] = useState('')
  const [done, setDone] = useState(false)
  const [busy, setBusy] = useState(false)

  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value })

  async function submit(e) {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      await api.post('/auth/register', {
        role: 'student',
        name: form.name,
        email: form.email,
        phone: form.phone || undefined,
        password: form.password,
        age: Number(form.age),
        grade: form.grade || undefined
      })
      setDone(true)
      playUiSound('success')
    } catch (err) {
      setError(err.message || 'Registration failed')
      playUiSound('error')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="auth-page">
      <div className="auth-shell">
        <Link className="auth-back" to="/login">
          <Icon name="chevronLeft" size={16} />
          Back to sign in
        </Link>

        <div className="auth-card auth-card--wide">
          <div className="auth-brand">
            <span className="auth-brand-name">
              <img className="auth-brand-logo" src={`${import.meta.env.BASE_URL}elite-logo-md.png`} alt="Elite" />
              <small>student portal</small>
            </span>
          </div>
          <h1 className="auth-title">Create your account</h1>
          <p className="auth-sub">Join ELITE and book your first one-to-one lesson.</p>

          {error && (
            <div className="auth-notice is-error" role="alert">{error}</div>
          )}

          {done ? (
            <div className="auth-form">
              <div className="auth-notice is-success">
                Account created. You can now sign in to choose a teacher and request your first class.
              </div>
              <Link className="auth-submit auth-submit-link" to="/login">Go to student sign in</Link>
            </div>
          ) : (
            <form onSubmit={submit} className="auth-form auth-grid">
              <div className="auth-field auth-field--wide">
                <label htmlFor="name">Full name</label>
                <input id="name" required minLength={2} maxLength={80} placeholder="Your name" className="auth-input" value={form.name} onChange={set('name')} />
              </div>
              <div className="auth-field">
                <label htmlFor="email">Email</label>
                <input id="email" type="email" required placeholder="you@example.com" className="auth-input" value={form.email} onChange={set('email')} />
              </div>
              <div className="auth-field">
                <label htmlFor="phone">Phone</label>
                <input id="phone" pattern="[+0-9 ()-]{7,20}" placeholder="+919000000000" className="auth-input" value={form.phone} onChange={set('phone')} />
                <p className="auth-hint">Optional, for class reminders.</p>
              </div>
              <div className="auth-field auth-field--wide">
                <label htmlFor="password">Password</label>
                <input id="password" type="password" required minLength={12} placeholder="At least 12 characters" className="auth-input" value={form.password} onChange={set('password')} />
              </div>
              <div className="auth-field">
                <label htmlFor="age">Age</label>
                <input id="age" type="number" min={5} max={100} required placeholder="Your age" className="auth-input" value={form.age} onChange={set('age')} />
              </div>
              <div className="auth-field">
                <label htmlFor="grade">Class / grade</label>
                <input id="grade" placeholder="e.g. Grade 9" className="auth-input" value={form.grade} onChange={set('grade')} />
              </div>
              <button className="auth-submit auth-field--wide" disabled={busy}>
                {busy ? 'Creating...' : 'Create student account'}
              </button>
            </form>
          )}

          <p className="auth-footer">
            Already registered? <Link className="auth-link" to="/login">Sign in</Link>
          </p>
          <p className="auth-footer">
            Teaching with us? <a className="auth-link" href={teacherPortalUrl}>Use the teacher portal</a> with the account your administrator created.
          </p>
        </div>
      </div>
    </div>
  )
}
