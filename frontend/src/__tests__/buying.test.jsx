// What to buy to suit the style better: it follows the outfits, and never gets in their way.
import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import App from '../app/App.jsx'
import * as store from '../app/store.js'
import { BRIEF, garment, lookUp, reply, routes, stream } from './helpers.js'

vi.mock('../app/images.js', async (original) => ({
  ...(await original()),
  toStored: async (blob) => ({ buf: new Uint8Array([1, 2, 3]).buffer, mime: blob.type }),
}))

const NIGHT = { name: 'Night walk', item_ids: ['t', 'b'], why: 'Dark.', missing: 'lace-up boots' }
const BOOTS = { name: 'platform boots', why: 'Your outfits have no shoes yet.', goes_with: ['b', 'gone'],
  wear: 'now and then', limits: 'Too heavy for warm days' }
const CHOKER = { name: 'silver choker', why: '', goes_with: [], wear: 'most weeks', limits: 'Shiny' }
const pieces = (...pieces) => ({ type: 'pieces', pieces })
const drawing = (piece) => ({ type: 'picture', piece, image: 'aW1n', mime: 'image/jpeg' })
const asked = () => fetch.mock.calls.filter(([url]) => url.endsWith('/suggest')).map(([, o]) => JSON.parse(o.body))
const advice = async () => within(await screen.findByRole('region', { name: 'Worth buying' }))
// A stream that says each event when it is told to.
const slowly = () => {
  const waiting = [], said = []
  const next = () => said.length && waiting.length && waiting.shift()(said.shift())
  const say = (e) => { said.push(e ? { value: new TextEncoder().encode(JSON.stringify(e) + '\n'), done: false } : { done: true }); next() }
  return [say, { ok: true, body: { getReader: () => ({ read: () => new Promise(r => { waiting.push(r); next() }) }) } }]
}

let user
beforeEach(async () => {
  user = userEvent.setup()
  await store.put('garments', garment('t', 'top', 'jumper'))
  await store.put('garments', garment('b', 'bottom', 'trousers'))
  routes.brief = () => stream({ type: 'brief', brief: BRIEF })
  routes.outfits = () => reply({ outfits: [NIGHT], note: 'No boots yet.', error: '' })
})
const dressed = async () => {
  render(<App />)
  await lookUp(user)
  await screen.findByAltText('Night walk')
}

describe('what to buy', () => {
  it('follows the outfits: each piece with its reason, the clothes it goes with and a drawing', async () => {
    routes.suggest = () => stream(pieces(BOOTS, CHOKER), drawing(0), drawing(1))
    await dressed()
    const all = await advice()
    expect(all.getByText(BOOTS.why)).toBeInTheDocument()
    expect(all.getByAltText('black trousers')).toBeInTheDocument()
    expect(all.getByText('Now and then: too heavy for warm days')).toBeInTheDocument()
    expect(all.getByText('You’d wear it most weeks')).toBeInTheDocument()   // nothing against it, then
    expect(all.getAllByText(/Goes with/)).toHaveLength(1)   // the other goes with nothing they still have
    expect(asked()).toMatchObject([{ said: 'goth', note: 'No boots yet.', wear: 'both', garments: [{ id: 'b' }, { id: 't' }],
      outfits: [{ name: 'Night walk', item_ids: ['t', 'b'], missing: 'lace-up boots' }] }])
    expect(JSON.stringify(asked())).not.toMatch(/"(image|buf)"/)   // words only, never a photo
    expect(screen.queryByText(/Would help/)).toBeNull()   // said once, not twice

    await user.click(await all.findByRole('button', { name: 'View silver choker' }))
    expect(screen.getByRole('dialog', { name: 'silver choker' })).toBeInTheDocument()

    cleanup()   // the page is loaded again
    render(<App />)
    expect((await advice()).getAllByRole('button', { name: /^View / })).toHaveLength(2)
    expect(asked()).toHaveLength(1)
  })

  it('shows three of the clothes it goes with, and how many more', async () => {
    const ids = ['a', 'c', 'd', 'e']
    for (const id of ids) await store.put('garments', garment(id, 'top', `tee ${id}`))
    routes.suggest = () => stream(pieces({ ...BOOTS, goes_with: ['b', ...ids] }))
    await dressed()
    const all = await advice()
    expect(all.getAllByAltText(/^black/)).toHaveLength(3)
    expect(all.getByText('+2')).toBeInTheDocument()
  })

  it('still shows advice kept from before', async () => {
    routes.suggest = () => stream(pieces({ name: 'platform boots', why: 'Dressier.', goes_with: ['b'] }))
    await dressed()
    expect((await advice()).getByText('Dressier.')).toBeInTheDocument()
    expect(screen.queryByText(/wear it|undefined/)).toBeNull()
  })

  it('is only words where nothing could be drawn', async () => {
    const [say, res] = slowly()
    routes.suggest = () => res
    await dressed()
    say(pieces(BOOTS, CHOKER))
    await advice()
    expect(document.querySelectorAll('.tobuy .drawing')).toHaveLength(2)
    say(drawing(1))
    say()
    await waitFor(() => expect(document.querySelectorAll('.tobuy .drawing')).toHaveLength(0))
    const all = await advice()
    expect(all.getByRole('button', { name: 'View silver choker' })).toBeInTheDocument()
    expect(all.queryByRole('button', { name: 'View platform boots' })).toBeNull()
    expect(all.getByText('platform boots')).toBeInTheDocument()
  })

  it.each([
    ['the server is down', () => reply({ detail: 'Broken.' }, 503)],
    ['the AI is', () => stream({ type: 'error', message: 'The AI service is busy.' })],
    ['there is nothing to add', () => stream(pieces())],
  ])('is left out without a word when %s', async (_, answer) => {
    routes.suggest = answer
    await dressed()
    await waitFor(() => expect(asked()).toHaveLength(1))
    await waitFor(() => expect(screen.getByRole('button', { name: 'New outfits' })).toBeEnabled())
    expect(screen.queryByRole('region', { name: 'Worth buying' })).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByText('Would help: lace-up boots')).toBeInTheDocument()   // so the short tip stays
  })

  it('is about the outfits on screen, also after Redo and Undo', async () => {
    const [say, first] = slowly()
    routes.suggest = () => first
    await dressed()
    say(pieces(BOOTS))
    await advice()
    const [sayNext, next] = slowly()
    routes.suggest = () => next
    routes.outfits = () => reply({ outfits: [{ ...NIGHT, name: 'Day walk' }], note: '', error: '' })
    await user.click(screen.getByRole('button', { name: 'New outfits' }))
    await screen.findByAltText('Day walk')
    expect(screen.queryByText('platform boots')).toBeNull()   // it was about the others
    sayNext(pieces(CHOKER))
    sayNext()
    expect(await (await advice()).findByText('silver choker')).toBeInTheDocument()
    say(drawing(0))   // a late drawing of the boots
    say()
    await new Promise(r => setTimeout(r, 50))
    expect((await advice()).queryByRole('button', { name: /^View / })).toBeNull()

    await user.click(screen.getByRole('button', { name: 'Undo' }))
    expect(await (await advice()).findByText('platform boots')).toBeInTheDocument()
    expect((await advice()).queryByText('silver choker')).toBeNull()
  })

  it('is not asked for simple picks', async () => {
    routes.outfits = () => reply({ outfits: [NIGHT], note: 'Simple picks.', error: 'The AI is busy.' })
    render(<App />)
    await lookUp(user)
    await screen.findByText('Simple picks.')
    expect(asked()).toEqual([])
  })
})
