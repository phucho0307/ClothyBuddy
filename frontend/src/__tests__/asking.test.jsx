// What someone asks for beyond the style: clothes every outfit has to include, and the reason when the
// outfits are not quite what was asked.
import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import App from '../app/App.jsx'
import * as store from '../app/store.js'
import { BRIEF, garment, image, lookUp, reply, routes, stream } from './helpers.js'

vi.mock('../app/images.js', async (original) => ({
  ...(await original()),
  toStored: async (blob) => ({ buf: new Uint8Array([1, 2, 3]).buffer, mime: blob.type }),
}))

const NIGHT = { name: 'Night walk', item_ids: ['t', 'b'], why: 'Dark.', missing: '' }
const press = (name, where = screen) => user.click(where.getByRole('button', { name }))
const sent = (path) => fetch.mock.calls.filter(([url]) => url.endsWith(path)).map(([, o]) => o.body)
const asked = () => sent('/outfits').map(JSON.parse)
const dialog = () => within(screen.getByRole('dialog'))
const musts = () => within(screen.getByRole('group', { name: 'Must wear' })).queryAllByRole('button', { name: /^View / })
  .map(b => b.getAttribute('aria-label').slice(5))

let user
beforeEach(async () => {
  user = userEvent.setup()
  await store.put('garments', garment('t', 'top', 'jumper'))
  await store.put('garments', garment('b', 'bottom', 'trousers'))
  await store.put('garments', garment('j', 'bottom', 'jeans'))
  await store.put('garments', garment('d', 'onepiece', 'dress'))
  routes.brief = () => stream({ type: 'brief', brief: BRIEF })
  routes.outfits = () => reply({ outfits: [NIGHT], note: '', error: '' })
})
const dressed = async () => {
  render(<App />)
  await lookUp(user)
  await screen.findByAltText('Night walk')
}

describe('clothes every outfit has to include', () => {
  it('can be chosen in an outfit, for the next Redo', async () => {
    await dressed()
    expect(asked()[0].must_wear).toEqual([])
    await press('View black trousers')
    await press('Must wear', dialog())
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(musts()).toEqual(['black trousers'])
    expect(asked()).toHaveLength(1)   // pictures are few: nothing is made again until they say so

    await press('New outfits')
    await waitFor(() => expect(asked()).toHaveLength(2))
    expect(asked()[1].must_wear).toEqual(['b'])
    await waitFor(() => expect(screen.getByRole('button', { name: 'New outfits' })).toBeEnabled())

    cleanup()   // the page is loaded again
    render(<App />)
    await screen.findByAltText('Night walk')
    expect(musts()).toEqual(['black trousers'])
  })

  it('can be chosen before the first search', async () => {
    render(<App />)
    await user.click(await screen.findByRole('button', { name: 'Must wear' }))
    await press('black jeans', dialog())
    expect(musts()).toEqual(['black jeans'])
    routes.brief = () => stream({ type: 'brief', brief: { ...BRIEF, style: 'surprise me', rules: [], palette: [] } })
    await press('Surprise me')
    await screen.findByAltText('Night walk')
    expect(screen.queryByRole('group', { name: /Style rules/ })).toBeNull()   // there are none
    expect(sent('/brief').map(JSON.parse)).toEqual([{ style: 'Surprise me', wear: 'both' }])   // no word about the clothes
    expect(asked()[0]).toMatchObject({ must_wear: ['j'], said: 'Surprise me' })
    expect(musts()).toEqual(['black jeans'])

    await press('Clothy Buddy')
    expect(screen.queryByRole('group', { name: 'Must wear' })).toBeNull()   // the next search starts clean
  })

  it('are only what can be worn at once: the last one chosen stays', async () => {
    render(<App />)
    await user.click(await screen.findByRole('button', { name: 'Must wear' }))
    const add = async (name) => { await press('Add to must wear'); await press(name, dialog()) }
    await press('black jumper', dialog())
    await add('black trousers')
    expect(musts()).toEqual(['black jumper', 'black trousers'])
    await add('black jeans')
    expect(musts()).toEqual(['black jumper', 'black jeans'])
    await add('black dress')
    expect(musts()).toEqual(['black jumper', 'black dress'])
  })

  it('can be let go of', async () => {
    await dressed()
    const outfit = within(document.querySelector('.outfit'))
    await press('View black jumper')
    await press('Must wear', dialog())
    await press('View black jumper', outfit)
    expect(dialog().getByRole('button', { name: 'Must wear' })).toHaveAttribute('aria-pressed', 'true')
    await press('Must wear', dialog())
    expect(screen.queryByRole('group', { name: 'Must wear' })).toBeNull()

    await press('View black jumper')
    await press('Must wear', dialog())
    await press('View black jumper', within(screen.getByRole('group', { name: 'Must wear' })))
    expect(dialog().getByRole('img', { name: 'black jumper' })).toBeInTheDocument()   // the piece first
    await press('Must wear', dialog())
    expect(screen.queryByRole('group', { name: 'Must wear' })).toBeNull()
  })

  it('still go together when one turns out to be of another kind', async () => {
    await store.put('kv', { id: 'run:1', typed: 'goth', said: 'goth', context: '', must: ['b', 'j'], brief: BRIEF, skipped: [], outfits: [NIGHT] })
    location.hash = '#style/run:1'   // both read as something else when they were chosen
    render(<App />)
    await screen.findByText('Night walk')
    expect(musts()).toEqual(['black jeans'])
  })

  it('leave the list when they are set aside', async () => {
    await dressed()
    await press('View black jumper')
    await press('Must wear', dialog())
    await store.change('garments', 't', g => ({ ...g, away: true }))
    cleanup()
    await store.change('kv', (await store.runs())[0].id, r => ({ ...r, must: ['t', 'gone', 'b'] }))
    render(<App />)
    await screen.findByAltText('Night walk')
    expect(musts()).toEqual(['black trousers'])
    await press('New outfits')
    await waitFor(() => expect(asked().at(-1).must_wear).toEqual(['b']))
  })

  it('are always among the clothes sent, however many there are', async () => {
    await Promise.all(Array.from({ length: 210 }, (_, i) => store.put('garments', { ...garment(`n${i}`, 'top', 'tee'), added: 9 })))
    await store.put('garments', { ...garment('old', 'top', 'polo'), added: 0 })
    await dressed()
    expect(asked()[0].garments).toHaveLength(200)
    expect(asked()[0].garments.some(g => g.id === 'old')).toBe(false)
    await store.change('kv', (await store.runs())[0].id, r => ({ ...r, must: ['old'] }))
    cleanup()
    render(<App />)
    await screen.findByAltText('Night walk')
    await press('New outfits')
    await waitFor(() => expect(asked()).toHaveLength(2))
    expect(asked()[1].garments).toHaveLength(200)
    expect(asked()[1].garments.some(g => g.id === 'old')).toBe(true)
  })
})

const DOWN = 'The AI is busy.', SIMPLE = `${DOWN} Until then, here are simple picks without AI.`

it('lets someone who would rather not choose be surprised', async () => {
  routes.brief = () => stream({ type: 'question', thread: 'q', question: 'Which vibe?', options: ['goth', 'y2k'] })
  routes.answer = () => stream({ type: 'brief', brief: { ...BRIEF, style: 'surprise me', rules: [], palette: [] } })
  render(<App />)
  await lookUp(user)
  await press('Surprise me')
  await screen.findByAltText('Night walk')
  expect(JSON.parse(sent('/answer')[0]).answer).toBe('Surprise me')
  expect(asked()[0].said).toBe('goth. Surprise me')
})

describe('the reason', () => {
  const WHY = 'You said no jeans, but nothing else you own completes an outfit.'

  it('stands above outfits that are not quite what was asked, and comes back with them', async () => {
    routes.outfits = () => reply({ outfits: [NIGHT], note: WHY, error: '' })
    await dressed()
    expect(screen.getByText(WHY)).toBeInTheDocument()
    routes.outfits = () => reply({ outfits: [{ ...NIGHT, name: 'Day walk' }], note: '', error: '' })
    await press('New outfits')
    await screen.findByAltText('Day walk')
    expect(screen.queryByText(WHY)).toBeNull()
    await press('Undo')
    await screen.findByAltText('Night walk')
    expect(screen.getByText(WHY)).toBeInTheDocument()
  })

  it('comes with simple picks when the AI is down, which use up no pictures and replace nothing', async () => {
    const down = (name) => () => reply({ outfits: [{ ...NIGHT, name }], error: DOWN, note: SIMPLE })
    routes.outfits = down('One')
    render(<App />)
    await lookUp(user)
    expect(await screen.findByText(SIMPLE)).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: 'Draw' })).toBeEnabled()
    routes.outfits = down('Two')   // simple picks do make way for others, with what they must wear by now
    await press('New outfits')
    expect(await screen.findByText('Two')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(sent('/render')).toHaveLength(0)

    routes.outfits = () => reply({ outfits: [NIGHT], note: '', error: '' })
    await press('New outfits')
    await screen.findByAltText('Night walk')
    routes.outfits = down('Three')
    await press('New outfits')
    expect(await screen.findByRole('alert')).toHaveTextContent(DOWN)
    expect(screen.getByAltText('Night walk')).toBeInTheDocument()
    expect(screen.queryByText(/simple picks/)).toBeNull()
  })

  it('comes with a request nobody could read, and Redo has it read', async () => {
    routes.brief = () => stream({ type: 'brief', brief: { ...BRIEF, style: 'simple picks', rules: [], error: DOWN } })
    routes.outfits = () => reply({ outfits: [NIGHT], error: DOWN, note: SIMPLE })
    render(<App />)
    await lookUp(user)
    expect(await screen.findByText(SIMPLE)).toBeInTheDocument()

    routes.brief = () => stream({ type: 'brief', brief: { ...BRIEF, needs: 'cold' } })
    routes.outfits = () => reply({ outfits: [NIGHT], note: '', error: '' })
    await user.type(screen.getByLabelText('Where to (optional)'), 'no jeans')
    await press('New outfits')
    await screen.findByAltText('Night walk')
    expect(sent('/brief').map(b => JSON.parse(b).style)).toEqual(['goth', 'goth. no jeans'])
    expect(asked().at(-1)).toMatchObject({ said: 'goth. no jeans', context: 'cold' })
    expect((await store.runs()).map(r => r.brief.style)).toEqual(['goth'])   // the simple picks have made way
  })

  it('keeps the answer to a question when it could not be read, so it is not asked again', async () => {
    routes.brief = () => stream({ type: 'question', thread: 'q', question: 'Which vibe?', options: ['goth', 'y2k'] })
    routes.answer = () => stream({ type: 'brief', brief: { ...BRIEF, style: 'simple picks', rules: [], error: DOWN } })
    routes.outfits = () => reply({ outfits: [NIGHT], error: DOWN, note: SIMPLE })
    render(<App />)
    await lookUp(user)
    await user.click(await screen.findByRole('button', { name: 'y2k' }))
    await screen.findByText(SIMPLE)
    routes.brief = () => stream({ type: 'brief', brief: BRIEF })
    await press('New outfits')
    await waitFor(() => expect(sent('/brief').map(b => JSON.parse(b).style)).toEqual(['goth', 'goth. y2k']))
  })

  it('is all there is while no clothes have been read yet', async () => {
    for (const { id } of await store.all('garments')) await store.remove('garments', id)
    await store.put('garments', { id: 'new', added: 1, image })   // a photo without labels
    routes.brief = () => stream({ type: 'brief', brief: { ...BRIEF, style: 'simple picks', rules: [], error: DOWN } })
    render(<App />)
    await lookUp(user)
    expect(await screen.findByRole('alert')).toHaveTextContent(DOWN)
    expect(screen.queryByText('simple picks')).toBeNull()
    expect(asked()).toEqual([])
  })

  it('never costs the good results of earlier: simple picks and unfinished searches go first', async () => {
    const row = (n, more) => ({ id: `run:${n}`, brief: BRIEF, outfits: [NIGHT], ...more })
    for (const n of [1, 2, 3, 4, 5]) await store.addRun(row(n))
    await store.addRun(row(6, { simple: true }))
    await store.addRun(row(7, { outfits: [] }))
    await store.addRun(row(8))
    expect((await store.runs()).map(r => r.id)).toEqual(['run:8', 'run:5', 'run:4', 'run:3', 'run:2', 'run:1'])
    await store.addRun(row(9))
    expect((await store.runs()).map(r => r.id)).toEqual(['run:9', 'run:8', 'run:5', 'run:4', 'run:3', 'run:2'])
  })
})

describe('the reason in a week', () => {
  const event = (id, day, title) => ({ id, day, start: '09:00', end: '17:00', title, note: '' })
  const look = (event_id, ...item_ids) => ({ event_id, item_ids, why: 'A simple pick from your wardrobe.', missing: '' })
  const open = async (looks) => {
    await store.put('kv', { id: 'plan', vibe: '', events: [event('e', 0, 'Work'), event('f', 1, 'Dinner')], looks })
    location.hash = '#plan'
    render(<App />)
    await screen.findByText('Dinner')
  }
  const worn = async (id) => (await store.get('kv', 'plan')).looks[id]?.item_ids

  it('comes with simple picks for the events that have nothing on', async () => {
    routes.plan = () => reply({ looks: [look('e', 't', 'j'), look('f', 't', 'b')], simple: ['e', 'f'], note: SIMPLE, error: DOWN })
    await open({ e: { id: 'x', item_ids: ['d'], why: 'Dark.' } })
    await press('Redo my week')
    expect(await screen.findByText(SIMPLE)).toBeInTheDocument()
    await waitFor(async () => expect(await worn('f')).toEqual(['t', 'b']))
    expect(await worn('e')).toEqual(['d'])   // what an AI chose stays

    await press('Tue 09:00 Dinner')
    expect(dialog().getByText(SIMPLE)).toBeInTheDocument()
    await press('Close')
    await press('Mon 09:00 Work')
    expect(dialog().queryByText(SIMPLE)).toBeNull()
  })

  it('is gone once the person has changed a simple pick, which is then theirs to keep', async () => {
    routes.plan = () => reply({ looks: [look('e', 't', 'j'), look('f', 't', 'j')], simple: ['e', 'f'], note: SIMPLE, error: DOWN })
    const simple = { why: '', note: SIMPLE, item_ids: ['t', 'b'] }
    await open({ e: { ...simple, id: 'x', made: ['t', 'd'] }, f: { ...simple, id: 'y' } })
    await press('Mon 09:00 Work')
    expect(dialog().queryByText(SIMPLE)).toBeNull()
    await press('Close')
    await press('Redo my week')
    await waitFor(async () => expect(await worn('f')).toEqual(['t', 'j']))
    expect(await worn('e')).toEqual(['t', 'b'])
  })

  it('is an error when there was nothing to add, and goes away once an AI has chosen', async () => {
    routes.plan = () => reply({ looks: [look('e', 't', 'j'), look('f', 't', 'b')], simple: ['e', 'f'], note: SIMPLE, error: DOWN })
    await open({ e: { id: 'x', item_ids: ['d'] }, f: { id: 'y', item_ids: ['d'] } })
    await press('Redo my week')
    expect(await screen.findByRole('alert')).toHaveTextContent(DOWN)
    expect([await worn('e'), await worn('f')]).toEqual([['d'], ['d']])

    await store.change('kv', 'plan', p => ({ ...p, looks: { ...p.looks, f: { ...p.looks.f, note: SIMPLE } } }))
    cleanup()
    render(<App />)
    expect(await screen.findByText(SIMPLE)).toBeInTheDocument()
    routes.plan = () => reply({ looks: [look('e', 't', 'j'), look('f', 't', 'b')], simple: [], note: '', error: '' })
    await press('Redo my week')
    await waitFor(() => expect(screen.queryByText(SIMPLE)).toBeNull())
    expect([await worn('e'), await worn('f')]).toEqual([['t', 'j'], ['t', 'b']])
  })
})
