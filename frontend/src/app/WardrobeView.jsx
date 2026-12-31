import { useRef, useState } from 'react'
import * as store from './store.js'
import { tagGarment } from './client.js'
import { download, shrink, toBlob, toStored } from './images.js'
import { Pieces } from './Banner.jsx'
import { CATEGORIES, Grid, nameOf, sorted, useKinds } from './Clothes.jsx'
import { FileButton } from './Controls.jsx'
import Photo from './Photo.jsx'
import Lightbox from './Lightbox.jsx'
import Sheet from './Sheet.jsx'

const BUSY_WAIT = 20000   // ms; the free AI models count requests per minute

const unlabelled = (g) => !g.category || (!g.fit && !['shoes', 'accessory'].includes(g.category))

export default function WardrobeView({ garments, person, wear, reload, tell, goToStyle }) {
  const [progress, setProgress] = useState(null)   // { done, total }
  const [error, setError] = useState('')
  const [editing, setEditing] = useState(null)
  const [erasing, setErasing] = useState(false)
  const [viewing, setViewing] = useState(false)
  const [chosen, setChosen] = useState(null)   // a Set while selecting, else null
  const [deleting, setDeleting] = useState(false)
  const [refused, setRefused] = useState([])   // new photos that didn’t clearly show one piece, and `why`

  const label = async (garment) => {
    let tags
    try {
      tags = await tagGarment(await shrink(toBlob(garment.image), 512))
    } catch (e) {
      if (e.status !== 422 || garment.category) throw e   // what is already in the wardrobe stays
      await store.remove('garments', garment.id)
      return setRefused(r => [...r, { ...garment, why: e.message }])
    }
    // One labelled before fits were keeps the rest of its label, which may have been corrected by hand.
    await store.change('garments', garment.id, g => ({ ...g, ...(g.category ? { fit: tags.fit, detail: tags.detail } : tags) }))
  }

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
          await reload('garments')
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

  // Every photo is saved right away, one after another, while they are being read. So a page closed
  // early or a failed label loses nothing.
  const add = (files) => {
    showAll()   // a photo not read yet is of no kind
    setRefused([])
    let last
    const saved = new Map(files.map(file => {
      const garment = Promise.resolve(last).then(async () => {
        const row = { id: store.newId(), added: Date.now(), image: await toStored(await shrink(file, 1024)) }
        await store.put('garments', row)
        await reload('garments')
        return row
      })
      last = garment.catch(() => {})
      return [file, garment]
    }))
    return process(files, async (file) => label(await saved.get(file)))
  }

  const attempt = async (work) => {
    setError('')
    try { await work() } catch (e) { setError(e.message) }
  }
  const guard = async (work, ...parts) => { await attempt(work); await reload(...parts) }

  const setPerson = (file) => guard(async () => {
    await store.put('kv', { id: 'person', image: await toStored(await shrink(file, 1024)) })
  }, 'person')

  const removePerson = () => guard(async () => {
    await store.remove('kv', 'person')
    tell('Photo removed', () => guard(() => store.put('kv', person), 'person'))
  }, 'person')

  const save = (rows) => guard(() => Promise.all(rows.map(g => store.put('garments', g))), 'garments')
  const remove = (rows) => guard(async () => {
    await Promise.all(rows.map(g => store.remove('garments', g.id)))
    tell(rows.length > 1 ? `${rows.length} deleted` : 'Deleted', () => save(rows))
  }, 'garments')

  const available = garments.filter(g => !g.away).length   // set-aside clothes count as not there
  const unread = progress ? [] : garments.filter(unlabelled)
  const [shown, kinds, showAll] = useKinds(sorted(garments))

  const stopSelecting = () => { setChosen(null); setDeleting(false) }
  const pick = (g) => setChosen(c => {
    const next = new Set(c)
    if (!next.delete(g.id)) next.add(g.id)
    return next
  })
  const selected = garments.filter(g => chosen?.has(g.id))
  const everything = shown.every(g => chosen?.has(g.id))
  // Only what is on screen: what was chosen among another kind stays as it is.
  const pickAll = () => setChosen(c => {
    const next = new Set(c)
    shown.forEach(g => everything ? next.delete(g.id) : next.add(g.id))
    return next
  })
  const setAway = (away) => { stopSelecting(); save(selected.map(g => ({ ...g, away }))) }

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
              {progress ? `${progress.done} of ${progress.total}` : <span>Add<span className="wide-only"> clothes</span></span>}
            </FileButton>
          )}
        </div>
      </div>
      {error && <p role="alert" className="error">{error}</p>}
      {refused.length > 0 && (
        <section className="refused" aria-label="Not added">
          <h2>Not added</h2>
          {[...new Set(refused.map(r => r.why))].map(why => (
            <div key={why}>
              <span>{refused.filter(r => r.why === why).map(r => <Photo key={r.id} image={r.image} alt="" />)}</span>
              <p role="alert">{why}</p>
            </div>
          ))}
          <button onClick={() => setRefused([])}>OK</button>
        </section>
      )}
      {unread.length > 0 && (
        <button className="retry" onClick={() => process(unread, label)}>Read {unread.length} again</button>
      )}

      {available === 0 && !progress && (
        <div className="empty">
          <Pieces />
          <p>One clear photo per item.</p>
        </div>
      )}

      {kinds}
      <Grid items={shown} chosen={chosen} reading={!!progress} onPick={chosen ? pick : setEditing} />

      {chosen && (
        <div className="selectbar" role="toolbar" aria-label="Selected clothes">
          {deleting ? (
            <>
              <button className="danger" onClick={() => { stopSelecting(); remove(selected) }}>Delete {selected.length}</button>
              <button onClick={() => setDeleting(false)}>Keep</button>
            </>
          ) : (
            <>
              <p><b>{selected.length}</b> selected</p>
              <button onClick={pickAll}>{everything ? 'None' : 'All'}</button>
              {selected.some(g => !g.away) && <button onClick={() => setAway(true)}>Set aside</button>}
              {selected.some(g => g.away) && <button onClick={() => setAway(false)}>Bring back</button>}
              <button className="danger" disabled={!selected.length} onClick={() => setDeleting(true)}>Delete</button>
            </>
          )}
        </div>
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
              <button onClick={removePerson}>Remove</button>
            </div>
          )}
        </div>

        <div className="filters wear" role="group" aria-label="I wear">
          {store.WEARS.map(([id, label]) => (
            <button key={id} aria-pressed={wear === id}
                    onClick={() => guard(() => store.put('kv', { id: 'wear', value: id }), 'wear')}>{label}</button>
          ))}
        </div>

        <p className="promise">Your wardrobe is private and safe</p>
        <div className="actions">
          <button onClick={() => attempt(async () => download(await store.exportBackup(), 'clothy-buddy-backup.json'))}>Back up</button>
          <FileButton accept="application/json,.json" onFiles={([f]) => guard(async () => {
            await store.importBackup(await f.text())
            tell('Restored')
          })}>Restore</FileButton>
          {erasing ? (
            <>
              <button className="danger" disabled={!!progress} onClick={() => { setErasing(false); guard(store.eraseAll) }}>Erase for good</button>
              <button onClick={() => setErasing(false)}>Keep</button>
            </>
          ) : <button disabled={!!progress} onClick={() => setErasing(true)}>Erase all</button>}
        </div>
      </section>

      {viewing && person && <Lightbox image={person.image} alt="Your photo" onClose={() => setViewing(false)} />}

      {editing && (
        <Editor garment={editing} onClose={() => setEditing(null)}
                onSave={g => { setEditing(null); save([g]) }} onDelete={() => { setEditing(null); remove([editing]) }} />
      )}
    </div>
  )
}

function Editor({ garment, onClose, onSave, onDelete }) {
  const form = useRef(null)
  const typed = () => Object.fromEntries(new FormData(form.current))
  // What was typed is kept too, unless it isn't complete yet.
  const setAway = () => onSave({ ...garment, ...(form.current.checkValidity() && typed()), away: !garment.away })
  return (
    <Sheet title={nameOf(garment)} className="editor" onClose={onClose}>
      <form ref={form} onSubmit={e => { e.preventDefault(); onSave({ ...garment, ...typed() }) }}>
        <Photo image={garment.image} alt="" />
        <div className="fields">
          <label className="field">Kind
            <select name="category" defaultValue={garment.category || 'top'}>
              {CATEGORIES.map(([id, title]) => <option key={id} value={id}>{title}</option>)}
            </select>
          </label>
          <label className="field">Item<input spellCheck name="type" defaultValue={garment.type} required maxLength={80} /></label>
        </div>
        <div className="fields rest">
          <label className="field">Colour<input spellCheck name="colour" defaultValue={garment.colour} required maxLength={60} /></label>
          <label className="field">Fabric<input spellCheck name="fabric" defaultValue={garment.fabric} maxLength={60} /></label>
          <label className="field">Detail<input spellCheck name="detail" defaultValue={garment.detail} maxLength={120} /></label>
          <label className="field">Fit
            <select name="fit" defaultValue={garment.fit || ''}>
              <option value={garment.fit === 'none' ? 'none' : ''}>–</option>
              <option value="fitted">Fitted</option><option value="regular">Regular</option><option value="loose">Loose</option>
            </select>
          </label>
          <label className="field">Warmth
            <select name="warmth" defaultValue={garment.warmth || 'medium'}>
              <option value="light">Light</option><option value="medium">Medium</option><option value="warm">Warm</option>
            </select>
          </label>
        </div>
        <div className="actions foot">
          <button className="primary">Save</button>
          <button type="button" onClick={setAway}>{garment.away ? 'Bring back' : 'Set aside'}</button>
          <button type="button" className="danger" onClick={onDelete}>Delete</button>
        </div>
      </form>
    </Sheet>
  )
}
