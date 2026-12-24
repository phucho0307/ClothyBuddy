import { toBlob } from './images.js'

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

// Reads newline-delimited JSON; calls onStep for progress.
// Returns { brief } or, when the agent needs one answer first, { question }.
async function readStream(res, onStep) {
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  for (;;) {
    const { done, value } = await reader.read().catch(dropped)
    buffer += done ? decoder.decode() : decoder.decode(value, { stream: true })
    const lines = buffer.split('\n')
    buffer = lines.pop()
    for (const line of lines) {
      const event = JSON.parse(line)
      if (event.type === 'step') onStep(event.text)
      if (event.type === 'error') throw new Error(event.message)
      if (event.type === 'brief') return { brief: event.brief }
      if (event.type === 'question') return { question: event }
    }
    if (done) throw new Error('The connection dropped. Try again.')
  }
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
// Of a bigger wardrobe, the newest of every kind in turn, so that no kind is left out.
const share = (garments) => {
  if (garments.length <= MOST) return garments
  const nth = {}
  return garments.map(g => [nth[g.category] = (nth[g.category] || 0) + 1, g])
    .sort(([a], [b]) => a - b).slice(0, MOST).map(([, g]) => g)
}

// What the server sees of a wardrobe: words only, never photos.
const words = (garments) => share(garments).map(({ id, category, type, colour, fabric, detail, warmth }) =>
  ({ id, category, type, colour, fabric, detail, warmth }))

// `said` is the request as typed: the brief alone would lose wishes like "no jeans".
export async function composeOutfits(brief, garments, context, wear, said, signal) {
  const res = await send('/outfits', json({ brief, garments: words(garments), context, wear, said }, signal))
  return (await res.json().catch(dropped)).outfits
}

// One outfit per event; `keep` holds looks to plan around instead of replacing.
export async function planWeek(events, garments, keep, vibe, wear, signal) {
  const res = await send('/plan', json({ events, garments: words(garments), keep, vibe, wear }, signal))
  return (await res.json().catch(dropped)).looks
}

const ORDER = ['onepiece', 'top', 'bottom', 'outerwear', 'shoes', 'accessory']
const label = (g) => [g.colour, g.fabric, g.type].filter(Boolean).join(' ') + (g.detail ? `, ${g.detail}` : '')

// Main pieces first: past the model's photo limit, the extras share one combined photo.
export async function drawLook(person, garments, itemIds, style) {
  const pieces = itemIds.map(id => garments.find(g => g.id === id)).filter(Boolean)
    .sort((a, b) => ORDER.indexOf(a.category) - ORDER.indexOf(b.category))
  if (!pieces.length) throw new Error('Add a piece first.')   // its clothes were deleted, or it is only a photo
  return renderLook(person && toBlob(person.image), pieces.map(g => toBlob(g.image)), pieces.map(label), style)
}

export async function renderLook(personBlob, garmentBlobs, names, style) {
  const form = new FormData()
  if (personBlob) form.append('person', personBlob, 'me.jpg')   // without one, a model wears it
  form.append('style', style)
  form.append('names', names.join('; ').slice(0, 1200))
  garmentBlobs.forEach(b => form.append('garments', b, 'garment.jpg'))
  const { image, mime } = await (await send('/render', { method: 'POST', body: form })).json().catch(dropped)
  return new Blob([Uint8Array.from(atob(image), c => c.charCodeAt(0))], { type: mime })
}
