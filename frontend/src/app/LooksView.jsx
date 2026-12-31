import { useState } from 'react'
import * as store from './store.js'
import { shrink, toStored } from './images.js'
import { MAX_PIECES, pictureOf, useDrawing } from './looks.js'
import { Grid, sorted, useKinds } from './Clothes.jsx'
import Outfit, { Frame } from './Outfit.jsx'
import Photo from './Photo.jsx'
import Sheet from './Sheet.jsx'

const FILTERS = [['all', 'All'], ['made', 'Generated'], ['mine', 'Mine']]

export default function LooksView({ looks, garments, person, about, reload, tell }) {
  const [making, setMaking] = useState(false)
  const [filter, setFilter] = useState('all')
  const [openId, setOpenId] = useState(null)
  const [work, draw] = useDrawing(person, garments, about)
  const both = looks.some(l => l.mine) && looks.some(l => !l.mine)
  const shown = looks.filter(l => !both || filter === 'all' || (filter === 'mine') === !!l.mine)
  const open = looks.find(l => l.id === openId)

  const change = async (id, patch) => {
    await store.change('looks', id, l => ({ ...l, ...patch }))
    reload('looks')
  }
  const remove = async (look) => {
    setOpenId(null)
    await store.remove('looks', look.id)
    reload('looks')
    tell('Removed', async () => { await store.put('looks', look); reload('looks') })
  }

  return (
    <div>
      <div className="heading">
        <h1>Looks {looks.length > 0 && <span className="count">{looks.length}</span>}</h1>
        <button className="primary" onClick={() => setMaking(true)}>New look</button>
      </div>

      {both && (
        <div className="filters" role="group" aria-label="Show">
          {FILTERS.map(([id, label]) => (
            <button key={id} aria-pressed={filter === id} onClick={() => setFilter(id)}>{label}</button>
          ))}
        </div>
      )}

      {looks.length === 0 && <p className="empty">Nothing saved yet.</p>}
      <Gallery looks={shown} garments={garments} onPick={l => setOpenId(l.id)} />

      {open && (
        <Sheet title={open.name} onClose={() => setOpenId(null)}>
          <Outfit look={{ ...open, ...work[open.id] }} garments={garments} onChange={patch => change(open.id, patch)}>
            {!pictureOf(open) && (
              <button disabled={work[open.id]?.drawing} onClick={() => draw(open, open.style || open.name, patch => change(open.id, patch))}>Draw</button>
            )}
            <button className="danger" onClick={() => remove(open)}>Remove</button>
          </Outfit>
        </Sheet>
      )}

      {making && <Maker garments={garments} onClose={() => setMaking(false)}
                        onSaved={() => { setMaking(false); setFilter('all'); reload('looks') }} />}
    </div>
  )
}

export function Gallery({ looks, garments, onPick }) {
  return (
    <ul className="gallery">
      {looks.map(look => (
        <li key={look.id}>
          <button type="button" aria-label={look.name} onClick={() => onPick(look)}>
            <Frame look={{ ...look, name: '' }} garments={garments} />
            <b>{look.name}</b>
            <small>{look.mine ? 'Mine' : look.style}</small>
          </button>
        </li>
      ))}
    </ul>
  )
}

// Builds a look from the user's own clothes, with an optional photo of them wearing it.
function Maker({ garments, onClose, onSaved }) {
  const [picked, setPicked] = useState([])
  const [photo, setPhoto] = useState(null)
  const [error, setError] = useState('')
  const [shown, kinds] = useKinds(sorted(garments.filter(g => !g.away)))
  const full = picked.length === MAX_PIECES

  const toggle = ({ id }) => setPicked(p => p.includes(id) ? p.filter(x => x !== id) : full ? p : [...p, id])

  const pickPhoto = async (e) => {
    const [file] = e.target.files
    e.target.value = ''
    if (!file) return
    setError('')
    try { setPhoto(await toStored(await shrink(file, 1024))) } catch (err) { setError(err.message) }
  }

  const submit = async (e) => {
    e.preventDefault()
    const name = new FormData(e.target).get('name').trim() || 'My look'
    try {
      await store.put('looks', {
        id: store.newId(), added: Date.now(), mine: true, name, item_ids: picked,
        why: '', missing: '', ...(photo && { image: photo }),
      })
      onSaved()
    } catch (err) { setError(err.message) }
  }

  return (
    <Sheet title="New look" className="maker" onClose={onClose}>
      <form onSubmit={submit}>
        <div className="maker-top">
          <label className={`file slot ${photo ? 'filled' : ''}`}>
            {photo ? <Photo image={photo} alt="Look photo" /> : (
              <>
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8h3l2-3h6l2 3h3v11H4z" /><circle cx="12" cy="13" r="3.5" /></svg>
                Photo
              </>
            )}
            <input type="file" accept="image/*" onChange={pickPhoto} aria-label="Add a photo of the look" />
          </label>
          <label className="field">Name<input name="name" placeholder="My look" maxLength={40} autoComplete="off" /></label>
        </div>
        {kinds}
        <Grid items={shown} chosen={new Set(picked)} onPick={toggle} />

        <div className="actions foot">
          {error && <p role="alert" className="error">{error}</p>}
          <button className="primary" disabled={!photo && picked.length === 0}>
            Save{picked.length > 0 && ` · ${picked.length}${full ? ' max' : ''}`}
          </button>
        </div>
      </form>
    </Sheet>
  )
}
