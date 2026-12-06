import React from 'react'
import ReactDOM from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import App from './App'
import { AuthProvider } from './context/AuthContext'
import { installUiSounds } from './lib/sound'
import './styles.css'

installUiSounds()

// Vite sets BASE_URL from --base. On Hostinger the portal is mounted at
// /student/, while local dev and the old Vercel setup keep it at /.
const routerBasename = import.meta.env.BASE_URL.replace(/\/$/, '') || undefined

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <BrowserRouter basename={routerBasename}>
      <AuthProvider>
        <App />
      </AuthProvider>
    </BrowserRouter>
  </React.StrictMode>
)
