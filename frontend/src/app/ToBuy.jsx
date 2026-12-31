import { useState } from 'react'
import Photo from './Photo.jsx'
import Lightbox from './Lightbox.jsx'
import { nameOf } from './Clothes.jsx'

// What to buy to suit the style better: a drawing of each piece, why, and the clothes it goes with. Without a
// drawing the words stand alone; `drawing` is true while one may still come.
export default function ToBuy({ pieces, garments, drawing }) {
  const [big, setBig] = useState(null)
  return (
    <section className="tobuy" aria-label="Worth buying">
      <h2>Worth buying</h2>
      <p>Ideas, not ads. Anything like these will do.</p>
      <ul>
        {pieces.map((piece, i) => {
          const own = piece.goes_with.map(id => garments.find(g => g.id === id)).filter(Boolean)
          return (
            <li key={i}>
              {piece.image ? (
                <button className="peek" aria-label={`View ${piece.name}`} onClick={() => setBig(piece)}>
                  <Photo image={piece.image} alt={piece.name} className="frame" />
                </button>
              ) : drawing && <div className="drawing"><span className="frame" /></div>}
              <div>
                <h3>{piece.name}</h3>
                <p>{piece.why}</p>
                {own.length > 0 && (
                  <p className="thumbs">Goes with {own.map(g => <Photo key={g.id} image={g.image} alt={nameOf(g)} />)}</p>
                )}
              </div>
            </li>
          )
        })}
      </ul>
      {big && <Lightbox image={big.image} alt={big.name} onClose={() => setBig(null)} />}
    </section>
  )
}
