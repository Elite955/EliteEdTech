import { useEffect, useRef, useState } from 'react'
import { api, apiUrl } from '../api/client'
import { connectSocket } from '../api/socket'

function formatBytes(bytes) {
  if (!bytes) return 'Link'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function hostLabel(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return 'External link'
  }
}

function fileKind(material) {
  const mime = material.mime_type || ''
  if (mime === 'application/pdf') return 'PDF'
  if (mime.startsWith('image/')) return 'Image'
  if (mime.startsWith('video/')) return 'Video'
  if (mime.startsWith('audio/')) return 'Audio'
  if (mime.includes('word')) return 'Document'
  if (mime.includes('sheet') || mime.includes('csv')) return 'Spreadsheet'
  if (mime.includes('presentation')) return 'Slides'
  if (mime.startsWith('text/')) return 'Text file'
  const extension = material.filename?.split('.').pop()
  return extension ? extension.toUpperCase() : 'File'
}

function materialMeta(material) {
  if (material.external_url) {
    return [material.description, hostLabel(material.external_url)].filter(Boolean).join(' · ')
  }
  return [fileKind(material), material.size_bytes ? formatBytes(material.size_bytes) : ''].filter(Boolean).join(' · ')
}

function ResourceIcon({ external }) {
  return external ? (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M10 13a5 5 0 0 0 7.54.54l2.92-2.92a5 5 0 0 0-7.07-7.07l-1.67 1.67" />
      <path d="M14 11a5 5 0 0 0-7.54-.54L3.54 13.4a5 5 0 0 0 7.07 7.07l1.67-1.67" />
    </svg>
  ) : (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
      <path d="M14 2v6h6" />
    </svg>
  )
}

function OpenIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M7 17 17 7" />
      <path d="M7 7h10v10" />
    </svg>
  )
}

function SendIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M22 2 11 13" />
      <path d="m22 2-7 20-4-9-9-4 20-7Z" />
    </svg>
  )
}

function personInitials(name = '') {
  return name
    .split(' ')
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part.charAt(0).toUpperCase())
    .join('') || '?'
}

function messageTime(value) {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

export default function ClassResourcesPanel({ sessionId, teacherName }) {
  const [tab, setTab] = useState('materials')
  const [materials, setMaterials] = useState([])
  const [messages, setMessages] = useState([])
  const [draft, setDraft] = useState('')
  const [error, setError] = useState('')
  const [chatState, setChatState] = useState('connecting')
  const chatEndRef = useRef(null)
  const retryJoinRef = useRef(null)

  useEffect(() => {
    let active = true
    Promise.all([
      api.get(`/sessions/${sessionId}/materials`),
      api.get(`/sessions/${sessionId}/messages`),
    ])
      .then(([materialResult, messageResult]) => {
        if (!active) return
        setMaterials(materialResult?.materials || [])
        setMessages(messageResult?.messages || [])
      })
      .catch((err) => { if (active) setError(err.message) })
    return () => { active = false }
  }, [sessionId])

  useEffect(() => {
    const socket = connectSocket()
    let active = true
    function joinChat() {
      setChatState('connecting')
      socket.timeout(8000).emit('class:join', { sessionId }, (timeoutError, response) => {
        if (!active) return
        if (timeoutError || !response?.ok) {
          setChatState('offline')
          setError(response?.error || 'Private chat did not connect. Check your connection and retry.')
          return
        }
        setChatState('live')
        setError('')
      })
    }
    retryJoinRef.current = joinChat
    function onMessage(message) {
      if (message.session_id !== sessionId) return
      setMessages((current) => [...current, message])
    }
    function onDisconnect() { setChatState('connecting') }
    function onConnectError(error) {
      setChatState('offline')
      setError(`Private chat could not connect: ${error?.message || 'connection failed'}`)
    }
    function onChatError(payload) {
      setError(payload?.message || 'The class chat could not be updated.')
    }
    socket.on('connect', joinChat)
    socket.on('connect_error', onConnectError)
    socket.on('disconnect', onDisconnect)
    socket.on('class:message:new', onMessage)
    socket.on('class:error', onChatError)
    if (socket.connected) joinChat()
    return () => {
      active = false
      retryJoinRef.current = null
      if (socket.connected) socket.emit('class:leave', { sessionId })
      socket.off('connect', joinChat)
      socket.off('connect_error', onConnectError)
      socket.off('disconnect', onDisconnect)
      socket.off('class:message:new', onMessage)
      socket.off('class:error', onChatError)
    }
  }, [sessionId])

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ block: 'nearest' })
  }, [messages, tab])

  function retryChat() {
    setError('')
    const socket = connectSocket()
    if (socket.connected) {
      retryJoinRef.current?.()
      return
    }
    socket.connect()
  }

  function sendMessage() {
    const content = draft.trim()
    if (!content) return
    setError('')
    const socket = connectSocket()
    socket.emit('class:message', { sessionId, content }, (response) => {
      if (!response?.ok) {
        setError(response?.error || 'The message could not be sent.')
        return
      }
      setDraft('')
    })
  }

  return (
    <section className="class-resources" aria-label="Class materials and private chat">
      <div className="class-resources-head">
        <div>
          <strong>Class resources</strong>
          <span>Private to you and {teacherName || 'your teacher'}.</span>
        </div>
        <div className="class-resources-tabs">
          <button type="button" className={tab === 'materials' ? 'is-active' : ''} onClick={() => setTab('materials')}>Materials</button>
          <button type="button" className={tab === 'chat' ? 'is-active' : ''} onClick={() => setTab('chat')}>Private chat</button>
        </div>
      </div>

      {error && <p className="class-resources-error" role="status">{error}</p>}

      {tab === 'materials' ? (
        <ul className="class-resources-list">
          {materials.length === 0 && <li className="class-resources-empty">Your teacher has not added materials yet.</li>}
          {materials.map((material) => {
            const external = Boolean(material.external_url)
            const meta = materialMeta(material)
            return (
              <li key={material.id}>
                <div className="class-resources-item">
                  <span className={`class-resources-mark${external ? ' is-link' : ''}`} aria-hidden="true">
                    <ResourceIcon external={external} />
                  </span>
                  <div className="class-resources-copy">
                    <strong className="class-resources-title">{material.title}</strong>
                    <span className="class-resources-meta" title={material.external_url || material.filename || meta}>{meta}</span>
                  </div>
                  {material.has_file ? (
                    <a
                      className="class-resources-action"
                      href={apiUrl(`/sessions/${sessionId}/materials/${material.id}/file`)}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label={`Open ${material.title}`}
                    >
                      <span>Open</span>
                      <OpenIcon />
                    </a>
                  ) : material.external_url ? (
                    <a
                      className="class-resources-action"
                      href={material.external_url}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label={`Open ${material.title}`}
                    >
                      <span>Open</span>
                      <OpenIcon />
                    </a>
                  ) : null}
                </div>
              </li>
            )
          })}
        </ul>
      ) : (
        <div className="class-resources-chat">
          <div className="class-resources-status-row">
            <span className={`class-resources-status is-${chatState}`}>
              {chatState === 'live'
                ? 'Private chat is live'
                : chatState === 'offline'
                  ? 'Private chat is offline'
                  : 'Connecting to private chat...'}
            </span>
            {chatState === 'offline' && (
              <button type="button" className="class-resources-retry" onClick={retryChat}>Retry</button>
            )}
          </div>
          <div className="class-resources-messages">
            {messages.length === 0 && <p className="class-resources-empty">No messages yet. You can ask your teacher a question here.</p>}
            {messages.map((message) => (
              <div
                key={message.id}
                className={`class-resources-message${message.sender_role === 'student' ? ' is-mine' : ''}`}
              >
                <span className="class-resources-avatar" aria-hidden="true">{personInitials(message.sender_name)}</span>
                <div className="class-resources-bubble">
                  <div className="class-resources-message-head">
                    <span className="class-resources-sender">{message.sender_name}</span>
                    {message.created_at && <time dateTime={message.created_at}>{messageTime(message.created_at)}</time>}
                  </div>
                  <p>{message.content}</p>
                </div>
              </div>
            ))}
            <div ref={chatEndRef} />
          </div>
          <div className="class-resources-compose">
            <input
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault()
                  sendMessage()
                }
              }}
              placeholder="Message your teacher privately"
              maxLength={500}
            />
            <button type="button" className="btn small class-resources-send" onClick={sendMessage} disabled={!draft.trim() || chatState !== 'live'}>
              <SendIcon />
              <span>Send</span>
            </button>
          </div>
        </div>
      )}
    </section>
  )
}
