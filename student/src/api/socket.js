import { io } from 'socket.io-client'

// The API runs on its own host (Render), and WebSockets cannot be proxied by a
// Vercel rewrite. Point the socket straight at the API; auth is carried by a
// short-lived token because the session cookie is SameSite=Strict.
const SOCKET_URL = import.meta.env.VITE_SOCKET_URL || window.location.origin

let socket = null

async function socketAuth(callback) {
  try {
    // The portal cookie must be chosen explicitly: on the single-domain
    // deployment several portal cookies can exist in one browser, and the
    // server otherwise picks the first one (admin before teacher before
    // student), handing this socket a token for the wrong account.
    const response = await fetch('/api/auth/socket-token', {
      credentials: 'include',
      headers: { 'X-Portal': 'student' },
    })
    if (!response.ok) throw new Error('Socket token request failed')
    const data = await response.json()
    callback({ portal: 'student', token: data.token })
  } catch {
    callback({ portal: 'student' })
  }
}

export function connectSocket() {
  if (socket) return socket
  socket = io(SOCKET_URL, {
    withCredentials: true,
    auth: socketAuth,
    transports: ['websocket', 'polling'],
    tryAllTransports: true,
    reconnectionDelayMax: 10_000,
  })
  return socket
}

export function getSocket() {
  return socket
}

export function disconnectSocket() {
  if (socket) {
    socket.disconnect()
    socket = null
  }
}
