import { useEffect, useRef, useState } from 'react'

export default function AuthModal({ mode: initialMode = 'login', onClose, onLogin, onSignup }) {
  const [mode, setMode] = useState(initialMode) // 'login' | 'signup'
  const [email, setEmail] = useState('')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const firstFieldRef = useRef(null)

  useEffect(() => {
    firstFieldRef.current?.focus()
  }, [])

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const handleSubmit = async (e) => {
    e.preventDefault()
    setError('')
    try {
      if (mode === 'signup') await onSignup(email, username, password)
      else await onLogin(username, password)
      onClose()
    } catch (err) {
      setError(err.message || 'Something went wrong')
    }
  }

  const title = mode === 'signup' ? 'Create an account' : 'Welcome back'
  const submitLabel = mode === 'signup' ? 'Sign up' : 'Log in'
  const altLabel = mode === 'signup' ? 'Already have an account? Log in' : 'New here? Create an account'

  return (
    <div className="auth-backdrop" onClick={onClose} role="presentation">
      <div
        className="auth-modal"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        <button className="auth-close" onClick={onClose} aria-label="Close">✕</button>

        <h2 className="auth-title">{title}</h2>
        <p className="auth-sub">
          {mode === 'signup'
            ? 'Save your wardrobe so it\'s here next time you visit.'
            : 'Log in to pick up where you left off.'}
        </p>

        <form onSubmit={handleSubmit} className="auth-form">
          {mode === 'signup' && (
            <>
              <label className="field-label" htmlFor="auth-email">Email</label>
              <input
                id="auth-email"
                ref={firstFieldRef}
                className="field-input auth-input"
                type="email"
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
              />
            </>
          )}

          <label className="field-label" htmlFor="auth-username">Username</label>
          <input
            id="auth-username"
            ref={mode === 'login' ? firstFieldRef : null}
            className="field-input auth-input"
            type="text"
            autoComplete="username"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
          />

          <label className="field-label" htmlFor="auth-password">Password</label>
          <input
            id="auth-password"
            className="field-input auth-input"
            type="password"
            autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />

          {error && <div className="banner banner-error" role="alert">{error}</div>}

          <button type="submit" className="btn btn-primary btn-lg auth-submit">
            {submitLabel}
          </button>
        </form>

        <button
          type="button"
          className="auth-switch"
          onClick={() => { setMode(mode === 'signup' ? 'login' : 'signup'); setError('') }}
        >
          {altLabel}
        </button>
      </div>
    </div>
  )
}
