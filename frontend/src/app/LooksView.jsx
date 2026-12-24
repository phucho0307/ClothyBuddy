import { useEffect, useRef, useState } from 'react'
import * as store from './store.js'
import { shrink, toStored } from './images.js'
import Outfit from './Outfit.jsx'
import Photo from './Photo.jsx'

const FILTERS = [['all', 'All'], ['made', 'Generated'], ['mine', 'Mine']]

export default function LooksView({ looks, garments, reload }) {
  const [making, setMaking] = useState(false)
  const [filter, setFilter] = useState('all')
  const shown = looks.filter(l => filter === 'all' || (filter === 'mine') === !!l.mine)
  const both = looks.some(l => l.mine) && looks.some(l => !l.mine)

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
      <div className="looks">
        {shown.map(look => (
          <Outfit key={look.id} look={look} garments={garments}>
            <button onClick={async () => { await store.remove('looks', look.id); reload() }}>Remove</button>
          </Outfit>
        ))}
      </div>

      {making && <Maker garments={garments} onClose={() => setMaking(false)}
                        onSaved={() => { setMaking(false); setFilter('all'); reload() }} />}
    </div>
  )
}

// Builds a look from the user's own clothes, with an optional photo of them wearing it.
function Maker({ garments, onClose, onSaved }) {
  const ref = useRef(null)
  const [picked, setPicked] = useState([])
  const [photo, setPhoto] = useState(null)
  const [error, setError] = useState('')
  useEffect(() => { ref.current.showModal() }, [])

  const toggle = (id) => setPicked(p => p.includes(id) ? p.filter(x => x !== id) : [...p, id])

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
    await store.put('looks', {
      id: store.newId(), added: Date.now(), mine: true, name, item_ids: picked,
      why: '', missing: '', ...(photo && { image: photo }),
    })
    onSaved()
  }

  return (
    <dialog ref={ref} className="maker" onClose={onClose} aria-label="New look">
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
        {error && <p role="alert" className="error">{error}</p>}

        {garments.length > 0 && (
          <ul className="picks" aria-label="Pieces">
            {garments.map(g => (
              <li key={g.id}>
                <button type="button" aria-pressed={picked.includes(g.id)} onClick={() => toggle(g.id)}>
                  <Photo image={g.image} alt={g.type ? `${g.colour} ${g.type}` : 'Item'} />
                </button>
              </li>
            ))}
          </ul>
        )}

        <div className="actions">
          <button className="primary" disabled={!photo && picked.length === 0}>
            Save{picked.length > 0 && ` · ${picked.length}`}
          </button>
          <button type="button" onClick={() => ref.current.close()}>Cancel</button>
        </div>
      </form>
    </dialog>
  )
}
