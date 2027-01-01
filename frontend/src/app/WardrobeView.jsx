import { useRef, useState } from 'react'
import * as store from './store.js'
import { applies, QUESTIONS, said } from './about.js'
import { tagGarment } from './client.js'
import { download, MAX_SIDES, shrink, sidesOf, toBlob, toStored } from './images.js'
import { Pieces } from './Banner.jsx'
import { CATEGORIES, Grid, nameOf, Sides, sorted, useKinds } from './Clothes.jsx'
import { FileButton } from './Controls.jsx'
import Photo from './Photo.jsx'
import Questions from './Questions.jsx'
import Lightbox from './Lightbox.jsx'
import Sheet from './Sheet.jsx'

const BUSY_WAIT = 20000   // ms; the free AI models count requests per minute

// The same kind and colour. One photo's "navy" is another's "navy blue".
const alike = (a, b) => {
  const [few, many] = [a, b].map(g => g.colour.toLowerCase().split(/\W+/)).sort((x, y) => x.length - y.length)
  return a.category === b.category && few.every(w => many.includes(w))
}
// Photos of the back, each with the front it belongs to. People photograph one and then the other, so that is the
// nearest one before it, or else after it.
const bothSides = (rows) => {
  const taken = new Set()
  return rows.flatMap((back, n) => {
    const front = back.side === 'back' && [...rows.slice(0, n).reverse(), ...rows.slice(n)]
      .find(g => g.side === 'front' && !taken.has(g) && alike(g, back))
    if (!front) return []
    taken.add(front)
    return [[front, back]]
  })
}

const unlabelled = (g) => !g.category || (!g.fit && !['shoes', 'accessory'].includes(g.category))

export default function WardrobeView({ garments, person, wear, about, reload, tell, goToStyle }) {
  const [progress, setProgress] = useState(null)   // { done, total }
  const [error, setError] = useState('')
  const [editing, setEditing] = useState(null)   // the id of the open piece
  const [adding, setAdding] = useState(false)   // more photos of a piece are being read, also once it is closed
  const [erasing, setErasing] = useState(false)
  const [viewing, setViewing] = useState(false)
  const [asking, setAsking] = useState(null)   // the open questions about them
  const [chosen, setChosen] = useState(null)   // a Set while selecting, else null
  const [deleting, setDeleting] = useState(false)
  const [refused, setRefused] = useState([])   // new photos that didn’t clearly show one piece, `why`, and what they were a side `of`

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
  const add = async (files) => {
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
    await process(files, async (file) => label(await saved.get(file)))
    const ids = await Promise.all([...saved.values()].map(row => row.then(g => g.id, () => '')))
    const read = await store.all('garments')
    const pairs = bothSides(ids.map(id => read.find(g => g.id === id)).filter(g => g?.side))
    if (pairs.length) await join(pairs, 'Front and back put together').catch(e => setError(e.message))
  }

  // Each list holds photos of one piece, and becomes one piece with the first of them in front.
  const join = async (lists, text) => {
    const before = []
    for (const list of lists) {
      // As they are kept now: more photos may be on their way in since the page showed them.
      const [front, ...rest] = (await Promise.all(list.map(g => store.get('garments', g.id)))).filter(Boolean)
      if (!rest.length) continue
      before.push(front, ...rest)
      await store.put('garments', { ...front, more: [front, ...rest].flatMap(({ more = [], ...side }) => [side, ...more]).slice(1) })
      await Promise.all(rest.map(g => store.remove('garments', g.id)))
    }
    tell(text, () => save(before))
    await reload('garments')
  }

  // Each is checked like any other photo, and has to be of the same kind.
  const addSides = async (piece, files) => {
    setRefused([])
    setAdding(true)
    let room = MAX_SIDES - sidesOf(piece).length
    for (const file of files) {
      const side = { id: store.newId(), added: Date.now() }
      try {
        const photo = await shrink(file, 1024)
        side.image = await toStored(photo)
        if (!room) throw new Error(`${MAX_SIDES} photos at most.`)
        const tags = await tagGarment(await shrink(photo, 512))
        if (tags.category !== piece.category) throw new Error('Looks like another piece. Add it on its own.')
        await store.change('garments', piece.id, g => ({ ...g, more: [...(g.more || []), { ...side, ...tags }] }))
        tell()   // an Undo from before would take this photo too
        room--
      } catch (e) {
        setRefused(r => [...r, { ...side, of: piece.id, why: e.message }])
      }
    }
    setAdding(false)
    await reload('garments')
  }
  // Both take the photo as it is kept now: it may have moved since the page showed it, and then the old one would
  // take the place of another.
  const changeSide = (piece, { id }, fn) => guard(() => store.change('garments', piece.id, g => {
    const side = g.more?.find(s => s.id === id)
    return side ? fn(g, side) : g
  }), 'garments')
  const putFirst = (piece, side) => changeSide(piece, side, (g, now) => ({
    ...g, image: now.image, detail: now.detail, more: g.more.map(s => s === now ? { ...s, image: g.image, detail: g.detail } : s),
  }))
  const separate = (piece, side) => changeSide(piece, side, (g, now) => [{ ...g, more: g.more.filter(s => s !== now) }, now])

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
  const selected = [...(chosen || [])].map(id => garments.find(g => g.id === id)).filter(Boolean)   // as they were pressed
  const joinable = selected.length > 1 && selected.every(g => g.category && g.category === selected[0].category)
    && selected.flatMap(sidesOf).length <= MAX_SIDES
  const everything = shown.every(g => chosen?.has(g.id))
  // Only what is on screen: what was chosen among another kind stays as it is.
  const pickAll = () => setChosen(c => {
    const next = new Set(c)
    shown.forEach(g => everything ? next.delete(g.id) : next.add(g.id))
    return next
  })
  const setAway = (away) => {
    stopSelecting()
    guard(() => Promise.all(selected.map(({ id }) => store.change('garments', id, g => ({ ...g, away })))), 'garments')
  }

  const open = garments.find(g => g.id === editing)

  const known = QUESTIONS.filter(q => applies(q, about) && said(q, about))
  const unknown = QUESTIONS.filter(q => !said(q, about))
  const more = unknown.filter(q => applies(q, about)).length
  const asked = () => { setAsking(null); reload('about') }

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
      {!editing && <NotAdded photos={refused} onDone={() => setRefused([])} />}
      {unread.length > 0 && (
        <button className="retry" onClick={() => process(unread, label)}>Read {unread.length} again</button>
      )}

      {available === 0 && !progress && (
        <div className="empty">
          <Pieces />
          <p>One clear photo per item, nobody in it.</p>
        </div>
      )}

      {kinds}
      <Grid items={shown} chosen={chosen} reading={!!progress} onPick={chosen ? pick : g => setEditing(g.id)} />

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
              {joinable && <button onClick={() => { stopSelecting(); attempt(() => join([selected], 'Put together')) }}>Same piece</button>}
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
          {!person && <p>Head to toe, standing straight, phone at waist height. Too close gives you a big head.</p>}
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

        <div className="known" role="group" aria-label="About you">
          {known.map(q => <button key={q.name} onClick={() => setAsking([q])}><span><small>{q.name}</small> {said(q, about)}</span></button>)}
          {more > 0 && (
            <button className="must-add" onClick={() => setAsking(unknown)}>
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
              {known.length ? `${more} more` : 'About you'}
            </button>
          )}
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

      {asking && (
        <Sheet title="About you" onClose={asked}>
          <Questions of={asking} about={about} wear={wear} onChange={a => attempt(() => store.saveAbout(a))} onEnd={asked} />
        </Sheet>
      )}
      {viewing && person && <Lightbox image={person.image} alt="Your photo" onClose={() => setViewing(false)} />}

      {open && (
        <Editor garment={open} onClose={() => setEditing(null)} onDelete={() => { setEditing(null); remove([open]) }}
                onSave={fields => { setEditing(null); guard(() => store.change('garments', open.id, g => ({ ...g, ...fields })), 'garments') }}
                adding={adding} onAdd={files => addSides(open, files)} onFirst={s => putFirst(open, s)} onSeparate={s => separate(open, s)}>
          <NotAdded photos={refused.filter(r => r.of === open.id)} onDone={() => setRefused([])} />
        </Editor>
      )}
    </div>
  )
}

// The photos that stay out of the wardrobe, and why.
function NotAdded({ photos, onDone }) {
  if (!photos.length) return null
  return (
    <section className="refused" aria-label="Not added">
      <h2>Not added</h2>
      {[...new Set(photos.map(p => p.why))].map(why => (
        <div key={why}>
          <span>{photos.filter(p => p.why === why && p.image).map(p => <Photo key={p.id} image={p.image} alt="" />)}</span>
          <p role="alert">{why}</p>
        </div>
      ))}
      <button type="button" onClick={onDone}>OK</button>
    </section>
  )
}

// `onAdd`, `onFirst` and `onSeparate` change its photos at once; what is typed waits for Save. `children` go under the photos.
function Editor({ garment, adding, onClose, onSave, onDelete, onAdd, onFirst, onSeparate, children }) {
  const form = useRef(null)
  // Only what was changed: the rest may be newer than what the page shows.
  const typed = () => Object.fromEntries([...new FormData(form.current)].filter(([name, value]) => value !== garment[name]))
  // What was typed is kept too, unless it isn't complete yet.
  const setAway = () => onSave({ ...(form.current.checkValidity() && typed()), away: !garment.away })
  return (
    <Sheet title={nameOf(garment)} className="editor" onClose={onClose}>
      <form ref={form} onSubmit={e => { e.preventDefault(); onSave(typed()) }}>
        <Sides piece={garment} alt="" add={garment.category && sidesOf(garment).length < MAX_SIDES && (
          <FileButton className="add" accept="image/*" multiple disabled={adding} onFiles={onAdd} aria-label="Add another side">
            {adding ? '…' : <><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 6v12M6 12h12" /></svg>{garment.more?.length ? 'More' : 'Back'}</>}
          </FileButton>
        )}>
          {(shown, show) => shown !== garment && (
            <div className="actions">
              <button type="button" onClick={() => { show(garment.id); onFirst(shown) }}>Put first</button>
              <button type="button" onClick={() => onSeparate(shown)}>Separate</button>
            </div>
          )}
        </Sides>
        {children}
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
          {/* Another photo in front brings its own notes. */}
          <label className="field">Detail<input key={garment.detail} spellCheck name="detail" defaultValue={garment.detail} maxLength={120} /></label>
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
