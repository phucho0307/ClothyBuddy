import { sidesOf, toBlob } from './images.js'

const BASE = (import.meta.env.VITE_API_BASE_URL || '') + '/api/agent'

async function send(path, options) {
  let res
  try {
    res = await fetch(BASE + path, options)
  } catch (e) {
    if (e.name === 'AbortError') throw e   // the user pressed Stop
    throw new Error('Can’t reach the server. Check your connection.')
  }
  if (res.ok) return res
  const { detail } = await res.json().catch(() => ({}))
  // slowapi's own 429s read like "20 per 1 hour"; ours are sentences.
  if (res.status === 429 && !/\.$/.test(detail || '')) {
    throw new Error('You’ve hit the hourly limit. Try again later.')
  }
  throw Object.assign(new Error(typeof detail === 'string' ? detail : 'Something broke. Try again.'), { status: res.status })
}

// The connection broke after the answer had begun.
const dropped = (e) => { throw e.name === 'AbortError' ? e : new Error('The connection dropped. Try again.') }

const json = (body, signal) => ({
  method: 'POST',
  signal,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
})

export async function tagGarment(blob) {
  const form = new FormData()
  form.append('image', blob, 'garment.jpg')
  return (await send('/tag', { method: 'POST', body: form })).json().catch(dropped)
}

// What someone typed that they never wear, as names in English like the labels.
export async function readNever(text) {
  return (await (await send('/never', json({ text }))).json().catch(dropped)).names
}

// Reads newline-delimited JSON, one event at a time.
async function* events(res) {
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  for (;;) {
    const { done, value } = await reader.read().catch(dropped)
    buffer += done ? decoder.decode() : decoder.decode(value, { stream: true })
    const lines = buffer.split('\n')
    buffer = lines.pop()
    for (const line of lines) yield JSON.parse(line)
    if (done) return
  }
}

// Calls onStep for progress. Returns { brief } or, when the agent needs one answer first, { question }.
async function readStream(res, onStep) {
  for await (const event of events(res)) {
    if (event.type === 'step') onStep(event.text)
    if (event.type === 'error') throw new Error(event.message)
    if (event.type === 'brief') return { brief: event.brief }
    if (event.type === 'question') return { question: event }
  }
  throw new Error('The connection dropped. Try again.')
}

export async function researchStyle(style, wear, onStep, signal) {
  return readStream(await send('/brief', json({ style, wear }, signal)), onStep)
}

// `style` is what was first typed, so the server can start over if the question expired.
export async function answerQuestion(thread, style, answer, wear, onStep, signal) {
  return readStream(await send('/answer', json({ thread, style, answer, wear }, signal)), onStep)
}

// Which rules of a brief were kept or removed. Never blocks or fails the UI.
export function sendFeedback(style, kept, removed) {
  send('/feedback', json({ style, kept, removed })).catch(() => {})
}

const MOST = 200   // clothes the server reads at once
// Of a bigger wardrobe, what must be worn and then the newest of every kind in turn, so that no kind is left out.
const share = (garments, must) => {
  if (garments.length <= MOST) return garments
  const nth = {}
  return garments.map(g => [must.includes(g.id) ? 0 : nth[g.category] = (nth[g.category] || 0) + 1, g])
    .sort(([a], [b]) => a - b).slice(0, MOST).map(([, g]) => g)
}

// What all photos of a piece show, each thing once: a print on the back counts too.
const details = (g) => !g.more?.length ? g.detail
  : [...new Set(sidesOf(g).flatMap(s => (s.detail || '').split(',')).map(d => d.trim()))].filter(Boolean).join(', ')

// What the server sees of a wardrobe: words only, never photos.
const words = (garments, must = []) => share(garments, must).map(g => {
  const { id, category, type, colour, fabric, fit, warmth } = g
  return { id, category, type, colour, fabric, detail: details(g), fit: fit || 'none', warmth }
})

// `said` is the request as typed: the brief alone would lose wishes like "no jeans". Returns { outfits, note, error }:
// why they are not quite what was asked, and why no AI could choose them.
export async function composeOutfits({ garments, must, ...ask }, signal) {
  const res = await send('/outfits', json({ ...ask, garments: words(garments, must), must_wear: must }, signal))
  return res.json().catch(dropped)
}

const picture = ({ image, mime }) => new Blob([Uint8Array.from(atob(image), c => c.charCodeAt(0))], { type: mime })

// What to buy to suit the style better: onPieces gets them in words, then onPicture each drawing, with its place.
export async function suggestPieces({ garments, outfits, ...ask }, onPieces, onPicture, signal) {
  const made = outfits.map(({ name, why, item_ids, missing }) => ({ name, why, item_ids, missing }))
  const own = words(garments, made.flatMap(o => o.item_ids))
  for await (const event of events(await send('/suggest', json({ ...ask, garments: own, outfits: made }, signal)))) {
    if (event.type === 'pieces') onPieces(event.pieces)
    if (event.type === 'picture') await onPicture(event.piece, picture(event))
  }
}

// One outfit per event; `keep` holds looks to plan around instead of replacing, `me` what they told about themselves.
// Returns { looks, simple, note, error }: `simple` are the events no AI dressed, `note` says why, `error` why it dressed none.
export async function planWeek(events, garments, keep, vibe, me, signal) {
  const res = await send('/plan', json({ ...me, events, garments: words(garments), keep, vibe }, signal))
  return res.json().catch(dropped)
}

const ORDER = ['onepiece', 'top', 'bottom', 'outerwear', 'shoes', 'accessory']
// A semicolon ends one piece's name, so none may be in it.
const label = (g) => [/fitted|loose/.test(g.fit) && g.fit, g.colour, g.fabric, g.type].filter(Boolean).join(' ')
  .concat(g.detail ? `, ${g.detail}` : '').replaceAll(';', ',')

// Their photo, lightly touched up and in plain clothes, or null where the server can't do that.
export async function touchUp(photo) {
  const form = new FormData()
  form.append('person', toBlob(photo), 'me.jpg')
  const res = await send('/portrait', { method: 'POST', body: form })
  return res.status === 204 ? null : picture(await res.json().catch(dropped))
}

// Main pieces first: past the model's photo limit, the extras share one combined photo.
export async function drawLook(photo, garments, itemIds, style, build, body) {
  const pieces = itemIds.map(id => garments.find(g => g.id === id)).filter(Boolean)
    .sort((a, b) => ORDER.indexOf(a.category) - ORDER.indexOf(b.category))
  if (!pieces.length) throw new Error('Add a piece first.')   // its clothes were deleted, or it is only a photo
  const form = new FormData()
  if (photo) {
    form.append('person', toBlob(photo), 'me.jpg')
    if (body) form.append('body', JSON.stringify(body))
  } else if (build) form.append('build', build)   // without a photo a model wears it, of their age and size
  form.append('style', style)
  form.append('names', pieces.map(label).join('; ').slice(0, 1200))
  form.append('kinds', pieces.map(g => g.category).join(';'))   // so that the finished picture is checked piece by piece
  pieces.forEach(g => form.append('garments', toBlob(g.image), 'garment.jpg'))
  return picture(await (await send('/render', { method: 'POST', body: form })).json().catch(dropped))
}
