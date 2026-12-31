import { useRef, useState } from 'react'
import { build } from './about.js'
import { drawLook } from './client.js'
import { toStored } from './images.js'

export const MAX_PIECES = 8   // the most the server draws in one picture

const ORDER = ['outerwear', 'top', 'onepiece', 'bottom', 'shoes', 'accessory']
export const piecesOf = (look, garments) => look.item_ids.map(id => garments.find(g => g.id === id)).filter(Boolean)
  .sort((a, b) => ORDER.indexOf(a.category) - ORDER.indexOf(b.category))

export const MAX_MUST = 5   // the most the server puts in every outfit

// What can be worn at once: one of each kind but accessories, and no bottom with a dress. The last chosen stays.
export const together = (ids, garments) => {
  const kind = (id) => garments.find(g => g.id === id)?.category
  const clash = (a, b) => a === b ? a !== 'accessory' : a !== 'top' && b !== 'top' && [a, b].every(k => /bottom|onepiece/.test(k))
  return ids.reduce((kept, id) => [...kept.filter(k => !clash(kind(k), kind(id))), id], []).slice(-MAX_MUST)
}

// A look's picture and reason are about the clothes it was made with (`made`). Once pieces are
// swapped neither is shown, until the same clothes are back or a new picture is drawn.
const same = (a, b) => [...a].sort().join() === [...b].sort().join()
export const asMade = (look) => !look.made || same(look.made, look.item_ids)
export const pictureOf = (look) => (look.mine || asMade(look)) && look.image || null

// Draws looks and remembers which are under way or failed: [{ [look id]: { drawing, failed } }, draw].
// `keep` stores what a finished picture changes.
export function useDrawing(person, garments, about) {
  const [work, setWork] = useState({})
  const now = useRef()
  now.current = { person, garments, about }   // a search can end long after it began, with clothes added since
  const set = (id, state) => setWork(w => ({ ...w, [id]: state }))
  const draw = async (look, scene, keep) => {
    set(look.id, { drawing: true })
    try {
      const { person, garments, about } = now.current
      const image = await toStored(await drawLook(person, garments, look.item_ids, scene, build(about)))
      await keep({ image, made: look.item_ids, ...(!asMade(look) && { why: '', missing: '' }) })
      set(look.id, {})
    } catch (e) {
      set(look.id, { failed: e.message })
    }
  }
  return [work, draw]
}
