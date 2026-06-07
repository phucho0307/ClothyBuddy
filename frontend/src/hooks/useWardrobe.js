import { useCallback, useEffect, useRef, useState } from 'react'
import { apiFetch, apiUrl } from '../api.js'

const CONFIG_PREFIX = 'cbp:wardrobe-config:'
const DEFAULT_MAX_REUSES = 3

const MAX_DIMENSION = 1024
const JPEG_QUALITY = 0.85

export const WARDROBE_CATEGORIES = ['clothes', 'shoes', 'accessories']
const DEFAULT_CATEGORY = 'clothes'

const normalizeCategory = (c) =>
  WARDROBE_CATEGORIES.includes(c) ? c : DEFAULT_CATEGORY

// Kept for consumers (e.g. profile photos in Step 1) that still use data URLs.
export async function dataUrlToFile(dataUrl, filename, fallbackType = 'image/jpeg') {
  const res = await fetch(dataUrl)
  const blob = await res.blob()
  return new File([blob], filename, { type: blob.type || fallbackType })
}

// ── Image compression (canvas → JPEG, max 1024px) ─────────────────────
export async function compressImage(file) {
  try {
    const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
    try {
      const scale = Math.min(1, MAX_DIMENSION / Math.max(bitmap.width, bitmap.height))
      const w = Math.max(1, Math.round(bitmap.width * scale))
      const h = Math.max(1, Math.round(bitmap.height * scale))

      let blob
      if (typeof OffscreenCanvas !== 'undefined') {
        const canvas = new OffscreenCanvas(w, h)
        const ctx = canvas.getContext('2d')
        ctx.drawImage(bitmap, 0, 0, w, h)
        blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: JPEG_QUALITY })
      } else {
        const canvas = document.createElement('canvas')
        canvas.width = w
        canvas.height = h
        canvas.getContext('2d').drawImage(bitmap, 0, 0, w, h)
        blob = await new Promise(res => canvas.toBlob(res, 'image/jpeg', JPEG_QUALITY))
      }
      if (!blob) throw new Error('Empty blob')
      return new File([blob], file.name || 'item.jpg', { type: 'image/jpeg' })
    } finally {
      bitmap.close?.()
    }
  } catch {
    // Fallback: upload the original, unmodified.
    return file
  }
}

// ── Config (stays in localStorage — tiny) ─────────────────────────────
function readConfig(key) {
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return { maxReuses: DEFAULT_MAX_REUSES }
    const parsed = JSON.parse(raw)
    return { maxReuses: Number(parsed.maxReuses) || DEFAULT_MAX_REUSES }
  } catch {
    return { maxReuses: DEFAULT_MAX_REUSES }
  }
}

// Map a server item to the shape the UI expects (camelCase usageCount,
// absolute image_url for <img src>).
function mapItem(row) {
  return {
    id: row.id,
    name: row.name,
    category: normalizeCategory(row.category),
    usageCount: row.usage_count || 0,
    image_url: apiUrl(row.image_url),
    createdAt: row.created_at,
  }
}

// ── Hook ──────────────────────────────────────────────────────────────
export function useWardrobe(username) {
  const configKey = username ? `${CONFIG_PREFIX}${username}` : null

  const [items, setItems] = useState([])
  const [maxReuses, setMaxReusesState] = useState(
    () => (configKey ? readConfig(configKey).maxReuses : DEFAULT_MAX_REUSES)
  )
  const [storageError, setStorageError] = useState(null)

  const currentUserRef = useRef(null)

  useEffect(() => {
    currentUserRef.current = username

    if (!username) {
      setItems([])
      setMaxReusesState(DEFAULT_MAX_REUSES)
      setStorageError(null)
      return
    }

    setMaxReusesState(readConfig(`${CONFIG_PREFIX}${username}`).maxReuses)
    setStorageError(null)

    let cancelled = false
    ;(async () => {
      try {
        const res = await apiFetch(apiUrl('/api/wardrobe'))
        if (!res.ok) throw new Error('Could not load your wardrobe.')
        const rows = await res.json()
        if (cancelled || currentUserRef.current !== username) return
        setItems(rows.map(mapItem))
      } catch (e) {
        if (cancelled) return
        setStorageError(e.message || 'Could not load your wardrobe.')
      }
    })()

    return () => {
      cancelled = true
    }
  }, [username])

  const addFiles = useCallback(
    async (files, category = DEFAULT_CATEGORY) => {
      if (!username) return []
      const cat = normalizeCategory(category)
      try {
        const compressed = await Promise.all(
          Array.from(files).map(compressImage)
        )
        const form = new FormData()
        compressed.forEach(f => form.append('files', f))
        form.append('categories', compressed.map(() => cat).join(','))

        const res = await apiFetch(apiUrl('/api/wardrobe'), {
          method: 'POST',
          body: form,
        })
        if (!res.ok) {
          const err = await res.json().catch(() => ({}))
          throw new Error(err.detail || 'Could not save to your wardrobe.')
        }
        const saved = (await res.json()).map(mapItem)
        setItems(prev => [...prev, ...saved])
        setStorageError(null)
        return saved
      } catch (e) {
        const msg = e.message || 'Could not save to your wardrobe.'
        setStorageError(msg)
        throw new Error(msg)
      }
    },
    [username]
  )

  const removeItem = useCallback(
    async (id) => {
      if (!username) return
      try {
        const res = await apiFetch(apiUrl(`/api/wardrobe/${id}`), { method: 'DELETE' })
        if (!res.ok && res.status !== 204) throw new Error('Could not delete item.')
        setItems(prev => prev.filter(i => i.id !== id))
      } catch (e) {
        setStorageError(e.message || 'Could not delete item.')
      }
    },
    [username]
  )

  const recordUsage = useCallback(
    async (ids) => {
      if (!ids?.length || !username) return
      const idSet = new Set(ids)
      try {
        const res = await apiFetch(apiUrl('/api/wardrobe/usage'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ids }),
        })
        if (!res.ok) throw new Error('Could not update usage.')
        setItems(prev =>
          prev.map(i =>
            idSet.has(i.id) ? { ...i, usageCount: (i.usageCount || 0) + 1 } : i
          )
        )
      } catch (e) {
        setStorageError(e.message || 'Could not update usage.')
      }
    },
    [username]
  )

  const resetUsage = useCallback(async () => {
    if (!username) return
    try {
      const res = await apiFetch(apiUrl('/api/wardrobe/reset-usage'), { method: 'POST' })
      if (!res.ok) throw new Error('Could not reset usage.')
      setItems(prev => prev.map(i => ({ ...i, usageCount: 0 })))
    } catch (e) {
      setStorageError(e.message || 'Could not reset usage.')
    }
  }, [username])

  const setMaxReuses = useCallback(
    (n) => {
      const value = Math.max(1, Math.min(20, Number(n) || DEFAULT_MAX_REUSES))
      if (configKey) {
        try {
          localStorage.setItem(configKey, JSON.stringify({ maxReuses: value }))
        } catch {
          // Non-fatal: config is a convenience, ignore storage failures.
        }
      }
      setMaxReusesState(value)
    },
    [configKey]
  )

  return {
    items,
    addFiles,
    removeItem,
    recordUsage,
    resetUsage,
    maxReuses,
    setMaxReuses,
    storageError,
    clearStorageError: () => setStorageError(null),
  }
}
