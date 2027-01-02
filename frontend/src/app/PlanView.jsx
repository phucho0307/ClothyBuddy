import { useEffect, useRef, useState } from 'react'
import * as store from './store.js'
import { told } from './about.js'
import { planWeek } from './client.js'
import { asMade, pictureOf, useDrawing } from './looks.js'
import { Grow, Lines, MATCHING, Working } from './Controls.jsx'
import { Gallery } from './LooksView.jsx'
import Outfit from './Outfit.jsx'
import Photo from './Photo.jsx'
import Sheet from './Sheet.jsx'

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
const MIDNIGHT = 24 * 60
const MOST = 28   // events the server dresses at once
const LONGEST_NIGHT = 12 * 60   // past midnight and longer than this is a mistyped time
const mins = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3))
const clock = (h) => `${String(h % 24).padStart(2, '0')}:00`
const weekday = () => (new Date().getDay() + 6) % 7   // 0 is Monday
const byStart = (a, b) => mins(a.start) - mins(b.start)
// A night out that ends after midnight is shown up to midnight.
const endOf = (e) => mins(e.end) > mins(e.start) ? mins(e.end) : MIDNIGHT

// "9 AM" or "09:00", as the time fields on this device show it.
const HALVES = new Intl.DateTimeFormat(undefined, { hour: 'numeric' }).resolvedOptions().hour12
const spoken = (t) => {
  if (!HALVES) return t
  const [h, m] = t.split(':')
  return `${h % 12 || 12}${m === '00' ? '' : `:${m}`} ${h < 12 ? 'AM' : 'PM'}`
}

// Why code picked this and no AI did, for as long as it is just as code left it.
const reasonFor = (look) => look && asMade(look) && look.note

// Side-by-side columns for events that overlap on one day.
function lanes(events) {
  const ends = [], lane = {}
  for (const e of [...events].sort(byStart)) {
    let i = ends.findIndex(end => end <= mins(e.start))
    if (i < 0) i = ends.length
    ends[i] = endOf(e)
    lane[e.id] = i
  }
  return [lane, Math.max(1, ends.length)]
}

export default function PlanView({ plan: stored, garments, looks: saved, person, wear, about, reload, tell, goToWardrobe }) {
  const [plan, setPlan] = useState(stored || EMPTY)
  const [vibe, setVibe] = useState(plan.vibe)
  const [busy, setBusy] = useState('')   // '' or the id being dressed ('week' for all)
  const [error, setError] = useState('')
  const [editing, setEditing] = useState(null)   // { event, isNew }
  const [today, setToday] = useState(weekday)
  const [day, setDay] = useState(today)   // the one day a phone shows
  const stop = useRef(null)
  const [work, draw] = useDrawing(person, garments, about)

  useEffect(() => () => stop.current?.abort(), [])   // after Erase all, nothing more is stored

  // The device copy is the truth: read it on mount and whenever the app reloads its data.
  useEffect(() => {
    let live = true
    store.get('kv', 'plan').then(p => {
      if (!live) return
      setPlan(p || EMPTY)
      setVibe((p || EMPTY).vibe)
    }).catch(() => {})
    return () => { live = false }
  }, [stored])

  // Left open overnight, it moves on to the new day.
  useEffect(() => {
    const wake = () => setToday(weekday())
    document.addEventListener('visibilitychange', wake)
    return () => document.removeEventListener('visibilitychange', wake)
  }, [])
  useEffect(() => setDay(today), [today])

  const available = garments.filter(g => !g.away && g.category)
  const cats = new Set(available.map(g => g.category))
  const dressable = cats.has('onepiece') || (cats.has('top') && cats.has('bottom'))
  const { events, looks } = plan
  const dressed = events.filter(e => looks[e.id]).length
  const note = events.map(e => reasonFor(looks[e.id])).find(Boolean)
  // Each outfit has its own id, so a picture that comes late never lands on the one that replaced it.
  const lookOf = (event, from = looks) => from[event.id] && { id: event.id, ...from[event.id] }

  // Every change is saved on this device at once.
  const commit = (change) => setPlan(p => {
    const next = change(p)
    store.put('kv', next).catch(e => setError(e.message))
    return next
  })

  // The whole week, or `only` one event as it was just edited.
  const dress = async (only) => {
    const week = only ? events.map(e => e.id === only.id ? only : e) : events
    if (!only) document.activeElement?.blur()   // puts a phone's keyboard away
    stop.current = new AbortController()
    setBusy(only?.id || 'week')
    setError('')
    try {
      // Redoing one event plans around the others, so the week still rotates.
      const keep = only ? events.filter(e => e.id !== only.id && looks[e.id]).map(e => ({
        event_id: e.id, item_ids: looks[e.id].item_ids, why: looks[e.id].why || '', missing: looks[e.id].missing || '',
      })) : []
      const { looks: made, simple = [], note, error } =
        await planWeek(week, available, keep, vibe.trim(), { wear, ...told(about) }, stop.current.signal)
      // Simple picks are for events with nothing on, or with older simple picks. The rest keep what they have.
      const wanted = (l, on) => !simple.includes(l.event_id) || !on[l.event_id] || reasonFor(on[l.event_id])
      if (error && !made.some(l => wanted(l, looks))) throw new Error(error)
      let before
      commit(p => {
        before = p.looks
        const still = made.filter(l => wanted(l, p.looks) && p.events.some(e => e.id === l.event_id))   // it may have been deleted
        return {
          ...p,
          looks: {
            ...p.looks,
            ...Object.fromEntries(still.map(({ event_id, item_ids, why, missing }) =>
              [event_id, { id: store.newId(), item_ids, why, missing, note: simple.includes(event_id) ? note : '' }])),
          },
        }
      })
      if (!only && dressed && !error) tell('Week redone', () => commit(p => ({ ...p, looks: { ...p.looks, ...before } })))
    } catch (e) {
      if (e.name !== 'AbortError') setError(e.message)
    } finally {
      setBusy('')
    }
  }

  const changeLook = (id, patch) => commit(p => ({ ...p, looks: { ...p.looks, [id]: { ...p.looks[id], ...patch } } }))

  const drawFor = (event) => {
    const look = lookOf(event)
    return draw(look, event.note ? `${event.title}, ${event.note}` : event.title, patch => commit(p => {
      const now = lookOf(event, p.looks)
      return now?.id === look.id ? { ...p, looks: { ...p.looks, [event.id]: { ...now, ...patch } } } : p
    }))
  }

  // The id of its copy in Looks is kept, so removing it there frees the button here.
  const keepLook = async (event) => {
    const { saved: _, ...look } = looks[event.id]
    const id = store.newId()
    setError('')
    try {
      await store.put('looks', { ...look, id, added: Date.now(), name: event.title, style: DAYS[event.day] })
      changeLook(event.id, { saved: id })
      reload('looks')
    } catch (e) { setError(e.message) }
  }

  // Its picture goes with its clothes: swap one and the picture is hidden, even a photo of one's own.
  // A photo with no clothes listed always stays.
  const wearSaved = (event, { item_ids, why, missing, image, made, mine, id }) => {
    const look = { id: store.newId(), item_ids, why, missing, image, saved: id,
                   made: mine ? item_ids : made, mine: mine && !item_ids.length }
    commit(p => ({ ...p, looks: { ...p.looks, [event.id]: look } }))
  }

  // An edited event keeps its outfit; a new one is one tap away if the change calls for another.
  const saveEvents = (changed, replacing) => {
    commit(p => ({ ...p, events: [...p.events.filter(e => e.id !== replacing), ...changed] }))
    if (changed.length === 1) setDay(changed[0].day)   // on a phone, show where it went
  }

  const removeEvent = (id) => {
    const event = events.find(e => e.id === id)
    const { [id]: look, ...rest } = looks
    commit(p => ({ ...p, events: p.events.filter(e => e.id !== id), looks: rest }))
    tell('Deleted', () => commit(p => ({ ...p, events: [...p.events, event], looks: look ? { ...p.looks, [id]: look } : p.looks })))
  }

  const clear = () => {
    commit(p => ({ ...EMPTY, vibe: p.vibe }))
    tell('Week cleared', () => commit(p => ({ ...p, events: [...events, ...p.events], looks: { ...looks, ...p.looks } })))
  }

  // Hours shown: an hour either side of the week's events.
  const from = events.length ? Math.max(0, Math.floor(Math.min(...events.map(e => mins(e.start))) / 60) - 1) : 8
  const to = events.length ? Math.min(24, Math.ceil(Math.max(...events.map(endOf)) / 60) + 1) : 20
  const hours = Array.from({ length: to - from }, (_, i) => from + i)
  const open = editing && events.find(e => e.id === editing.event.id)
  const edit = (event, isNew = false) => { setError(''); setEditing({ event, isNew }) }
  const add = (day, start = '09:00', end = '10:00') => edit(slot(day, start, end, ''), true)

  return (
    <div>
      <div className="heading">
        <h1>Plan {events.length > 0 && <span className="count">{dressed}/{events.length}</span>}</h1>
        <div className="actions">
          {events.length > 0 && <button onClick={clear}>Clear</button>}
          <button onClick={() => add(day)}>Add event</button>
        </div>
      </div>

      {!dressable && (
        <button className="nudge plan-nudge" onClick={goToWardrobe}>
          Put clothes in your wardrobe first <span aria-hidden="true">→</span>
        </button>
      )}

      {events.length === 0 ? (
        <section className="templates" aria-label="Start from">
          {TEMPLATES.map(t => (
            <button key={t.name} onClick={() => commit(p => ({ ...p, events: t.make(), looks: {} }))}>
              <b>{t.name}</b><small>{t.hint}</small>
            </button>
          ))}
          <p className="wide-only">Or tap any hour to add your own.</p>
        </section>
      ) : (
        <form className="ask plan-ask" onSubmit={e => { e.preventDefault(); if (!busy && dressable) dress() }}>
          <Grow aria-label="Vibe (optional)" placeholder="Vibe? Optional" maxLength={80} value={vibe}
                onChange={setVibe} onBlur={() => vibe !== plan.vibe && commit(p => ({ ...p, vibe }))} enterKeyHint="go" />
          <button className="primary" disabled={!!busy || !dressable}>{dressed ? 'Redo my week' : 'Dress my week'}</button>
        </form>
      )}
      <div role="status">
        {busy === 'week' && (
          <Working onStop={() => stop.current.abort()}>
            <Lines of={[`Picking ${events.length} outfits, wait…`, 'Making sure nothing repeats', ...MATCHING.slice(1)]} />
          </Working>
        )}
      </div>
      {error && <p role="alert" className="error">{error}</p>}
      {note && <p className="because">{note}</p>}

      <div className="daybar" role="group" aria-label="Day">
        {DAYS.map((name, d) => {
          const count = events.filter(e => e.day === d).length
          return (
            <button key={name} aria-pressed={d === day} aria-label={`${name}, ${count} planned`}
                    className={d === today ? 'today' : undefined} onClick={() => setDay(d)}>
              {name}<i className={count ? 'full' : undefined} />
            </button>
          )
        })}
      </div>
      <div className="week" style={{ '--hours': hours.length }}>
        <div className="hours" aria-hidden="true">
          <span />
          {hours.map(h => <span key={h}>{spoken(clock(h))}</span>)}
        </div>
        {DAYS.map((name, d) => {
          const mine = events.filter(e => e.day === d)
          const [lane, width] = lanes(mine)
          return (
            <div key={name} className={['day', d === today && 'today', d === day && 'on'].filter(Boolean).join(' ')}>
              <h3>{name}</h3>
              <div className="slots">
                {hours.map(h => (
                  <button key={h} className="add-slot" aria-label={`Add on ${name} at ${clock(h)}`}
                          onClick={() => add(d, clock(h), clock(h + 1))} />
                ))}
                {mine.sort(byStart).map(e => {
                  const look = looks[e.id]
                  const items = look ? look.item_ids.map(id => garments.find(g => g.id === id)).filter(Boolean) : []
                  const picture = look && pictureOf(look)
                  return (
                    <button key={e.id} className={['event', look && 'dressed', endOf(e) - mins(e.start) < 90 && 'short'].filter(Boolean).join(' ')}
                            aria-label={`${name} ${e.start} ${e.title}`}
                            onClick={() => edit(e)}
                            style={{
                              top: `calc(${(mins(e.start) - from * 60) / 60} * var(--hour))`,
                              height: `calc(${Math.max(endOf(e) - mins(e.start), 40) / 60} * var(--hour) - 3px)`,
                              left: `${(lane[e.id] * 100) / width}%`, width: `calc(${100 / width}% - 6px)`,
                            }}>
                      <span className="event-head"><b>{e.title}</b><small>{spoken(e.start)}–{spoken(e.end)}</small></span>
                      {e.note && <small className="note">{e.note}</small>}
                      {busy === e.id && <small className="note">Dressing</small>}
                      {(picture || items.length > 0) && (
                        <span className="thumbs">
                          {picture && <Photo image={picture} alt="" className="drawn" />}
                          {items.slice(0, 4).map(g => <Photo key={g.id} image={g.image} alt="" className={g.away ? 'gone' : undefined} />)}
                        </span>
                      )}
                    </button>
                  )
                })}
                {mine.length === 0 && <p className="free">Nothing planned</p>}
              </div>
            </div>
          )
        })}
      </div>

      {editing && (
        <EventSheet
          key={editing.event.id}
          event={open || editing.event} isNew={editing.isNew} room={MOST - events.length}
          look={open && looks[open.id] && { ...lookOf(open), name: open.title, ...work[lookOf(open).id] }}
          garments={garments} saved={saved} busy={busy} error={error} dressable={dressable}
          onClose={() => setEditing(null)} onStop={() => stop.current.abort()}
          onSave={(changed) => { saveEvents(changed, editing.isNew ? null : editing.event.id); setEditing(null) }}
          onDelete={() => { removeEvent(editing.event.id); setEditing(null) }}
          onRedo={event => { saveEvents([event], event.id); dress(event) }} onDraw={() => drawFor(open)} onKeep={() => keepLook(open)}
          onWear={look => wearSaved(open, look)} onChange={patch => changeLook(open.id, { ...patch, saved: null })}
        />
      )}
    </div>
  )
}

// Add or change one event. A new one can repeat on several days at once.
function EventSheet({ event, isNew, room, look, garments, saved, busy, error: failure, dressable, onClose, onStop, onSave, onDelete,
                      onRedo, onDraw, onKeep, onWear, onChange }) {
  const [days, setDays] = useState([event.day])
  const [error, setError] = useState('')
  const choices = useRef(null)
  const ref = useRef(null)
  const kept = look && saved.some(l => l.id === look.saved)

  const toggle = (d) => setDays(ds => !isNew ? [d] : ds.includes(d) ? ds.filter(x => x !== d) : [...ds, d])

  // What the form says, or nothing when it says something wrong.
  const read = () => {
    setError('')
    const form = Object.fromEntries(new FormData(ref.current))
    const title = form.title.trim()
    const long = (mins(form.end) - mins(form.start) + MIDNIGHT) % MIDNIGHT
    if (!title) return setError('Give it a name, like Work or Leg day.')
    if (!long || (mins(form.end) < mins(form.start) && long > LONGEST_NIGHT)) return setError('It ends before it starts.')
    if (!days.length) return setError('Pick a day.')
    if (isNew && days.length > room) return setError(`A week holds ${MOST} events.`)
    const fields = { start: form.start, end: form.end, title, note: form.note.trim() }
    return isNew ? [...days].sort().map(day => ({ ...slot(day, '', '', ''), ...fields })) : [{ ...event, ...fields, day: days[0] }]
  }
  const submit = (e) => {
    e.preventDefault()
    const changed = read()
    if (changed) onSave(changed)
  }
  // Dresses for what the form says now, saved or not.
  const redo = () => {
    const changed = ref.current.reportValidity() && read()
    if (changed) onRedo(changed[0])
  }

  return (
    <Sheet title={isNew ? 'New event' : event.title} onClose={onClose}>
      {/* For an event that exists, its outfit comes first; the details are below. */}
      {!isNew && (
        <div className="event-look">
          {reasonFor(look) && <p className="because">{look.note}</p>}
          {look ? (
            <Outfit look={look} garments={garments} onChange={onChange}>
              <button onClick={redo} disabled={!!busy}>New outfit</button>
              <button onClick={onDraw} disabled={look.drawing}>{pictureOf(look) ? 'New picture' : 'Draw'}</button>
              <button onClick={onKeep} disabled={kept}>{kept ? 'In Looks' : 'Save look'}</button>
            </Outfit>
          ) : (
            <button className="primary wide" onClick={redo} disabled={!!busy || !dressable}>Dress this</button>
          )}
          <div role="status">{busy === event.id && <Working onStop={onStop}><Lines of={MATCHING} /></Working>}</div>
          {failure && <p role="alert" className="error">{failure}</p>}
          {saved.length > 0 && (
            <details ref={choices}>
              <summary>Wear a saved look</summary>
              <Gallery looks={saved} garments={garments} onPick={l => { choices.current.open = false; onWear(l) }} />
            </details>
          )}
        </div>
      )}
      <form ref={ref} onSubmit={submit}>
        <label className="field">What<input spellCheck name="title" defaultValue={event.title} placeholder="Work, Leg day, Dinner"
                                            maxLength={60} autoComplete="off" data-focus={isNew || undefined} /></label>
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
        <div className="actions foot">
          {error && <p role="alert" className="error">{error}</p>}
          <button className="primary">{isNew ? 'Add' : 'Save'}</button>
          {!isNew && <button type="button" className="danger" onClick={onDelete}>Delete</button>}
        </div>
      </form>
    </Sheet>
  )
}
