import { io, type Socket } from 'socket.io-client'

// WebSockets cannot be proxied by a Vercel rewrite, so the socket connects to
// the API host directly. The session cookie is SameSite=Strict and is not sent
// cross-site, hence the short-lived handshake token.
const SOCKET_URL = import.meta.env.VITE_SOCKET_URL || window.location.origin

let socket: Socket | null = null

async function socketAuth(callback: (data: Record<string, unknown>) => void) {
  try {
    // Name the portal explicitly. With several portal cookies in one browser
    // the server otherwise selects admin or student first and the handshake
    // is rejected with a token for the wrong account.
    const response = await fetch('/api/auth/socket-token', {
      credentials: 'include',
      headers: { 'X-Portal': 'teacher' },
    })
    if (!response.ok) throw new Error('Socket token request failed')
    const data = await response.json()
    callback({ portal: 'teacher', token: data.token })
  } catch {
    callback({ portal: 'teacher' })
  }
}

export function connectSocket(): Socket {
  if (!socket) {
    socket = io(SOCKET_URL, {
      withCredentials: true,
      auth: socketAuth,
      transports: ['websocket', 'polling'],
      tryAllTransports: true,
      reconnectionDelayMax: 10_000,
    })
  }
  return socket
}

export function disconnectSocket() {
  socket?.disconnect()
  socket = null
}
