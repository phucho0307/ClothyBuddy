// Everything personal lives here, in this browser's IndexedDB. Nothing syncs.
// Images are stored as { buf: ArrayBuffer, mime } because older Safari
// versions are unreliable with Blobs in IndexedDB.

const DB_NAME = 'clothy-buddy'

// What the user said they wear, asked on first launch. Sent with requests; never stored on the server.
export const WEARS = [['men', 'Menswear'], ['women', 'Womenswear'], ['both', 'Both']]
const STORES = ['garments', 'looks', 'kv']

let dbPromise

function open() {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1)
    req.onupgradeneeded = () => {
      for (const name of STORES) req.result.createObjectStore(name, { keyPath: 'id' })
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => { dbPromise = undefined; reject(req.error) }
  })
  return dbPromise
}

async function run(stores, mode, work) {
  const db = await open()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(stores, mode)
    const req = work(tx)
    tx.oncomplete = () => resolve(req?.result)
    tx.onerror = tx.onabort = () => reject(new Error('This device is out of space. Remove some items and try again.'))
  })
}

export const all = (store) => run([store], 'readonly', tx => tx.objectStore(store).getAll())
export const get = (store, id) => run([store], 'readonly', tx => tx.objectStore(store).get(id))
export const put = (store, value) => run([store], 'readwrite', tx => { tx.objectStore(store).put(value) })
export const remove = (store, id) => run([store], 'readwrite', tx => { tx.objectStore(store).delete(id) })
export const eraseAll = () =>
  run(STORES, 'readwrite', tx => { STORES.forEach(s => tx.objectStore(s).clear()) })

// Not crypto.randomUUID: that is missing when testing on a phone over plain http.
export const newId = () =>
  [...crypto.getRandomValues(new Uint8Array(12))].map(b => b.toString(16).padStart(2, '0')).join('')

// Ask the browser not to evict our data when space runs low.
export const keepData = () => navigator.storage?.persist?.().catch(() => false)

// ── Backup file ────────────────────────────────────────────────────────

const toBase64 = (buf) => {
  const bytes = new Uint8Array(buf)
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}
const fromBase64 = (s) => Uint8Array.from(atob(s), c => c.charCodeAt(0)).buffer

const pack = (row) => row.image ? { ...row, image: { mime: row.image.mime, b64: toBase64(row.image.buf) } } : row
const unpack = (row) => row.image ? { ...row, image: { mime: row.image.mime, buf: fromBase64(row.image.b64) } } : row

export async function exportBackup() {
  const out = { app: DB_NAME, version: 1 }
  for (const s of STORES) out[s] = (await all(s)).map(pack)
  return new Blob([JSON.stringify(out)], { type: 'application/json' })
}

export async function importBackup(text) {
  let data
  try { data = JSON.parse(text) } catch { data = null }
  if (data?.app !== DB_NAME || !STORES.every(s => Array.isArray(data[s]))) {
    throw new Error('That isn’t a Clothy Buddy backup file.')
  }
  const rows = STORES.map(s => data[s].map(unpack))
  await run(STORES, 'readwrite', tx => {
    STORES.forEach((s, i) => rows[i].forEach(r => tx.objectStore(s).put(r)))
  })
}
