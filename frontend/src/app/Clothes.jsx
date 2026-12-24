import { useState } from 'react'
import Photo from './Photo.jsx'

export const CATEGORIES = [
  ['top', 'Tops'], ['bottom', 'Bottoms'], ['onepiece', 'Dresses and one-pieces', 'Dresses'],
  ['outerwear', 'Outerwear'], ['shoes', 'Shoes'], ['accessory', 'Accessories'],
]
const FEW = 8   // no need to narrow down fewer than this

export const nameOf = (g) => g.type ? `${g.colour} ${g.type}` : 'Not read yet'

// Not read yet first, then by kind, with set-aside clothes last.
export const sorted = (garments) => [
  ...garments.filter(g => !g.category), ...CATEGORIES.flatMap(([id]) => garments.filter(g => g.category === id)),
].sort((a, b) => !!a.away - !!b.away)

// [the clothes to show, the row of kinds that narrows them down, a way back to all of them]
export function useKinds(items) {
  const [kind, setKind] = useState('')
  const kinds = CATEGORIES.map(([id, title, short = title]) => [id, short, items.filter(g => g.category === id)])
    .filter(([, , of]) => of.length)
  const now = kinds.find(([id]) => id === kind)   // gone when its last piece is
  return [now ? now[2] : items, kinds.length > 1 && items.length > FEW && (
    <div className="filters" role="group" aria-label="Kind">
      <button type="button" aria-pressed={!now} onClick={() => setKind('')}>All</button>
      {kinds.map(([id, title, of]) => (
        <button key={id} type="button" aria-pressed={id === kind} onClick={() => setKind(id)}>
          {title} <small>{of.length}</small>
        </button>
      ))}
    </div>
  ), () => setKind('')]
}

export const Hidden = () => (
  <svg className="off" viewBox="0 0 24 24" aria-hidden="true">
    <path d="M3 12s3.5-6 9-6 9 6 9 6-3.5 6-9 6-9-6-9-6z" /><circle cx="12" cy="12" r="2.5" /><path d="M4 20L20 4" />
  </svg>
)

// `chosen` is a Set while several are being picked. `reading` is true while new photos are read.
export function Grid({ items, chosen, reading, onPick }) {
  return (
    <ul className={chosen ? 'grid selecting' : 'grid'}>
      {items.map(g => (
        <li key={g.id} className={g.away ? 'away' : undefined}>
          <button type="button" onClick={() => onPick(g)} disabled={reading && !g.category}
                  aria-pressed={chosen ? chosen.has(g.id) : undefined}>
            <Photo image={g.image} alt={g.away ? `${nameOf(g)}, set aside` : nameOf(g)} />
            {!g.category && <span aria-hidden="true">{reading ? '…' : '?'}</span>}
            {g.away && <Hidden />}
          </button>
        </li>
      ))}
    </ul>
  )
}
