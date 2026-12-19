import { useState } from 'react'
import { Link, Navigate, useNavigate } from 'react-router-dom'
import { QRCodeSVG } from 'qrcode.react'
import { api } from '../api/client'
import { useAuth } from '../context/AuthContext'
import { Icon } from '../components/icons'
import EliteLoader, { waitForEliteLoader } from '../components/EliteLoader'
import { playUiSound } from '../lib/sound'

export default function Login() {
  const { user, booting, login } = useAuth()
  const navigate = useNavigate()
  const [form, setForm] = useState({ email: '', password: '', rememberMe: false })
  const [showPassword, setShowPassword] = useState(false)
  const [mfa, setMfa] = useState(null)
  const [code, setCode] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const manualSecret = mfa?.otpAuthUrl?.match(/secret=([^&]+)/)?.[1] ?? ''

  if (!booting && user) return <Navigate to="/" replace />

  const finish = async (user, startedAt) => {
    if (!user) return
    await waitForEliteLoader(startedAt)
    if (user.roleCode === 'teacher') {
      localStorage.removeItem('edtech_student_user')
      window.location.replace(import.meta.env.VITE_TEACHER_PORTAL_URL || 'http://localhost:5174')
      return
    }
    if (user.roleCode !== 'student') {
      localStorage.removeItem('edtech_student_user')
      window.location.replace(import.meta.env.VITE_ADMIN_PORTAL_URL || 'http://localhost:5173')
      return
    }
    login(user, form.rememberMe)
    playUiSound('success')
    navigate('/', { replace: true })
  }

  async function submit(e) {
    e.preventDefault()
    const startedAt = performance.now()
    setBusy(true)
    setError('')
    try {
      const res = await api.post('/auth/login', { ...form, portal: 'student' })
      if (res.requiresMfaSetup || res.requiresMfa) {
        setMfa({
          challenge: res.challenge,
          setup: Boolean(res.requiresMfaSetup),
          otpAuthUrl: res.otpAuthUrl || null
        })
      } else {
        await finish(res.user, startedAt)
      }
    } catch (err) {
      setError(err.message || 'Something went wrong')
      playUiSound('error')
    } finally {
      setBusy(false)
    }
  }

  async function verify(e) {
    e.preventDefault()
    const startedAt = performance.now()
    setBusy(true)
    setError('')
    try {
      const res = await api.post('/auth/mfa/confirm', { challenge: mfa.challenge, code })
      await finish(res.user, startedAt)
    } catch (err) {
      const hint = mfa.setup
        ? ' If it keeps failing, delete the old Elite Platform entry in your authenticator app and scan this new QR code.'
        : ''
      setError((err.message || 'Something went wrong') + hint)
      playUiSound('error')
    } finally {
      setBusy(false)
    }
  }

  async function reverify(e) {
    e.preventDefault()
    const startedAt = performance.now()
    setBusy(true)
    setError('')
    try {
      const res = await api.post('/auth/mfa/verify', { challenge: mfa.challenge, code })
      await finish(res.user, startedAt)
    } catch (err) {
      setError(err.message || 'Something went wrong')
      playUiSound('error')
    } finally {
      setBusy(false)
    }
  }

  const title = mfa ? (mfa.setup ? 'Set up your authenticator' : 'Verify it’s you') : 'Welcome back'
  const subtitle = mfa
    ? 'Enter the six-digit code from your authenticator app.'
    : 'Sign in to continue your one-to-one lessons.'

  return (
    <div className="auth-page auth-page--student-login">
      {busy && <EliteLoader label="Signing in" />}
      <aside className="auth-story" aria-label="Student learning tools">
        <p className="auth-story-eyebrow"><span aria-hidden="true" /> Your learning space</p>
        <h2>Make every lesson count.</h2>
        <p className="auth-story-copy">
          Find the right teacher, choose a time that works, and keep your learning journey together.
        </p>
        <ol className="auth-story-steps">
          <li><span>01</span><strong>Find a teacher</strong></li>
          <li><span>02</span><strong>Book your lesson</strong></li>
          <li><span>03</span><strong>Keep making progress</strong></li>
        </ol>
        <div className="auth-story-note">
          <span aria-hidden="true">✓</span>
          Bookings, sessions, and payments—all in one place.
        </div>
      </aside>
      <div className="auth-card">
        <div className="auth-brand">
          <span className="auth-brand-name">
            <img className="auth-brand-logo" src={`${import.meta.env.BASE_URL}elite-logo-md.png`} alt="Elite" />
            <small>student portal</small>
          </span>
        </div>
        <h1 className="auth-title">{title}</h1>
        <p className="auth-sub">{subtitle}</p>

        {error && (
          <div className="auth-notice is-error" role="alert">{error}</div>
        )}

        {!mfa ? (
          <form onSubmit={submit} className="auth-form">
            <div className="auth-field">
              <label htmlFor="email">Email</label>
              <input
                id="email"
                type="email"
                required
                autoFocus
                placeholder="student@example.com"
                className="auth-input"
                value={form.email}
                onChange={(e) => setForm({ ...form, email: e.target.value })}
              />
            </div>
            <div className="auth-field">
              <label htmlFor="password">Password</label>
              <div className="auth-input-wrap">
                <input
                  id="password"
                  type={showPassword ? 'text' : 'password'}
                  required
                  minLength={12}
                  placeholder="••••••••••••"
                  className="auth-input has-action"
                  value={form.password}
                  onChange={(e) => setForm({ ...form, password: e.target.value })}
                />
                <button
                  type="button"
                  className="auth-input-action"
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  onClick={() => setShowPassword((value) => !value)}
                >
                  <Icon name={showPassword ? 'eyeOff' : 'eye'} size={18} />
                </button>
              </div>
            </div>
            <label className="auth-remember" htmlFor="rememberMe">
              <input
                id="rememberMe"
                type="checkbox"
                checked={form.rememberMe}
                onChange={(e) => setForm({ ...form, rememberMe: e.target.checked })}
              />
              Remember me on this device
            </label>
            <button className="auth-submit" disabled={busy}>
              {busy ? 'Signing in...' : 'Sign in'}
            </button>
          </form>
        ) : (
          <form onSubmit={mfa.setup ? verify : reverify} className="auth-form">
            {mfa.setup && (
              <div className="auth-mfa">
                <p>First sign-in: scan this QR code with your authenticator app.</p>
                {mfa.otpAuthUrl && (
                  <div className="auth-qr">
                    <QRCodeSVG value={mfa.otpAuthUrl} size={152} level="M" />
                  </div>
                )}
                {mfa.otpAuthUrl && manualSecret && (
                  <>
                    <p className="auth-hint">Or enter this code manually:</p>
                    <code className="auth-secret">{manualSecret}</code>
                  </>
                )}
              </div>
            )}
            <div className="auth-field">
              <label htmlFor="code">Authenticator code</label>
              <input
                id="code"
                inputMode="numeric"
                pattern="[0-9]*"
                placeholder="000000"
                maxLength={6}
                required
                autoFocus
                className="auth-input auth-code"
                value={code}
                onChange={(e) => setCode(e.target.value)}
              />
            </div>
            <button className="auth-submit" disabled={busy}>
              {busy ? 'Verifying...' : 'Verify & continue'}
            </button>
          </form>
        )}

        <p className="auth-footer">
          New here? <Link className="auth-link" to="/register">Create a student account</Link>
        </p>
      </div>
    </div>
  )
}
