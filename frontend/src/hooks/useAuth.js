import { useCallback, useEffect, useState } from 'react'
import { apiUrl } from '../api.js'

// Real backend auth (Phase 2). Tokens stored in httpOnly cookies automatically.

// FastAPI returns `detail` as a string (our HTTPExceptions) or an array of
// validation errors (422). Turn either into a readable message.
function extractError(payload, fallback) {
  const d = payload?.detail
  if (typeof d === 'string') return d
  if (Array.isArray(d)) {
    const msg = d.map(e => e?.msg).filter(Boolean).join('; ')
    if (msg) return msg
  }
  return fallback
}

export function useAuth() {
  const [user, setUser] = useState(null)
  const [loading, setLoading] = useState(true)

  // On mount, try to restore session via GET /auth/me (if refresh token cookie exists).
  useEffect(() => {
    const restoreSession = async () => {
      try {
        const res = await fetch(apiUrl('/api/auth/me'), {
          credentials: 'include',
        })
        if (res.ok) {
          const userData = await res.json()
          setUser(userData)
        }
      } catch {
        // No session or error; stay logged out.
      } finally {
        setLoading(false)
      }
    }

    restoreSession()
  }, [])

  const signup = useCallback(async (email, username, password) => {
    setLoading(true)
    try {
      const res = await fetch(apiUrl('/api/auth/signup'), {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, username, password }),
      })

      if (!res.ok) {
        const err = await res.json().catch(() => ({}))
        throw new Error(extractError(err, 'Signup failed'))
      }

      const userData = await res.json()
      setUser(userData)
      return userData
    } finally {
      setLoading(false)
    }
  }, [])

  const login = useCallback(async (username, password) => {
    setLoading(true)
    try {
      const res = await fetch(apiUrl('/api/auth/login'), {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      })

      if (!res.ok) {
        const err = await res.json().catch(() => ({}))
        throw new Error(extractError(err, 'Login failed'))
      }

      const userData = await res.json()
      setUser(userData)
      return userData
    } finally {
      setLoading(false)
    }
  }, [])

  const logout = useCallback(async () => {
    setLoading(true)
    try {
      await fetch(apiUrl('/api/auth/logout'), {
        method: 'POST',
        credentials: 'include',
      })
    } finally {
      setUser(null)
      setLoading(false)
    }
  }, [])

  return { user, loading, signup, login, logout }
}
