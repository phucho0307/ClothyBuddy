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
// Reads, changes and writes one row in a single step, so two pictures that finish together can't
// undo each other. Does nothing if the row is gone. `fn` may give several rows, when one is split.
export const change = (store, id, fn) => run([store], 'readwrite', tx => {
  const rows = tx.objectStore(store)
  rows.get(id).onsuccess = (e) => { if (e.target.result) [].concat(fn(e.target.result)).forEach(row => rows.put(row)) }
})
export const eraseAll = () =>
  run(STORES, 'readwrite', tx => { STORES.forEach(s => tx.objectStore(s).clear()) })

// Not crypto.randomUUID: that is missing when testing on a phone over plain http.
export const newId = () =>
  [...crypto.getRandomValues(new Uint8Array(12))].map(b => b.toString(16).padStart(2, '0')).join('')

// What they told about themselves. `read` is what a model made of the words they typed, and has a row of its own.
export const saveAbout = ({ read, ...answers }) => put('kv', { ...answers, id: 'about' })

// Ask the browser not to evict our data when space runs low.
export const keepData = () => navigator.storage?.persist?.().catch(() => false)

// ── The last few searches ──────────────────────────────────────────────
// Kept with their outfits and pictures, so a reload loses nothing and looking back costs nothing.
// Ids are "run:" and the time, which also puts them in order.

const KEEP_RUNS = 6
const RUNS = () => IDBKeyRange.bound('run:', 'run:~')

export const runs = async () =>
  (await run(['kv'], 'readonly', tx => tx.objectStore('kv').getAll(RUNS()))).reverse()   // newest first

// Searches that came to nothing, or to simple picks, make way at once, so they never cost a good one.
export const addRun = (row) => run(['kv'], 'readwrite', tx => {
  const kv = tx.objectStore('kv')
  kv.getAll(RUNS()).onsuccess = (e) => {
    const good = e.target.result.filter(r => r.outfits.length && !r.simple).slice(1 - KEEP_RUNS)
    e.target.result.forEach(r => { if (!good.includes(r)) kv.delete(r.id) })
    kv.put(row)
  }
})

// ── Backup file ────────────────────────────────────────────────────────

const toBase64 = (buf) => {
  const bytes = new Uint8Array(buf)
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}
const fromBase64 = (s) => Uint8Array.from(atob(s), c => c.charCodeAt(0)).buffer

// For JSON.stringify and JSON.parse, so pictures are found however deep they sit: a plan holds some.
const pack = (_, v) => {
  if (!v?.buf) return v
  const { buf, ...rest } = v
  return { ...rest, b64: toBase64(buf) }
}
const unpack = (_, v) => {
  if (v?.buf) return undefined   // older backups saved the pictures of a plan as nothing
  if (typeof v?.b64 !== 'string') return v
  const { b64, ...rest } = v
  return { ...rest, buf: fromBase64(b64) }
}

export async function exportBackup() {
  const out = { app: DB_NAME, version: 1 }
  for (const s of STORES) out[s] = await all(s)
  return new Blob([JSON.stringify(out, pack)], { type: 'application/json' })
}

export async function importBackup(text) {
  let data
  try { data = JSON.parse(text, unpack) } catch { data = null }
  if (data?.app !== DB_NAME || !STORES.every(s => Array.isArray(data[s]))) {
    throw new Error('That isn’t a Clothy Buddy backup file.')
  }
  await run(STORES, 'readwrite', tx => {
    STORES.forEach(s => data[s].forEach(r => tx.objectStore(s).put(r)))
  })
}
