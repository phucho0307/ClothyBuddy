import { useEffect, useRef, useState } from 'react'
import * as store from './store.js'
import { drawLook, planWeek } from './client.js'
import { toStored } from './images.js'
import Outfit from './Outfit.jsx'
import Photo from './Photo.jsx'

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
const SPLIT = ['Chest', 'Back', 'Legs', 'Shoulders', 'Arms']
const WEEKDAYS = [0, 1, 2, 3, 4]
const slot = (day, start, end, title, note = '') => ({ id: store.newId(), day, start, end, title, note })
const TEMPLATES = [
  { name: 'Work week', hint: 'Mon–Fri · 9–5', make: () => WEEKDAYS.map(d => slot(d, '09:00', '17:00', 'Work', 'Office')) },
  { name: 'Gym split', hint: 'Chest · Back · Legs · Shoulders · Arms',
    make: () => SPLIT.map((part, d) => slot(d, '07:00', '08:00', `${part} day`, 'Gym')) },
  { name: 'Work + gym', hint: '9–5, then the gym at 6',
    make: () => WEEKDAYS.flatMap(d => [slot(d, '09:00', '17:00', 'Work', 'Office'),
                                      slot(d, '18:00', '19:00', `${SPLIT[d]} day`, 'Gym')]) },
]
const EMPTY = { id: 'plan', events: [], looks: {}, vibe: '' }
const mins = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3))
const clock = (h) => `${String(h).padStart(2, '0')}:00`
const today = (new Date().getDay() + 6) % 7   // 0 is Monday
const byStart = (a, b) => mins(a.start) - mins(b.start)

// Side-by-side columns for events that overlap on one day.
function lanes(events) {
  const ends = [], lane = {}
  for (const e of [...events].sort(byStart)) {
    let i = ends.findIndex(end => end <= mins(e.start))
    if (i < 0) i = ends.length
    ends[i] = mins(e.end)
    lane[e.id] = i
  }
  return [lane, Math.max(1, ends.length)]
}

export default function PlanView({ plan: saved, garments, person, wear, reload, goToWardrobe }) {
  const [plan, setPlan] = useState(saved || EMPTY)
  const [busy, setBusy] = useState('')   // '' or the id being dressed ('week' for all)
  const [work, setWork] = useState({})   // event id -> { drawing, failed }
  const [error, setError] = useState('')
  const [editing, setEditing] = useState(null)   // { event, isNew }
  const [clearing, setClearing] = useState(false)
  // The device copy is the truth: read it on mount and whenever the app reloads its data.
  useEffect(() => {
    let live = true
    store.get('kv', 'plan').then(p => live && setPlan(p || EMPTY)).catch(() => {})
    return () => { live = false }
  }, [saved])

  const available = garments.filter(g => !g.away && g.category)
  const cats = new Set(available.map(g => g.category))
  const dressable = cats.has('onepiece') || (cats.has('top') && cats.has('bottom'))
  const { events, looks } = plan
  const dressed = events.filter(e => looks[e.id]).length

  // Every change is saved on this device at once.
  const commit = (change) => setPlan(p => {
    const next = change(p)
    store.put('kv', next).catch(e => setError(e.message))
    return next
  })

  const dress = async (only) => {
    setBusy(only || 'week')
    setError('')
    try {
      // Redoing one event plans around the others, so the week still rotates.
      const keep = only ? events.filter(e => e.id !== only && looks[e.id]).map(e => ({
        event_id: e.id, item_ids: looks[e.id].item_ids, why: looks[e.id].why || '', missing: looks[e.id].missing || '',
      })) : []
      const made = await planWeek(events, available, keep, plan.vibe.trim(), wear)
      commit(p => ({
        ...p,
        looks: {
          ...(only ? p.looks : {}),
          ...Object.fromEntries(made.map(l => [l.event_id, { item_ids: l.item_ids, why: l.why, missing: l.missing }])),
        },
      }))
    } catch (e) {
      setError(e.message)
    } finally {
      setBusy('')
    }
  }

  const draw = async (event) => {
    setWork(w => ({ ...w, [event.id]: { drawing: true } }))
    try {
      const scene = event.note ? `${event.title}, ${event.note}` : event.title
      const image = await toStored(await drawLook(person, garments, looks[event.id].item_ids, scene))
      commit(p => ({ ...p, looks: { ...p.looks, [event.id]: { ...p.looks[event.id], image } } }))
      setWork(w => ({ ...w, [event.id]: {} }))
    } catch (e) {
      setWork(w => ({ ...w, [event.id]: { failed: e.message } }))
    }
  }

  const keepLook = async (event) => {
    const look = looks[event.id]
    await store.put('looks', {
      id: store.newId(), added: Date.now(), name: event.title, style: DAYS[event.day],
      item_ids: look.item_ids, why: look.why || '', missing: look.missing || '', ...(look.image && { image: look.image }),
    })
    commit(p => ({ ...p, looks: { ...p.looks, [event.id]: { ...look, saved: true } } }))
    reload()
  }

  // An edited event keeps its outfit; Redo is one tap away if the change calls for another.
  const saveEvents = (changed, replacing) =>
    commit(p => ({ ...p, events: [...p.events.filter(e => e.id !== replacing), ...changed] }))

  const removeEvent = (id) => commit(p => {
    const { [id]: _, ...rest } = p.looks
    return { ...p, events: p.events.filter(e => e.id !== id), looks: rest }
  })

  const clear = () => {
    if (!clearing) {
      setClearing(true)
      setTimeout(() => setClearing(false), 3000)
      return
    }
    setClearing(false)
    commit(p => ({ ...EMPTY, vibe: p.vibe }))
  }

  // Hours shown: an hour either side of the week's events.
  const from = events.length ? Math.max(0, Math.floor(Math.min(...events.map(e => mins(e.start))) / 60) - 1) : 8
  const to = events.length ? Math.min(24, Math.ceil(Math.max(...events.map(e => mins(e.end))) / 60) + 1) : 20
  const hours = Array.from({ length: to - from }, (_, i) => from + i)
  const open = editing && events.find(e => e.id === editing.event.id)

  return (
    <div>
      <div className="heading">
        <h1>Plan {events.length > 0 && <span className="count">{dressed}/{events.length}</span>}</h1>
        <div className="actions">
          {events.length > 0 && <button className={clearing ? 'danger' : ''} onClick={clear}>{clearing ? 'Sure? Clear' : 'Clear'}</button>}
          <button onClick={() => setEditing({ event: slot(today, '09:00', '10:00', ''), isNew: true })}>Add event</button>
        </div>
      </div>

      {!dressable && (
        <button className="nudge plan-nudge" onClick={goToWardrobe}>Put clothes in your wardrobe first →</button>
      )}

      {events.length === 0 ? (
        <section className="templates" aria-label="Start from">
          {TEMPLATES.map(t => (
            <button key={t.name} onClick={() => commit(p => ({ ...p, events: t.make(), looks: {} }))}>
              <b>{t.name}</b><small>{t.hint}</small>
            </button>
          ))}
          <p>Or tap any hour to add your own.</p>
        </section>
      ) : (
        <div className="ask plan-ask">
          <input spellCheck aria-label="Vibe (optional)" placeholder="Vibe? Optional, like old money" maxLength={80}
                 value={plan.vibe} onChange={e => { const vibe = e.target.value; commit(p => ({ ...p, vibe })) }} />
          <button className="primary" onClick={() => dress()} disabled={!!busy || !dressable}>
            {busy === 'week' ? 'Planning' : dressed ? 'Redo my week' : 'Dress my week'}
          </button>
        </div>
      )}
      {busy === 'week' && <p className="working" role="status">Planning {events.length} outfits</p>}
      {error && <p role="alert" className="error">{error}</p>}

      <div className="week" style={{ '--hours': hours.length }}>
        <div className="hours" aria-hidden="true">
          <span />
          {hours.map(h => <span key={h}>{clock(h)}</span>)}
        </div>
        {DAYS.map((name, day) => {
          const mine = events.filter(e => e.day === day)
          const [lane, width] = lanes(mine)
          return (
            <div key={name} className={day === today ? 'day today' : 'day'}>
              <h3>{name}</h3>
              <div className="slots">
                {hours.map(h => (
                  <button key={h} className="add-slot" aria-label={`Add on ${name} at ${clock(h)}`}
                          onClick={() => setEditing({ event: slot(day, clock(h), clock(Math.min(h + 1, 23)), ''), isNew: true })} />
                ))}
                {mine.sort(byStart).map(e => {
                  const look = looks[e.id]
                  const items = look ? look.item_ids.map(id => garments.find(g => g.id === id)).filter(Boolean) : []
                  return (
                    <button key={e.id} className={['event', look && 'dressed', mins(e.end) - mins(e.start) < 90 && 'short'].filter(Boolean).join(' ')}
                            aria-label={`${name} ${e.start} ${e.title}`}
                            onClick={() => setEditing({ event: e, isNew: false })}
                            style={{
                              top: `calc(${(mins(e.start) - from * 60) / 60} * var(--hour))`,
                              height: `calc(${Math.max(mins(e.end) - mins(e.start), 40) / 60} * var(--hour) - 3px)`,
                              left: `${(lane[e.id] * 100) / width}%`, width: `calc(${100 / width}% - 6px)`,
                            }}>
                      <span className="event-head"><b>{e.title}</b><small>{e.start}–{e.end}</small></span>
                      {e.note && <small className="note">{e.note}</small>}
                      {busy === e.id && <small className="note">Dressing</small>}
                      {items.length > 0 && (
                        <span className="thumbs">
                          {items.slice(0, 4).map(g => <Photo key={g.id} image={g.image} alt="" />)}
                        </span>
                      )}
                    </button>
                  )
                })}
              </div>
            </div>
          )
        })}
      </div>

      {editing && (
        <EventSheet
          key={editing.event.id}
          event={open || editing.event} isNew={editing.isNew}
          look={open && looks[open.id] && { ...looks[open.id], name: open.title, ...work[open.id] }}
          garments={garments} busy={busy} dressable={dressable}
          onClose={() => setEditing(null)}
          onSave={(changed) => { saveEvents(changed, editing.isNew ? null : editing.event.id); setEditing(null) }}
          onDelete={() => { removeEvent(editing.event.id); setEditing(null) }}
          onRedo={() => dress(open.id)} onDraw={() => draw(open)} onKeep={() => keepLook(open)}
        />
      )}
    </div>
  )
}

// Add or change one event. A new one can repeat on several days at once.
function EventSheet({ event, isNew, look, garments, busy, dressable, onClose, onSave, onDelete, onRedo, onDraw, onKeep }) {
  const ref = useRef(null)
  const [days, setDays] = useState([event.day])
  const [error, setError] = useState('')
  useEffect(() => { ref.current.showModal() }, [])

  const toggle = (d) => setDays(ds => !isNew ? [d] : ds.includes(d) ? ds.filter(x => x !== d) : [...ds, d])

  const submit = (e) => {
    e.preventDefault()
    const form = Object.fromEntries(new FormData(e.target))
    const title = form.title.trim()
    if (!title) return setError('Give it a name, like Work or Leg day.')
    if (mins(form.end) <= mins(form.start)) return setError('It ends before it starts.')
    if (!days.length) return setError('Pick a day.')
    const fields = { start: form.start, end: form.end, title, note: form.note.trim() }
    onSave(isNew ? days.sort().map(day => ({ ...slot(day, '', '', ''), ...fields })) : [{ ...event, ...fields, day: days[0] }])
  }

  return (
    <dialog ref={ref} className="maker event-sheet" onClose={onClose} aria-label={isNew ? 'New event' : event.title}>
      {/* For an event that exists, its outfit comes first; the details are below. */}
      {!isNew && (
        <div className="event-look">
          {look ? (
            <Outfit look={look} garments={garments}>
              <button onClick={onRedo} disabled={!!busy}>{busy === event.id ? 'Dressing' : 'Redo'}</button>
              <button onClick={onDraw} disabled={look.drawing}>{look.image ? 'Redraw' : 'Draw'}</button>
              <button onClick={onKeep} disabled={look.saved}>{look.saved ? 'In Looks' : 'Save look'}</button>
            </Outfit>
          ) : (
            <button className="primary wide" onClick={onRedo} disabled={!!busy || !dressable}>
              {busy === event.id ? 'Dressing' : 'Dress this'}
            </button>
          )}
        </div>
      )}
      <form onSubmit={submit}>
        <label className="field">What<input spellCheck name="title" defaultValue={event.title} placeholder="Work, Leg day, Dinner"
                                            maxLength={60} autoComplete="off" autoFocus={isNew} /></label>
        <div className="field">
          {isNew ? 'Days' : 'Day'}
          <div className="filters days" role="group" aria-label={isNew ? 'Days' : 'Day'}>
            {DAYS.map((d, i) => (
              <button key={d} type="button" aria-pressed={days.includes(i)} onClick={() => toggle(i)}>{d}</button>
            ))}
          </div>
        </div>
        <div className="times">
          <label className="field">From<input type="time" name="start" defaultValue={event.start} required /></label>
          <label className="field">To<input type="time" name="end" defaultValue={event.end} required /></label>
        </div>
        <label className="field">Notes<input spellCheck name="note" defaultValue={event.note} placeholder="Client meeting, outdoors, rain"
                                             maxLength={160} autoComplete="off" /></label>
        {error && <p role="alert" className="error">{error}</p>}
        <div className="actions">
          <button className="primary">{isNew ? 'Add' : 'Save'}</button>
          {!isNew && <button type="button" className="danger" onClick={onDelete}>Delete</button>}
          <button type="button" onClick={() => ref.current.close()}>Close</button>
        </div>
      </form>

    </dialog>
  )
}
