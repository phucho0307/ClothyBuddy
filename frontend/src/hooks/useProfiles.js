import { useCallback, useEffect, useRef, useState } from 'react'
import { apiFetch, apiUrl } from '../api.js'
import { compressImage } from './useWardrobe.js'

// Map a server profile photo to the UI shape (absolute image_url).
function mapPhoto(row) {
  return {
    id: row.id,
    label: row.label,
    image_url: apiUrl(row.image_url),
    createdAt: row.created_at,
  }
}

function defaultLabel() {
  const d = new Date()
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

export function useProfiles(username) {
  const [items, setItems] = useState([])
  const currentUserRef = useRef(null)

  useEffect(() => {
    currentUserRef.current = username

    if (!username) {
      setItems([])
      return
    }

    let cancelled = false
    ;(async () => {
      try {
        const res = await apiFetch(apiUrl('/api/profiles'))
        if (!res.ok) return
        const rows = await res.json()
        if (cancelled || currentUserRef.current !== username) return
        setItems(rows.map(mapPhoto))
      } catch {
        // No profiles or error; leave empty.
      }
    })()

    return () => {
      cancelled = true
    }
  }, [username])

  const addFile = useCallback(
    async (file, label) => {
      if (!username || !file) return null
      try {
        const compressed = await compressImage(file)
        const form = new FormData()
        form.append('file', compressed)
        form.append('label', label || defaultLabel())

        const res = await apiFetch(apiUrl('/api/profiles'), {
          method: 'POST',
          body: form,
        })
        if (!res.ok) return null
        const saved = mapPhoto(await res.json())
        setItems(prev => [...prev, saved])
        return saved
      } catch {
        return null
      }
    },
    [username]
  )

  const removeItem = useCallback(
    async (id) => {
      if (!username) return
      try {
        await apiFetch(apiUrl(`/api/profiles/${id}`), { method: 'DELETE' })
        setItems(prev => prev.filter(i => i.id !== id))
      } catch {
        // Non-fatal; leave the item in the list.
      }
    },
    [username]
  )

  return { items, addFile, removeItem }
}
