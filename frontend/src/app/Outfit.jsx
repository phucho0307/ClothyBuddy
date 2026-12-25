import { useState } from 'react'
import Photo from './Photo.jsx'
import Lightbox from './Lightbox.jsx'
import Sheet from './Sheet.jsx'
import { Grid, Hidden, nameOf, sorted, useKinds } from './Clothes.jsx'
import { Lines } from './Controls.jsx'
import { MAX_PIECES, asMade, pictureOf, piecesOf } from './looks.js'

// A look in one frame: its picture, or else its real clothes side by side.
export function Frame({ look, garments }) {
  const image = pictureOf(look)
  if (image) return <Photo image={image} alt={look.name} className="frame" />
  return (
    <span className="frame collage">
      {piecesOf(look, garments).map(g => <Photo key={g.id} image={g.image} alt="" className={g.away ? 'gone' : undefined} />)}
    </span>
  )
}

const DRAWING = ['Getting dressed, no peeking', 'Fixing the collar', 'Striking a pose', 'Say cheese']

// The frame, with the real clothes underneath. Pressing one of them shows it up close; `onChange` gets
// what to change about the look.
export default function Outfit({ look, garments, onChange, children }) {
  const [big, setBig] = useState(false)
  const [open, setOpen] = useState(null)   // the piece up close, or {} to add one
  const image = pictureOf(look)
  const pieces = piecesOf(look, garments)
  const worn = pieces.map(g => g.id)
  return (
    <article className="outfit">
      {look.drawing ? (
        <div className="drawing"><Frame look={{ ...look, image: null }} garments={garments} /><p role="status"><Lines of={DRAWING} /></p></div>
      ) : image ? (
        <button className="peek" aria-label={`View ${look.name}`} onClick={() => setBig(true)}>
          <Frame look={look} garments={garments} />
        </button>
      ) : <Frame look={look} garments={garments} />}
      {big && image && <Lightbox image={image} alt={look.name} onClose={() => setBig(false)} />}
      {look.failed && <p role="alert" className="error">{look.failed}</p>}
      <div className="pieces">
        {pieces.map(g => (
          <button key={g.id} className={g.away ? 'away' : undefined} onClick={() => setOpen(g)}
                  aria-label={`View ${nameOf(g)}${g.away ? ', set aside' : ''}`}>
            <Photo image={g.image} alt="" />
            {g.away && <Hidden />}
          </button>
        ))}
        {pieces.length < MAX_PIECES && (
          <button className="add" aria-label="Add a piece" onClick={() => setOpen({})}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 6v12M6 12h12" /></svg>
          </button>
        )}
      </div>
      <div className="caption">
        <h2>{look.name}</h2>
        <div className="actions">{children}</div>
      </div>
      {look.why && asMade(look) && (
        <details>
          <summary>Why it works</summary>
          <p>{look.why}</p>
          {look.missing && <p>Would help: {look.missing}</p>}
        </details>
      )}
      {open && (
        <Piece piece={open} worn={worn} garments={garments} onClose={() => setOpen(null)}
               onPick={item_ids => { setOpen(null); onChange({ item_ids, made: look.made || worn }) }} />
      )}
    </article>
  )
}

// One piece up close, to swap or take off. Other clothes show only after Swap, or to add a piece.
function Piece({ piece, worn, garments, onPick, onClose }) {
  const [picking, setPicking] = useState(!piece.id)
  const others = sorted(garments.filter(g =>
    !g.away && g.category && !worn.includes(g.id) && (!piece.id || g.category === piece.category)))
  const [shown, kinds] = useKinds(others)
  const name = piece.id && nameOf(piece)
  const pick = (g) => onPick(piece.id ? worn.map(id => id === piece.id ? g.id : id) : [...worn, g.id])
  if (picking) return (
    <Sheet title={name ? `Swap ${name} for` : 'Add a piece'} onClose={onClose}>
      {kinds}
      {shown.length ? <Grid items={shown} onPick={pick} /> : <p className="empty">Everything is on already.</p>}
    </Sheet>
  )
  return (
    <Sheet title={name} onClose={onClose}>
      <Photo image={piece.image} alt={name} className="closeup" />
      <div className="actions foot">
        <button disabled={!others.length} onClick={() => setPicking(true)}>{others.length ? 'Swap' : 'Nothing to swap with'}</button>
        {worn.length > 1 && <button onClick={() => onPick(worn.filter(id => id !== piece.id))}>Take off</button>}
      </div>
    </Sheet>
  )
}
