import { useRef, useState } from 'react'
import { drawLook } from './client.js'
import { toStored } from './images.js'

export const MAX_PIECES = 8   // the most the server draws in one picture

const ORDER = ['outerwear', 'top', 'onepiece', 'bottom', 'shoes', 'accessory']
export const piecesOf = (look, garments) => look.item_ids.map(id => garments.find(g => g.id === id)).filter(Boolean)
  .sort((a, b) => ORDER.indexOf(a.category) - ORDER.indexOf(b.category))

// A look's picture and reason are about the clothes it was made with (`made`). Once pieces are
// swapped neither is shown, until the same clothes are back or a new picture is drawn.
const same = (a, b) => [...a].sort().join() === [...b].sort().join()
export const asMade = (look) => !look.made || same(look.made, look.item_ids)
export const pictureOf = (look) => (look.mine || asMade(look)) && look.image || null

// Draws looks and remembers which are under way or failed: [{ [look id]: { drawing, failed } }, draw].
// `keep` stores what a finished picture changes.
export function useDrawing(person, garments) {
  const [work, setWork] = useState({})
  const now = useRef()
  now.current = [person, garments]   // a search can end long after it began, with clothes added since
  const set = (id, state) => setWork(w => ({ ...w, [id]: state }))
  const draw = async (look, scene, keep) => {
    set(look.id, { drawing: true })
    try {
      const image = await toStored(await drawLook(...now.current, look.item_ids, scene))
      await keep({ image, made: look.item_ids, ...(!asMade(look) && { why: '', missing: '' }) })
      set(look.id, {})
    } catch (e) {
      set(look.id, { failed: e.message })
    }
  }
  return [work, draw]
}
