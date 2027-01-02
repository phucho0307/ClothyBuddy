// Things that happen at the same time: a late answer, a slip of the finger, Back at the wrong moment.
import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import App from '../app/App.jsx'
import * as store from '../app/store.js'
import { drawLook, planWeek, researchStyle } from '../app/client.js'
import { Lines } from '../app/Controls.jsx'
import { BRIEF, garment, image, lookUp, reply, routes, stream } from './helpers.js'

vi.mock('../app/images.js', async (original) => ({
  ...(await original()),
  shrink: vi.fn(async (blob) => blob),
  toStored: async (blob) => ({ buf: new Uint8Array([1, 2, 3]).buffer, mime: blob.type }),
}))

const NIGHT = { name: 'Night walk', item_ids: ['t', 'b'], why: 'Dark.', missing: '' }
const LEG_DAY = { id: 'e', day: 0, start: '09:00', end: '10:00', title: 'Leg day', note: '' }
const photo = (name) => new File(['x'], name, { type: 'image/jpeg' })
const press = (name, where = screen) => user.click(where.getByRole('button', { name }))
const sent = (path) => fetch.mock.calls.filter(([url]) => url.endsWith(path)).map(([, o]) => JSON.parse(o.body))
const later = () => { let go; const wait = new Promise(r => { go = r }); return [wait, go] }
const stored = async () => (await store.get('kv', 'plan')).looks
const openEvent = async (looks = {}, events = [LEG_DAY]) => {
  await store.put('kv', { id: 'plan', vibe: '', events, looks })
  render(<App />)
  await user.click(await screen.findByRole('button', { name: 'Plan' }))
  await user.click(await screen.findByRole('button', { name: 'Mon 09:00 Leg day' }))
}

let user
beforeEach(async () => {
  user = userEvent.setup()
  await store.put('garments', garment('t', 'top', 'jumper'))
  await store.put('garments', garment('b', 'bottom', 'trousers'))
  await store.put('garments', garment('j', 'bottom', 'jeans'))
  routes.brief = () => stream({ type: 'brief', brief: BRIEF })
  routes.outfits = () => reply({ outfits: [NIGHT] })
})

it('closes an open window on Back, which would block the page', async () => {
  render(<App />)
  await user.click(await screen.findByRole('button', { name: 'Wardrobe' }))
  await press('black jeans')
  history.replaceState(null, '', '#plan')
  fireEvent(window, new PopStateEvent('popstate'))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
})

it('has something new to say during a long wait, then stays on the last line', () => {
  vi.useFakeTimers()
  try {
    const { container } = render(<Lines of={['One moment', 'Nearly there']} />)
    expect(container).toHaveTextContent('One moment')
    act(() => vi.advanceTimersByTime(9000))
    expect(container).toHaveTextContent('Nearly there')
    act(() => vi.advanceTimersByTime(90000))
    expect(container).toHaveTextContent('Nearly there')
  } finally { vi.useRealTimers() }
})

describe('a window with a form', () => {
  const outside = (dialog) => {
    fireEvent.pointerDown(dialog, { clientX: 5, clientY: 5 })
    fireEvent.click(dialog, { clientX: 5, clientY: 5 })
  }
  it('closes on a press outside only while nothing is filled in', async () => {
    render(<App />)
    await user.click(await screen.findByRole('button', { name: 'Plan' }))
    await press('Add event')
    outside(screen.getByRole('dialog'))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    await press('Add event')
    await user.type(screen.getByLabelText('What'), 'Dinner')
    outside(screen.getByRole('dialog'))
    expect(screen.getByLabelText('What')).toHaveValue('Dinner')
  })
})

describe('a search', () => {
  it('dresses from the wardrobe as it is when the search ends', async () => {
    const [wait, go] = later()
    routes.brief = async () => { await wait; return stream({ type: 'brief', brief: BRIEF }) }
    routes.tag = () => reply({ category: 'shoes', type: 'boots', colour: 'brown', fabric: '', detail: '', fit: 'none', warmth: 'warm' })
    render(<App />)
    await lookUp(user)
    await press('Wardrobe')
    await user.upload(document.querySelector('.heading input[type=file]'), photo('boots.jpg'))
    await screen.findByRole('button', { name: 'brown boots' })
    go()
    await waitFor(() => expect(sent('/outfits')[0].garments).toHaveLength(4))
  })

  it('stores nothing once everything is erased', async () => {
    const [wait, go] = later()
    let signal
    routes.brief = async (o) => { signal = o.signal; await wait; return stream({ type: 'brief', brief: BRIEF }) }
    render(<App />)
    await lookUp(user)
    await press('Wardrobe')
    await press('Erase all')
    await press('Erase for good')
    await screen.findByRole('button', { name: 'Start' })
    expect(signal.aborted).toBe(true)
    go()
  })

  it('says so in plain words when the connection drops', async () => {
    routes.brief = () => ({ ok: true, body: { getReader: () => ({ read: async () => { throw new TypeError('network error') } }) } })
    await expect(researchStyle('goth', 'both', () => {})).rejects.toThrow('The connection dropped. Try again.')
  })

  it('can bring back the outfits a Redo replaced', async () => {
    render(<App />)
    await lookUp(user)
    await screen.findByAltText('Night walk')
    routes.outfits = () => reply({ outfits: [{ ...NIGHT, name: 'Day walk' }] })
    await press('New outfits')
    await screen.findByAltText('Day walk')
    await press('Undo')
    expect(await screen.findByAltText('Night walk')).toBeInTheDocument()
    expect(screen.queryByAltText('Day walk')).toBeNull()
  })

  it('shows a saved look as it was changed in Looks', async () => {
    render(<App />)
    await lookUp(user)
    await screen.findByAltText('Night walk')
    await press('Save')
    await press('Looks')
    await user.click(await screen.findByRole('button', { name: 'Night walk' }))
    await press('View black trousers')
    await press('Swap')
    await press('black jeans')
    await press('Close')
    await press('Style')
    expect(await screen.findByRole('button', { name: 'View black jeans' })).toBeInTheDocument()
  })

  it('is not joined by a second one from the first screen', async () => {
    render(<App />)
    await lookUp(user)
    await screen.findByAltText('Night walk')
    const [wait, go] = later()
    routes.outfits = async () => { await wait; return reply({ outfits: [NIGHT] }) }
    await press('New outfits')
    await press('Clothy Buddy')
    expect(screen.getByRole('button', { name: 'Goth' })).toBeDisabled()
    go()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Goth' })).toBeEnabled())
  })

  it('keeps both copies of a saved look the same', async () => {
    render(<App />)
    await lookUp(user)
    await screen.findByAltText('Night walk')
    await press('Save')
    const [saved] = await waitFor(async () => { const rows = await store.all('looks'); expect(rows).toHaveLength(1); return rows })
    // Changed and drawn again in Looks, then changed once more here.
    await store.put('looks', { ...saved, item_ids: ['t', 'j'], made: ['t', 'j'], why: 'New.' })
    await press('Looks')
    await user.click(await screen.findByRole('button', { name: 'Night walk' }))
    await press('View black trousers')
    await press('Swap')
    await press('black jeans')
    await press('Close')
    await press('Style')
    await press('View black jeans')
    await press('Swap')
    await press('black trousers')
    await waitFor(async () => {
      const [look] = await store.all('looks')
      const [run] = await store.runs()
      expect(run.outfits[0]).toEqual(look)
      expect(look.item_ids).toEqual(['t', 'b'])
    })
  })
})

describe('the wardrobe', () => {
  const fill = () => Promise.all(Array.from({ length: 8 }, (_, i) => store.put('garments', garment(`s${i}`, 'shoes', `boots ${i}`))))

  it('saves every new photo at once, and shows it whatever kind was chosen', async () => {
    await fill()
    routes.tag = () => new Promise(() => {})   // still reading
    render(<App />)
    await user.click(await screen.findByRole('button', { name: 'Wardrobe' }))
    await press(/^Shoes/)
    await user.upload(document.querySelector('.heading input[type=file]'), Array.from({ length: 5 }, (_, i) => photo(`${i}.jpg`)))
    await waitFor(async () => expect(await store.all('garments')).toHaveLength(16))
    expect(await screen.findAllByRole('button', { name: /Not read yet/ })).toHaveLength(5)
    expect(screen.getByRole('button', { name: 'Erase all' })).toBeDisabled()
  })

  it('adds the kind on screen to what was already chosen', async () => {
    await fill()
    render(<App />)
    await user.click(await screen.findByRole('button', { name: 'Wardrobe' }))
    await press('Select')
    await press('black jeans')
    await press(/^Shoes/)
    await press('All', within(screen.getByRole('toolbar')))
    expect(screen.getByRole('toolbar')).toHaveTextContent('9 selected')
  })

  it('makes a look of 8 pieces at most, without what is set aside', async () => {
    await fill()
    await store.put('garments', { ...garment('x', 'top', 'old shirt'), away: true })
    render(<App />)
    await user.click(await screen.findByRole('button', { name: 'Looks' }))
    await press('New look')
    const grid = within(screen.getByRole('dialog'))
    expect(grid.queryByRole('button', { name: /old shirt/ })).toBeNull()
    for (const b of grid.getAllByRole('button', { name: /^black/ })) await user.click(b)
    expect(grid.getByRole('button', { name: /^Save/ })).toHaveTextContent('Save · 8 max')
  })

  it('gives every photo its own name to be drawn by, whatever is typed in it', async () => {
    let sent
    routes.render = ({ body }) => { sent = body; return reply({ image: 'aW1n', mime: 'image/png' }) }
    await drawLook(null, [{ ...garment('t', 'top', 'tee'), detail: 'crew neck; logo' }, garment('b', 'bottom', 'jeans')], ['b', 't'], 'goth')
    expect(sent.get('names').split(';')).toEqual(['black wool tee, crew neck, logo', ' black wool jeans'])
    expect(sent.get('kinds')).toBe('top;bottom')
    expect(sent.getAll('garments')).toHaveLength(2)
    expect(sent.has('person')).toBe(false)
  })

  it('shares out what is sent of a very big one', async () => {
    routes.plan = () => reply({ looks: [] })
    const many = [...Array.from({ length: 250 }, (_, i) => garment(`t${i}`, 'top', 'tee')), garment('b', 'bottom', 'jeans')]
    await planWeek([LEG_DAY], many, [], '', { wear: 'both' })
    const { garments } = sent('/plan')[0]
    expect(garments).toHaveLength(200)
    expect(garments.some(g => g.id === 'b')).toBe(true)
  })
})

describe('the plan', () => {
  it('does not put a late picture on the outfit that replaced it', async () => {
    const [wait, go] = later()
    routes.render = async () => { await wait; return reply({ image: 'aW1n', mime: 'image/png' }) }
    await store.put('looks', { id: 'l', added: 1, name: 'Sunday', style: 'x', item_ids: ['t', 'j'], why: 'Easy.', missing: '' })
    await openEvent({ e: { item_ids: ['t', 'b'], why: 'Dark.', missing: '' } })
    await press('Draw')
    await user.click(screen.getByText('Wear a saved look'))
    await press('Sunday', within(screen.getByRole('dialog')))
    go()
    await new Promise(r => setTimeout(r, 50))
    expect((await stored()).e).toMatchObject({ item_ids: ['t', 'j'], why: 'Easy.' })
    expect((await stored()).e.image).toBeUndefined()
  })

  it('keeps the outfit of an event the AI skipped', async () => {
    const other = { ...LEG_DAY, id: 'f', title: 'Work', day: 1 }
    const old = { item_ids: ['t', 'b'], why: '', missing: '' }
    routes.plan = () => reply({ looks: [{ event_id: 'e', item_ids: ['t', 'j'], why: '', missing: '' }] })
    await openEvent({ e: old, f: old }, [LEG_DAY, other])
    await press('Close')
    await press('Redo my week')
    await waitFor(async () => expect((await stored()).e.item_ids).toEqual(['t', 'j']))
    expect((await stored()).f.item_ids).toEqual(['t', 'b'])
  })

  it('dresses an event for what was just typed', async () => {
    routes.plan = () => reply({ looks: [{ event_id: 'e', item_ids: ['t', 'j'], why: '', missing: '' }] })
    await openEvent()
    await user.type(screen.getByLabelText('Notes'), 'Outdoors')
    await press('Dress this')
    await waitFor(() => expect(sent('/plan')[0].events[0].note).toBe('Outdoors'))
    expect((await store.get('kv', 'plan')).events[0].note).toBe('Outdoors')
  })

  it('shows a saved photo until its clothes are swapped', async () => {
    await store.put('looks', { id: 'l', added: 1, name: 'Me', mine: true, item_ids: ['t', 'b'], why: '', missing: '', image })
    await openEvent()
    await user.click(screen.getByText('Wear a saved look'))
    await press('Me', within(screen.getByRole('dialog')))
    expect(await screen.findByRole('button', { name: 'View Leg day' })).toBeInTheDocument()
    await press('View black trousers')
    await press('Swap')
    await press('black jeans')
    expect(screen.queryByRole('button', { name: 'View Leg day' })).toBeNull()
  })

  it('holds no more events than can be dressed', async () => {
    await openEvent({}, Array.from({ length: 28 }, (_, i) => i ? { ...LEG_DAY, id: `e${i}`, title: `Class ${i}`, day: i % 7 } : LEG_DAY))
    await press('Close')
    await press('Add event')
    await user.type(screen.getByLabelText('What'), 'Dinner')
    await press('Add', within(screen.getByRole('dialog')))
    expect(await screen.findByRole('alert')).toHaveTextContent('28 events')
  })
})
