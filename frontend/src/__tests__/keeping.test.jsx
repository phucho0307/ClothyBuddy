// Nothing is lost by a failure, a reload, Back or a wrong press, and outfits can be changed by hand.
import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import App from '../app/App.jsx'
import * as store from '../app/store.js'
import { BRIEF, garment, image, lookUp, reply, routes, stream } from './helpers.js'

// jsdom has no canvas, so photos pass through untouched.
vi.mock('../app/images.js', async (original) => ({
  ...(await original()),
  shrink: vi.fn(async (blob) => blob),
  toStored: async (blob) => ({ buf: new Uint8Array([1, 2, 3]).buffer, mime: blob.type }),
}))

const NIGHT = { name: 'Night walk', item_ids: ['t', 'b'], why: 'Dark.', missing: '' }
const press = (user, name) => user.click(screen.getByRole('button', { name }))
const pieces = () => screen.getAllByRole('button', { name: /^View black / }).map(b => b.getAttribute('aria-label'))
const eventForm = async (user, title, start, end) => {
  await user.type(screen.getByLabelText('What'), title)
  if (start) fireEvent.change(screen.getByLabelText('From'), { target: { value: start } })
  if (end) fireEvent.change(screen.getByLabelText('To'), { target: { value: end } })
  await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Add' }))
}

let user, asked
beforeEach(async () => {
  user = userEvent.setup()
  asked = 0
  await store.put('garments', garment('t', 'top', 'jumper'))
  await store.put('garments', garment('b', 'bottom', 'trousers'))
  await store.put('garments', garment('j', 'bottom', 'jeans'))
  routes.brief = () => { asked++; return stream({ type: 'brief', brief: BRIEF }) }
  routes.outfits = () => reply({ outfits: [NIGHT] })
})
const dressed = async () => {
  render(<App />)
  await lookUp(user)
  await screen.findByAltText('Night walk')
}

describe('a result', () => {
  it('survives a failed Redo and a reload', async () => {
    await dressed()
    routes.outfits = () => reply({ detail: 'The AI service is busy.' }, 503)
    await press(user, 'New outfits')
    expect(await screen.findByRole('alert')).toHaveTextContent('busy')
    expect(screen.getByAltText('Night walk')).toBeInTheDocument()

    cleanup()   // the page is loaded again, at the same address
    render(<App />)
    expect(await screen.findByAltText('Night walk')).toBeInTheDocument()
    expect(asked).toBe(1)
  })

  it('stays one press away on the first screen', async () => {
    await dressed()
    await press(user, 'Start over')
    expect(screen.queryByAltText('Night walk')).toBeNull()
    await user.click(await within(await screen.findByRole('region', { name: 'Recent' })).findByRole('button', { name: 'goth' }))
    expect(await screen.findByAltText('Night walk')).toBeInTheDocument()
    expect(asked).toBe(1)
  })

  it('waits in Style when it is ready while another tab is open', async () => {
    let finish
    routes.brief = () => new Promise(done => { finish = () => done(stream({ type: 'brief', brief: BRIEF })) })
    render(<App />)
    await lookUp(user)
    await press(user, 'Clothy Buddy')   // does not disturb the search
    expect(screen.getByLabelText('Style')).toHaveValue('goth')
    await press(user, 'Wardrobe')
    finish()
    await waitFor(async () => expect((await store.runs())[0]?.outfits[0].image).toBeTruthy())
    expect(location.hash).toBe('#wardrobe')
    await press(user, 'Style')
    expect(screen.getByAltText('Night walk')).toBeInTheDocument()
  })

  it('is one of the last six', async () => {
    for (let i = 1; i <= 8; i++) await store.addRun({ id: `run:${i}`, outfits: [{}] })
    expect((await store.runs()).map(r => r.id)).toEqual(['run:8', 'run:7', 'run:6', 'run:5', 'run:4', 'run:3'])
  })
})

it('keeps the question when sending the answer fails', async () => {
  routes.brief = () => stream({ type: 'question', thread: 'q', question: 'Which vibe?', options: ['goth', 'y2k'] })
  routes.answer = () => { throw new TypeError('Failed to fetch') }
  render(<App />)
  await lookUp(user)
  await user.click(await screen.findByRole('button', { name: 'y2k' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('Can’t reach the server')
  expect(screen.getByRole('button', { name: 'y2k' })).toBeInTheDocument()
})

it('stops when asked to, without calling it an error', async () => {
  routes.brief = ({ signal }) => new Promise((_, fail) =>
    signal.addEventListener('abort', () => fail(new DOMException('Aborted', 'AbortError'))))
  render(<App />)
  await lookUp(user)
  await user.click(await screen.findByRole('button', { name: 'Stop' }))
  await waitFor(() => expect(screen.getByRole('button', { name: 'Go' })).toBeEnabled())
  expect(screen.getByLabelText('Style')).toHaveValue('goth')
  expect(screen.queryByRole('alert')).toBeNull()
})

it('sends on Enter, but not on the Enter that finishes a word', async () => {
  render(<App />)
  const box = await screen.findByLabelText('Style')
  await user.type(box, 'goth')
  fireEvent.keyDown(box, { key: 'Enter', keyCode: 229 })
  expect(asked).toBe(0)
  await user.type(box, '{Enter}')
  await waitFor(() => expect(asked).toBe(1))
})

it('puts the tab in the address, so Back works', async () => {
  render(<App />)
  await user.click(await screen.findByRole('button', { name: 'Plan' }))
  await press(user, 'Looks')
  expect(location.hash).toBe('#looks')
  history.back()
  await waitFor(() => expect(screen.getByRole('button', { name: 'Plan' })).toHaveAttribute('aria-current', 'page'))
})

describe('changing an outfit by hand', () => {
  it('shows the piece that was pressed, and other clothes only after Swap', async () => {
    await dressed()
    await press(user, 'View black trousers')
    const piece = within(screen.getByRole('dialog', { name: 'black trousers' }))
    expect(piece.getByRole('img', { name: 'black trousers' })).toBeInTheDocument()
    expect(piece.queryByRole('button', { name: 'black jeans' })).toBeNull()

    await press(user, 'Swap')
    const others = within(screen.getByRole('dialog', { name: 'Swap black trousers for' }))
    expect(others.getAllByRole('listitem')).toHaveLength(1)   // the jeans: no tops, and not the trousers again
    await press(user, 'Close')
    expect(pieces()).toEqual(['View black jumper', 'View black trousers'])

    await press(user, 'View black jumper')
    expect(screen.getByRole('button', { name: 'Nothing to swap with' })).toBeDisabled()
  })

  it('hides a picture of other clothes until they are back or drawn', async () => {
    let drawn
    await dressed()
    routes.render = (o) => { drawn = o.body.get('names'); return reply({ image: 'aW1n', mime: 'image/png' }) }
    const swap = async (from, to) => {
      await press(user, `View black ${from}`)
      await press(user, 'Swap')
      await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: `black ${to}` }))
    }
    await swap('trousers', 'jeans')
    expect(pieces()).toEqual(['View black jumper', 'View black jeans'])
    expect(screen.queryByAltText('Night walk')).toBeNull()
    expect(screen.queryByText('Dark.')).toBeNull()

    await swap('jeans', 'trousers')
    expect(screen.getByAltText('Night walk')).toBeInTheDocument()
    expect(screen.getByText('Dark.')).toBeInTheDocument()

    await swap('trousers', 'jeans')
    await press(user, 'Draw')
    expect(await screen.findByAltText('Night walk')).toBeInTheDocument()
    expect(drawn).toContain('jeans')
    expect((await store.runs())[0].outfits[0]).toMatchObject({ item_ids: ['t', 'j'], made: ['t', 'j'], why: '' })
  })

  it('changes the saved copy too, and frees Save once that is removed', async () => {
    await dressed()
    await press(user, 'Save')
    await waitFor(() => expect(screen.getByRole('button', { name: 'Saved' })).toBeDisabled())
    await press(user, 'View black trousers')
    await press(user, 'Take off')
    await waitFor(async () => expect((await store.all('looks'))[0].item_ids).toEqual(['t']))

    await press(user, 'Looks')
    await user.click(await screen.findByRole('button', { name: 'Night walk' }))
    await press(user, 'Remove')
    await waitFor(async () => expect(await store.all('looks')).toHaveLength(0))
    await user.click(await screen.findByRole('button', { name: 'Undo' }))
    await waitFor(async () => expect(await store.all('looks')).toHaveLength(1))

    await user.click(await screen.findByRole('button', { name: 'Night walk' }))
    await press(user, 'Remove')
    await press(user, 'Style')
    expect(await screen.findByRole('button', { name: 'Save' })).toBeEnabled()
  })
})

describe('the wardrobe', () => {
  it('brings deleted clothes back', async () => {
    render(<App />)
    await user.click(await screen.findByRole('button', { name: 'Wardrobe' }))
    await press(user, 'black jumper')
    await press(user, 'Delete')
    await waitFor(async () => expect(await store.get('garments', 't')).toBeUndefined())
    await user.click(await screen.findByRole('button', { name: 'Undo' }))
    await waitFor(async () => expect((await store.get('garments', 't')).image.buf.byteLength).toBe(3))
  })

  it('does not load every photo again after one small change', async () => {
    await store.put('garments', { ...garment('tee', 'top', 'tee'), more: [garment('back', 'top', 'tee')] })
    render(<App />)
    await user.click(await screen.findByRole('button', { name: 'Wardrobe' }))
    const before = URL.createObjectURL.mock.calls.length
    await press(user, 'Select')
    await press(user, 'black jeans')
    await press(user, 'Set aside')
    expect(await screen.findByRole('button', { name: 'black jeans, set aside' })).toBeInTheDocument()
    expect(URL.createObjectURL).toHaveBeenCalledTimes(before)
  })
})

describe('the plan', () => {
  const open = async () => {
    render(<App />)
    await user.click(await screen.findByRole('button', { name: 'Plan' }))
  }
  const events = async () => (await store.get('kv', 'plan')).events

  it('takes a night that ends after midnight, but not a mistyped time', async () => {
    await open()
    await press(user, 'Add on Sat at 19:00')
    await eventForm(user, 'Party', '22:00', '02:00')
    expect(await screen.findByRole('button', { name: 'Sat 22:00 Party' })).toBeInTheDocument()
    await press(user, 'Add on Sat at 23:00')
    await eventForm(user, 'Taxi')   // as offered: 23:00 to 00:00
    expect(await screen.findByRole('button', { name: 'Sat 23:00 Taxi' })).toBeInTheDocument()
    await press(user, 'Add event')
    await eventForm(user, 'Work', '17:00', '09:00')
    expect(screen.getByRole('alert')).toHaveTextContent('ends before it starts')
  })

  it('undoes a delete without losing what was added since', async () => {
    await store.put('kv', { id: 'plan', vibe: '', events: [{ id: 'e', day: 0, start: '09:00', end: '10:00', title: 'Work', note: '' }],
      looks: { e: { item_ids: ['t'], why: '', missing: '' } } })
    await open()
    await press(user, 'Mon 09:00 Work')
    await press(user, 'Delete')
    await press(user, 'Add event')
    await eventForm(user, 'Dentist')
    await press(user, 'Undo')
    await waitFor(async () => expect((await events()).map(e => e.title).sort()).toEqual(['Dentist', 'Work']))
    expect((await store.get('kv', 'plan')).looks.e.item_ids).toEqual(['t'])
  })

  it('wears a saved look, picture and all, without the AI', async () => {
    await store.put('looks', { ...NIGHT, id: 'l', added: 1, style: 'goth', image })
    await store.put('kv', { id: 'plan', vibe: '', looks: {}, events: [{ id: 'e', day: 0, start: '09:00', end: '10:00', title: 'Work', note: '' }] })
    await open()
    await press(user, 'Mon 09:00 Work')
    await user.click(screen.getByText('Wear a saved look'))
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Night walk' }))
    expect(await screen.findByRole('button', { name: 'In Looks' })).toBeDisabled()
    expect((await store.get('kv', 'plan')).looks.e).toMatchObject({ item_ids: ['t', 'b'], saved: 'l', image: { mime: 'image/jpeg' } })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('saves the vibe once, not at every letter', async () => {
    await store.put('kv', { id: 'plan', vibe: '', looks: {}, events: [{ id: 'e', day: 0, start: '09:00', end: '10:00', title: 'Work', note: '' }] })
    await open()
    const box = screen.getByLabelText('Vibe (optional)')
    await user.type(box, 'old money')
    expect((await store.get('kv', 'plan')).vibe).toBe('')
    await user.tab()
    await waitFor(async () => expect((await store.get('kv', 'plan')).vibe).toBe('old money'))
  })
})

it('backs up the pictures inside a plan, and reads older files that lost them', async () => {
  const plan = { id: 'plan', vibe: '', events: [], looks: { e: { item_ids: ['t'], image } } }
  await store.put('kv', plan)
  const read = (blob) => new Promise(done => {
    const r = new FileReader()
    r.onload = () => done(r.result)
    r.readAsText(blob)
  })
  const text = await read(await store.exportBackup())
  await store.eraseAll()
  await store.importBackup(text)
  expect([...new Uint8Array((await store.get('kv', 'plan')).looks.e.image.buf)]).toEqual([1, 2, 3])

  await store.importBackup(JSON.stringify({ app: 'clothy-buddy', version: 1, garments: [], looks: [],
    kv: [{ ...plan, looks: { e: { item_ids: ['t'], image: { buf: {}, mime: 'image/jpeg' } } } }] }))
  expect((await store.get('kv', 'plan')).looks.e).toEqual({ item_ids: ['t'] })
})
