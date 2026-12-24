import { useState } from 'react'
import Photo from './Photo.jsx'
import Lightbox from './Lightbox.jsx'

// The generated picture, with the real clothes it was made from underneath.
export default function Outfit({ look, garments, children }) {
  const items = look.item_ids.map(id => garments.find(g => g.id === id)).filter(Boolean)
  const [big, setBig] = useState(false)
  return (
    <article className="outfit">
      {(look.mine || look.style) && (
        // Over the picture when there is one; otherwise in line, so it never covers text.
        <span className={look.image || look.drawing ? 'kind' : 'kind inline'}>{look.mine ? 'Mine' : look.style}</span>
      )}
      {look.drawing && <div className="render drawing"><p role="status">Drawing</p></div>}
      {!look.drawing && look.image && (
        <button className="peek" aria-label={`View ${look.name}`} onClick={() => setBig(true)}>
          <Photo image={look.image} alt={look.name} className="render" />
        </button>
      )}
      {big && look.image && <Lightbox image={look.image} alt={look.name} onClose={() => setBig(false)} />}
      {look.failed && <p role="alert" className="error">{look.failed}</p>}
      <div className={look.drawing || look.image ? 'pieces strip' : 'pieces'}>
        {items.map(g => <Photo key={g.id} image={g.image} alt={`${g.colour} ${g.type}`} />)}
      </div>
      <div className="caption">
        <h2>{look.name}</h2>
        <div className="actions">{children}</div>
      </div>
      {look.why && (
        <details>
          <summary>Why it works</summary>
          <p>{look.why}</p>
          {look.missing && <p>Would help: {look.missing}</p>}
        </details>
      )}
    </article>
  )
}
