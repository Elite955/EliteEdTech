import { createContext, useContext, useEffect, useMemo, useState } from 'react'
import { api } from '../api/client'
import { disconnectSocket } from '../api/socket'

const AuthContext = createContext(null)
const USER_KEY = 'edtech_student_user'

function readStoredUser() {
  try {
    const raw = localStorage.getItem(USER_KEY) ?? sessionStorage.getItem(USER_KEY)
    return raw ? JSON.parse(raw) : null
  } catch {
    return null
  }
}

function clearStoredUser() {
  localStorage.removeItem(USER_KEY)
  sessionStorage.removeItem(USER_KEY)
}

function writeStoredUser(user, remember) {
  const target = remember ? localStorage : sessionStorage
  const other = remember ? sessionStorage : localStorage
  try {
    target.setItem(USER_KEY, JSON.stringify(user))
    other.removeItem(USER_KEY)
  } catch {
    // Private browsing can reject storage writes; the server session still lasts.
  }
}

export function AuthProvider({ children }) {
  const [user, setUser] = useState(readStoredUser)
  // Always validate the cached profile against the server session before
  // deciding whether a protected page or the login form should render.
  const [booting, setBooting] = useState(true)

  // Restore a remembered device even when local storage was cleared, and drop
  // the cached profile when the server session has actually expired.
  useEffect(() => {
    let active = true
    api
      .get('/auth/me')
      .then((res) => {
        if (!active || !res?.user) return
        const remembered = Boolean(localStorage.getItem(USER_KEY))
        writeStoredUser(res.user, remembered || !readStoredUser())
        setUser(res.user)
      })
      .catch((err) => {
        if (!active) return
        if (err?.status === 401 || err?.status === 403) {
          clearStoredUser()
          setUser(null)
        }
      })
      .finally(() => {
        if (active) setBooting(false)
      })
    return () => {
      active = false
    }
  }, [])

  const value = useMemo(
    () => ({
      user,
      booting,
      isCensored: user?.age >= 10 && user?.age <= 12,
      async login(u, remember = false) {
        writeStoredUser(u, remember)
        setUser(u)
      },
      updateUser(patch) {
        setUser((current) => {
          if (!current) return current
          const next = { ...current, ...patch }
          writeStoredUser(next, Boolean(localStorage.getItem(USER_KEY)))
          return next
        })
      },
      async logout() {
        try {
          await api.post('/auth/logout')
        } catch {}
        clearStoredUser()
        disconnectSocket()
        setUser(null)
      }
    }),
    [user, booting]
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth() {
  return useContext(AuthContext)
}
