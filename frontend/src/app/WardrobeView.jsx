import { useEffect, useRef, useState } from 'react'
import * as store from './store.js'
import { tagGarment } from './client.js'
import { shrink, toBlob, toStored } from './images.js'
import { Pieces } from './Banner.jsx'
import Photo from './Photo.jsx'
import Lightbox from './Lightbox.jsx'

const CATEGORIES = [
  ['top', 'Tops'], ['bottom', 'Bottoms'], ['onepiece', 'Dresses and one-pieces'],
  ['outerwear', 'Outerwear'], ['shoes', 'Shoes'], ['accessory', 'Accessories'],
]

const BUSY_WAIT = 20000   // ms; the free AI models count requests per minute

async function label(garment) {
  const { is_clothing: _, ...tags } = await tagGarment(await shrink(toBlob(garment.image), 512))
  await store.put('garments', { ...garment, ...tags })
}

export default function WardrobeView({ garments, person, wear, reload, goToStyle }) {
  const [progress, setProgress] = useState(null)   // { done, total }
  const [error, setError] = useState('')
  const [editing, setEditing] = useState(null)
  const [erasing, setErasing] = useState(false)
  const [viewing, setViewing] = useState(false)
  const [chosen, setChosen] = useState(null)   // a Set while selecting, else null
  const [deleting, setDeleting] = useState(false)

  // Runs three at a time; one failure never stops the rest. What a busy service turned away is tried
  // again at the end, one by one, for as long as that gets any further.
  const process = async (items, work) => {
    if (!items.length) return
    const problems = new Set()
    const pass = async (queue, workers) => {
      const busy = []
      const worker = async () => {
        while (queue.length) {
          const item = queue.shift()
          const problem = await work(item).then(() => null, e => e)
          if (problem?.status === 503) busy.push({ item, problem })
          else setProgress(p => ({ ...p, done: p.done + 1 }))
          if (problem && problem.status !== 503) problems.add(problem.message)
          await reload()
        }
      }
      await Promise.all(Array.from({ length: workers }, worker))
      return busy
    }
    setError('')
    setProgress({ done: 0, total: items.length })
    let busy = await pass([...items], 3)
    while (busy.length) {
      await new Promise(resolve => setTimeout(resolve, BUSY_WAIT))
      const still = await pass(busy.map(b => b.item), 1)
      if (still.length === busy.length) problems.add(still[0].problem.message)
      busy = still.length === busy.length ? [] : still
    }
    setProgress(null)
    setError([...problems].join(' '))
  }

  const add = (files) => {
    const saved = new Map()   // so a photo that is read twice is still added once
    return process(files, async (file) => {
      if (!saved.has(file)) {
        const garment = { id: store.newId(), added: Date.now(), image: await toStored(await shrink(file, 1024)) }
        await store.put('garments', garment)   // saved first, so a failed label loses nothing
        saved.set(file, garment)
      }
      await label(saved.get(file))
    })
  }

  const guard = async (work) => {
    setError('')
    try { await work() } catch (e) { setError(e.message) }
    await reload()
  }

  const setPerson = (file) => guard(async () => {
    await store.put('kv', { id: 'person', image: await toStored(await shrink(file, 1024)) })
  })

  const backup = () => guard(async () => {
    const url = URL.createObjectURL(await store.exportBackup())
    Object.assign(document.createElement('a'), { href: url, download: 'clothy-buddy-backup.json' }).click()
    setTimeout(() => URL.revokeObjectURL(url), 10000)
  })

  const labelled = CATEGORIES.flatMap(([id]) => garments.filter(g => g.category === id))
  const unlabelled = progress ? [] : garments.filter(g => !g.category)
  const available = garments.filter(g => !g.away).length   // set-aside clothes count as not there
  const items = [...unlabelled, ...labelled].sort((a, b) => !!a.away - !!b.away)   // set-aside last

  const stopSelecting = () => { setChosen(null); setDeleting(false) }
  const pick = (g) => setChosen(c => {
    const next = new Set(c)
    if (!next.delete(g.id)) next.add(g.id)
    return next
  })
  const everything = chosen?.size === items.length
  const selected = () => garments.filter(g => chosen.has(g.id))
  const setAway = (away) => guard(async () => {
    await Promise.all(selected().map(g => store.put('garments', { ...g, away })))
    stopSelecting()
  })
  const removeChosen = () => guard(async () => {
    await Promise.all(selected().map(g => store.remove('garments', g.id)))
    stopSelecting()
  })

  return (
    <div>
      <div className="heading">
        <h1>Wardrobe {available > 0 && <span className="count">{available}</span>}</h1>
        <div className="actions">
          {garments.length > 0 && !progress && (
            <button aria-pressed={!!chosen} onClick={() => chosen ? stopSelecting() : setChosen(new Set())}>
              {chosen ? 'Done' : 'Select'}
            </button>
          )}
          {!chosen && (
            <FileButton className="primary" accept="image/*" multiple disabled={!!progress} onFiles={add}>
              {progress ? `${progress.done} of ${progress.total}` : 'Add clothes'}
            </FileButton>
          )}
        </div>
      </div>
      {error && <p role="alert" className="error">{error}</p>}

      {available === 0 && !progress && (
        <div className="empty">
          <Pieces />
          <p>One item per photo.</p>
        </div>
      )}

      <Grid items={items} chosen={chosen} onPick={chosen ? pick : setEditing} />

      {chosen && (
        <div className="selectbar" role="toolbar" aria-label="Selected clothes">
          <p><b>{chosen.size}</b> selected</p>
          <button onClick={() => setChosen(everything ? new Set() : new Set(items.map(g => g.id)))}>
            {everything ? 'None' : 'All'}
          </button>
          {deleting ? (
            <>
              <button className="danger" onClick={removeChosen}>Delete {chosen.size} for good</button>
              <button onClick={() => setDeleting(false)}>Keep</button>
            </>
          ) : (
            <>
              {selected().some(g => !g.away) && <button onClick={() => setAway(true)}>Set aside</button>}
              {selected().some(g => g.away) && <button onClick={() => setAway(false)}>Bring back</button>}
              <button className="danger" disabled={!chosen.size} onClick={() => setDeleting(true)}>Delete</button>
            </>
          )}
        </div>
      )}
      {unlabelled.length > 0 && (
        <button className="retry" onClick={() => process(unlabelled, label)}>Read {unlabelled.length} again</button>
      )}

      {available > 0 && !progress && !chosen && (
        <div className="ready">
          <h2>Ready to make your outfits?</h2>
          <button className="primary wide" onClick={goToStyle}>Let’s go <span aria-hidden="true">→</span></button>
        </div>
      )}

      <section className="device">
        <h2>You</h2>
        <div className="me">
          {person ? (
            <button className="peek" aria-label="View your photo" onClick={() => setViewing(true)}>
              <Photo image={person.image} alt="Your photo" />
            </button>
          ) : (
            <FileButton className="slot" accept="image/*" onFiles={([f]) => setPerson(f)}>
              <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="7" r="3.5" /><path d="M5 21v-3a7 7 0 0 1 14 0v3" /></svg>
              Add full-body photo
            </FileButton>
          )}
          {person && (
            <div className="actions">
              <FileButton accept="image/*" onFiles={([f]) => setPerson(f)}>Change</FileButton>
              <button onClick={() => guard(() => store.remove('kv', 'person'))}>Remove</button>
            </div>
          )}
        </div>

        <div className="filters wear" role="group" aria-label="I wear">
          {store.WEARS.map(([id, label]) => (
            <button key={id} aria-pressed={wear === id}
                    onClick={() => guard(() => store.put('kv', { id: 'wear', value: id }))}>{label}</button>
          ))}
        </div>

        <p className="promise">Your wardrobe is private and safe</p>
        <div className="actions">
          <button onClick={backup}>Back up</button>
          <FileButton accept="application/json,.json"
                      onFiles={([f]) => guard(async () => store.importBackup(await f.text()))}>Restore</FileButton>
          {erasing ? (
            <>
              <button className="danger" onClick={() => { setErasing(false); guard(store.eraseAll) }}>Erase for good</button>
              <button onClick={() => setErasing(false)}>Keep</button>
            </>
          ) : <button onClick={() => setErasing(true)}>Erase all</button>}
        </div>
      </section>

      {viewing && person && <Lightbox image={person.image} alt="Your photo" onClose={() => setViewing(false)} />}

      {editing && (
        <Editor garment={editing} onClose={() => setEditing(null)}
                onSave={g => { setEditing(null); guard(() => store.put('garments', g)) }}
                onDelete={() => { setEditing(null); guard(() => store.remove('garments', editing.id)) }} />
      )}
    </div>
  )
}

function FileButton({ children, className = '', disabled, onFiles, ...input }) {
  const pick = (e) => {
    const files = [...e.target.files]
    e.target.value = ''   // so the same file can be picked again
    if (files.length) onFiles(files)
  }
  return (
    <label className={`file ${className} ${disabled ? 'busy' : ''}`}>
      {children}
      <input type="file" disabled={disabled} onChange={pick} {...input} />
    </label>
  )
}

function Grid({ items, chosen, onPick }) {
  return (
    <ul className={chosen ? 'grid selecting' : 'grid'}>
      {items.map(g => (
        <li key={g.id} className={g.away ? 'away' : undefined}>
          <button onClick={() => onPick(g)} aria-pressed={chosen ? chosen.has(g.id) : undefined}>
            <Photo image={g.image} alt={g.type ? `${g.colour} ${g.type}${g.away ? ', set aside' : ''}` : 'Not read yet'} />
            {!g.category && <span aria-hidden="true">?</span>}
            {g.away && (
              <svg className="off" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M3 12s3.5-6 9-6 9 6 9 6-3.5 6-9 6-9-6-9-6z" /><circle cx="12" cy="12" r="2.5" /><path d="M4 20L20 4" />
              </svg>
            )}
          </button>
        </li>
      ))}
    </ul>
  )
}

function Editor({ garment, onClose, onSave, onDelete }) {
  const ref = useRef(null)
  useEffect(() => { ref.current.showModal() }, [])
  const submit = (e) => {
    e.preventDefault()
    onSave({ ...garment, ...Object.fromEntries(new FormData(e.target)) })
  }
  return (
    <dialog ref={ref} className="sheet" onClose={onClose} aria-label="Edit item">
      <Photo image={garment.image} alt="" className="sheet-photo" />
      <form onSubmit={submit}>
        <label className="field">Kind
          <select name="category" defaultValue={garment.category || 'top'}>
            {CATEGORIES.map(([id, title]) => <option key={id} value={id}>{title}</option>)}
          </select>
        </label>
        <label className="field">Item<input spellCheck name="type" defaultValue={garment.type} required maxLength={80} /></label>
        <label className="field">Colour<input spellCheck name="colour" defaultValue={garment.colour} required maxLength={60} /></label>
        <label className="field">Fabric<input spellCheck name="fabric" defaultValue={garment.fabric} maxLength={60} /></label>
        <label className="field">Detail<input spellCheck name="detail" defaultValue={garment.detail} maxLength={120} /></label>
        <label className="field">Warmth
          <select name="warmth" defaultValue={garment.warmth || 'medium'}>
            <option value="light">Light</option><option value="medium">Medium</option><option value="warm">Warm</option>
          </select>
        </label>
        <div className="actions">
          <button className="primary">Save</button>
          <button type="button" onClick={onClose}>Cancel</button>
          <button type="button" className="danger" onClick={onDelete}>Delete</button>
        </div>
      </form>
    </dialog>
  )
}
