import { Navigate } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import PageLoader from './PageLoader'

export default function ProtectedRoute({ children }) {
  const { user, booting } = useAuth()
  if (booting) return <PageLoader label="Restoring your session…" />
  if (!user) return <Navigate to="/login" replace />
  return children
}
