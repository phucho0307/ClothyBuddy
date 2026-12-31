import { useState } from 'react'
import Photo from './Photo.jsx'
import Lightbox from './Lightbox.jsx'
import Sheet from './Sheet.jsx'
import { Grid, Hidden, nameOf, Sides, sorted, useKinds } from './Clothes.jsx'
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

// Real clothes in a row, with a way to add one. `onOpen` gets the piece that was pressed, or {}.
export function Pieces({ pieces, most, add, onOpen }) {
  return (
    <div className="pieces">
      {pieces.map(g => (
        <button key={g.id} className={g.away ? 'away' : undefined} onClick={() => onOpen(g)}
                aria-label={`View ${nameOf(g)}${g.away ? ', set aside' : ''}`}>
          <Photo image={g.image} alt="" />
          {g.away && <Hidden />}
        </button>
      ))}
      {pieces.length < most && (
        <button className="add" aria-label={add} onClick={() => onOpen({})}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 6v12M6 12h12" /></svg>
        </button>
      )}
    </div>
  )
}

// The frame, with the real clothes underneath. Pressing one of them shows it up close; `onChange` gets
// what to change about the look. With `onMust`, a piece can be asked for in every outfit (`must`: those that are).
export default function Outfit({ look, garments, must, onMust, onChange, children }) {
  const [big, setBig] = useState(false)
  const [open, setOpen] = useState(null)   // the piece up close, or {} to add one
  const image = pictureOf(look)
  const pieces = piecesOf(look, garments)
  const worn = pieces.map(g => g.id)
  const wear = (item_ids) => { setOpen(null); onChange({ item_ids, made: look.made || worn }) }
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
      <Pieces pieces={pieces} most={MAX_PIECES} add="Add a piece" onOpen={setOpen} />
      <div className="caption">
        <h2>{look.name}</h2>
        <div className="actions">{children}</div>
      </div>
      {look.why && asMade(look) && (
        <details>
          <summary>Why this</summary>
          <p>{look.why}</p>
          {look.missing && <p>Would help: {look.missing}</p>}
        </details>
      )}
      {open && (
        <Piece piece={open} worn={worn} garments={garments} adding="Add a piece" onPick={wear} onClose={() => setOpen(null)}>
          {worn.length > 1 && <button onClick={() => wear(worn.filter(id => id !== open.id))}>Take off</button>}
          {onMust && !open.away && (
            <button aria-pressed={must.includes(open.id)} onClick={() => { setOpen(null); onMust(open) }}>Must wear</button>
          )}
        </Piece>
      )}
    </article>
  )
}

// One piece up close, to swap or do what the buttons in it say. Other clothes show only after Swap, or to add one.
export function Piece({ piece, worn, garments, adding, onPick, onClose, children }) {
  const [picking, setPicking] = useState(!piece.id)
  const others = sorted(garments.filter(g =>
    !g.away && g.category && !worn.includes(g.id) && (!piece.id || g.category === piece.category)))
  const [shown, kinds] = useKinds(others)
  const name = piece.id && nameOf(piece)
  const pick = (g) => onPick(piece.id ? worn.map(id => id === piece.id ? g.id : id) : [...worn, g.id])
  if (picking) return (
    <Sheet title={name ? `Swap ${name} for` : adding} onClose={onClose}>
      {kinds}
      {shown.length ? <Grid items={shown} onPick={pick} /> : <p className="empty">Everything is on already.</p>}
    </Sheet>
  )
  return (
    <Sheet title={name} onClose={onClose}>
      <Sides piece={piece} alt={name} className="closeup" />
      <div className="actions foot">
        <button disabled={!others.length} onClick={() => setPicking(true)}>{others.length ? 'Swap' : 'Nothing to swap with'}</button>
        {children}
      </div>
    </Sheet>
  )
}
