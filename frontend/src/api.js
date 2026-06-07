export const API_BASE = import.meta.env.VITE_API_BASE_URL || ''

export const apiUrl = (path) => `${API_BASE}${path}`

/**
 * Authenticated fetch wrapper. Includes httpOnly cookies automatically,
 * and retries once on 401 (expired access token) via /auth/refresh.
 */
export async function apiFetch(url, options = {}) {
  // Always include credentials so httpOnly cookies are sent.
  const opts = { ...options, credentials: 'include' }

  let res = await fetch(url, opts)

  // If 401 (unauthorized), try to refresh and retry once.
  if (res.status === 401) {
    try {
      const refreshRes = await fetch(`${API_BASE}/api/auth/refresh`, {
        method: 'POST',
        credentials: 'include',
      })
      if (refreshRes.ok) {
        // Retry the original request with the new access token.
        res = await fetch(url, opts)
      }
    } catch {
      // Refresh failed; let the original 401 propagate.
    }
  }

  return res
}
