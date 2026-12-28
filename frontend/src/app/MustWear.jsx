import { useState } from 'react'
import { Piece, Pieces } from './Outfit.jsx'
import { MAX_MUST, together } from './looks.js'

// The clothes every outfit has to include. `onChange` gets their new ids.
export default function MustWear({ pieces, garments, onChange }) {
  const [open, setOpen] = useState(null)   // the piece up close, or {} to add one
  const ids = pieces.map(g => g.id)
  const wear = (next) => { setOpen(null); onChange(together(next, garments)) }
  return (
    <>
      {pieces.length === 0 ? (
        <button className="must-add" onClick={() => setOpen({})}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 6v12M6 12h12" /></svg>Must wear
        </button>
      ) : (
        <div className="must" role="group" aria-label="Must wear">
          <span aria-hidden="true">Must wear</span>
          <Pieces pieces={pieces} most={MAX_MUST} add="Add to must wear" onOpen={setOpen} />
        </div>
      )}
      {open && (
        <Piece piece={open} worn={ids} garments={garments} adding="Must wear" onPick={wear} onClose={() => setOpen(null)}>
          <button aria-pressed="true" onClick={() => wear(ids.filter(id => id !== open.id))}>Must wear</button>
        </Piece>
      )}
    </>
  )
}
