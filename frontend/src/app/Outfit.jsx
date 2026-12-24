import { useState } from 'react'
import Photo from './Photo.jsx'
import Lightbox from './Lightbox.jsx'
import Sheet from './Sheet.jsx'
import { Grid, Hidden, nameOf, sorted, useKinds } from './Clothes.jsx'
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

// The frame, with the real clothes underneath. Pressing one of them changes it; `onChange` gets
// what to change about the look.
export default function Outfit({ look, garments, onChange, children }) {
  const [big, setBig] = useState(false)
  const [changing, setChanging] = useState(null)   // the piece to change, or {} to add one
  const image = pictureOf(look)
  const pieces = piecesOf(look, garments)
  const worn = pieces.map(g => g.id)
  return (
    <article className="outfit">
      {look.drawing ? (
        <div className="drawing"><Frame look={{ ...look, image: null }} garments={garments} /><p role="status">Drawing</p></div>
      ) : image ? (
        <button className="peek" aria-label={`View ${look.name}`} onClick={() => setBig(true)}>
          <Frame look={look} garments={garments} />
        </button>
      ) : <Frame look={look} garments={garments} />}
      {big && image && <Lightbox image={image} alt={look.name} onClose={() => setBig(false)} />}
      {look.failed && <p role="alert" className="error">{look.failed}</p>}
      <div className="pieces">
        {pieces.map(g => (
          <button key={g.id} className={g.away ? 'away' : undefined} onClick={() => setChanging(g)}
                  aria-label={`Change ${nameOf(g)}${g.away ? ', set aside' : ''}`}>
            <Photo image={g.image} alt="" />
            {g.away && <Hidden />}
          </button>
        ))}
        {pieces.length < MAX_PIECES && (
          <button className="add" aria-label="Add a piece" onClick={() => setChanging({})}>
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
      {changing && (
        <Change piece={changing} worn={worn} garments={garments} onClose={() => setChanging(null)}
                onPick={item_ids => { setChanging(null); onChange({ item_ids, made: look.made || worn }) }} />
      )}
    </article>
  )
}

// Swap a piece for another of its kind, take it off, or add one.
function Change({ piece, worn, garments, onPick, onClose }) {
  const [shown, kinds] = useKinds(sorted(garments.filter(g =>
    !g.away && g.category && !worn.includes(g.id) && (!piece.id || g.category === piece.category))))
  const pick = (g) => onPick(piece.id ? worn.map(id => id === piece.id ? g.id : id) : [...worn, g.id])
  return (
    <Sheet title={piece.id ? nameOf(piece) : 'Add a piece'} onClose={onClose}>
      {kinds}
      {shown.length ? <Grid items={shown} onPick={pick} /> : <p className="empty">Nothing else like it in your wardrobe.</p>}
      {piece.id && worn.length > 1 && (
        <div className="actions foot"><button onClick={() => onPick(worn.filter(id => id !== piece.id))}>Take off</button></div>
      )}
    </Sheet>
  )
}
