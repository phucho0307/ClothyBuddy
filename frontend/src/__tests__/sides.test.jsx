import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import App from '../app/App.jsx'
import * as store from '../app/store.js'
import { BRIEF, garment, lookUp, reply, routes, stream } from './helpers.js'

// jsdom has no canvas: a photo is kept as the bytes of its file, so each can be told from the others.
vi.mock('../app/images.js', async (original) => ({
  ...(await original()),
  shrink: vi.fn(async (file) => file),
  toStored: async (file) => ({ buf: new TextEncoder().encode(await file.text()).buffer, mime: 'image/jpeg' }),
}))

const photo = (name) => new File([name], `${name}.jpg`, { type: 'image/jpeg' })
const shows = ({ image }) => new TextDecoder().decode(image.buf)
const LABEL = { category: 'top', type: 't-shirt', colour: 'navy', fabric: 'cotton', detail: 'crew neck', side: 'front', fit: 'regular', warmth: 'light' }
const BACK = { ...LABEL, side: 'back', colour: 'navy blue', detail: 'crew neck, big star on the back' }
const refuse = (detail) => reply({ detail }, 422)

// What the server says of each photo, by the name of its file.
let answers
beforeEach(() => {
  answers = {}
  routes.tag = async (o) => {
    const said = answers[await o.body.get('image').text()]
    return typeof said === 'string' ? refuse(said) : reply(said)
  }
})
const openWardrobe = async (user) => {
  render(<App />)
  await user.click(await screen.findByRole('button', { name: 'Wardrobe' }))
}
const add = (user, ...names) => user.upload(screen.getByLabelText('Add clothes'), names.map(photo))
const addSide = (user, ...names) => user.upload(screen.getByLabelText('Add another side'), names.map(photo))
const kept = async () => (await store.all('garments')).sort((a, b) => a.added - b.added).map(g => [g, ...(g.more || [])].map(shows).join('+')).sort()
const press = (user, name) => user.click(screen.getByRole('button', { name }))

describe('Several photos of one piece', () => {
  it('are put in one place when the back is added with its front, which can be undone', async () => {
    answers = { front: LABEL, back: BACK, jeans: { ...LABEL, category: 'bottom', type: 'jeans' } }
    const user = userEvent.setup()
    await openWardrobe(user)
    await add(user, 'jeans', 'front', 'back')
    expect(await screen.findByText('Front and back put together')).toBeInTheDocument()
    expect(await kept()).toEqual(['front+back', 'jeans'])
    await waitFor(() => expect(screen.getByRole('button', { name: 'navy t-shirt' }).querySelectorAll('img')).toHaveLength(2))
    expect(document.querySelector('.heading .count')).toHaveTextContent('2')

    await press(user, 'Undo')
    await waitFor(async () => expect(await kept()).toEqual(['back', 'front', 'jeans']))
  })

  it('stay apart when nothing says they are the same piece', async () => {
    answers = {
      front: LABEL, second: LABEL, red: { ...BACK, colour: 'red' }, coat: { ...BACK, category: 'outerwear' }, pale: { ...LABEL, colour: 'light grey' },
      blue: { ...BACK, colour: 'light blue' },
    }
    const user = userEvent.setup()
    await openWardrobe(user)
    await add(user, 'front', 'second', 'red', 'coat', 'pale', 'blue')
    await waitFor(() => expect(screen.getByLabelText('Add clothes')).toBeEnabled())
    await waitFor(async () => expect((await store.all('garments')).every(g => g.type)).toBe(true))
    expect(await kept()).toEqual(['blue', 'coat', 'front', 'pale', 'red', 'second'])
    expect(screen.queryByText('Front and back put together')).toBeNull()
  })

  it('gives each back the front that was photographed next to it', async () => {
    answers = { x1: LABEL, a1: LABEL, a2: BACK, b1: LABEL, b2: BACK, y2: { ...BACK, colour: 'red' }, y1: { ...LABEL, colour: 'red' }, z2: { ...BACK, colour: 'red' } }
    const user = userEvent.setup()
    await openWardrobe(user)
    await add(user, 'x1', 'a1', 'a2', 'b1', 'b2', 'y2', 'y1', 'z2')
    await screen.findByText('Front and back put together')
    expect(await kept()).toEqual(['a1+a2', 'b1+b2', 'x1', 'y1+y2', 'z2'])   // no front is left for z2
  })

  it('keeps the reason that another photo was not read', async () => {
    answers = { front: LABEL, back: BACK }
    const read = routes.tag
    routes.tag = async (o) => await o.body.get('image').text() === 'other' ? reply({ detail: 'The AI is down.' }, 502) : read(o)
    const user = userEvent.setup()
    await openWardrobe(user)
    await add(user, 'front', 'back', 'other')
    await screen.findByText('Front and back put together')
    expect(screen.getByRole('alert')).toHaveTextContent('The AI is down.')
  })

  it('can be added to a piece, and count for the outfits but not for the picture', async () => {
    await store.put('garments', { ...garment('t', 'top', 'jumper'), detail: 'crew neck, small logo' })
    await store.put('garments', garment('b', 'bottom', 'trousers'))
    answers = { back: { ...BACK, colour: 'dark', detail: 'crew neck, big star on the back' } }
    let sent
    const drawn = []
    routes.brief = () => stream({ type: 'brief', brief: BRIEF })
    routes.outfits = (o) => { sent = JSON.parse(o.body); return reply({ outfits: [{ name: 'Night walk', item_ids: ['t', 'b'], why: '', missing: '' }] }) }
    routes.render = (o) => { drawn.push(o.body); return reply({ image: 'aW1n', mime: 'image/png' }) }
    const user = userEvent.setup()
    await openWardrobe(user)
    await press(user, 'black jumper')
    await addSide(user, 'back')
    await user.click(await screen.findByRole('button', { name: 'Photo 2' }))
    expect(screen.getByLabelText('Item')).toHaveValue('jumper')   // its label stays as it was
    await press(user, 'Close')
    await press(user, 'Style')
    await lookUp(user)
    await waitFor(() => expect(drawn).toHaveLength(1))
    expect(sent.garments.find(g => g.id === 't')).toEqual(
      { id: 't', category: 'top', type: 'jumper', colour: 'black', fabric: 'wool', detail: 'crew neck, small logo, big star on the back', fit: 'regular', warmth: 'warm' })
    expect(drawn[0].getAll('garments')).toHaveLength(2)
    expect(drawn[0].get('names')).not.toContain('star')

    // The other side can be seen from the outfit too.
    await user.click(await screen.findByRole('button', { name: 'View black jumper' }))
    expect(within(await screen.findByRole('dialog')).getAllByRole('button', { name: /^Photo/ })).toHaveLength(2)
  })

  it('are checked like any other photo, and the reason is given where they were added', async () => {
    await store.put('garments', garment('t', 'top', 'jumper'))
    answers = { worn: 'Someone’s wearing it.', shoes: { ...LABEL, category: 'shoes', type: 'boots' }, back: BACK }
    const user = userEvent.setup()
    await openWardrobe(user)
    await press(user, 'black jumper')
    await addSide(user, 'worn', 'shoes', 'back')
    const sheet = screen.getByRole('dialog')
    await waitFor(() => expect(within(sheet).getAllByRole('button', { name: /^Photo/ })).toHaveLength(2))
    const box = within(sheet).getByRole('region', { name: 'Not added' })
    expect(box).toHaveTextContent('Someone’s wearing it.')
    expect(box).toHaveTextContent('Looks like another piece. Add it on its own.')
    expect(await kept()).toEqual([`${shows(garment('t'))}+back`])
    await user.click(within(box).getByRole('button', { name: 'OK' }))
    expect(screen.queryByRole('region', { name: 'Not added' })).toBeNull()
  })

  it('are four at most, and the rest is said', async () => {
    await store.put('garments', garment('t', 'top', 'jumper'))
    answers = { a: BACK, b: 'Blurry.', c: BACK, d: BACK, e: BACK }
    const user = userEvent.setup()
    await openWardrobe(user)
    await press(user, 'black jumper')
    await addSide(user, 'a', 'b', 'c', 'd', 'e')
    await waitFor(() => expect(screen.getAllByRole('button', { name: /^Photo/ })).toHaveLength(4))
    expect(screen.queryByLabelText('Add another side')).toBeNull()
    expect(screen.getByRole('region', { name: 'Not added' })).toHaveTextContent('4 photos at most.')
    expect((await store.get('garments', 't')).more.map(shows)).toEqual(['a', 'c', 'd'])
  })

  it('can change places, and become pieces of their own', async () => {
    const side = { ...garment('s', 'top', 't-shirt'), ...BACK, image: { buf: new TextEncoder().encode('back').buffer, mime: 'image/jpeg' } }
    const front = { buf: new TextEncoder().encode('front').buffer, mime: 'image/jpeg' }
    await store.put('garments', { ...garment('t', 'top', 'jumper'), detail: 'small logo', image: front, more: [side] })
    const user = userEvent.setup()
    await openWardrobe(user)
    await press(user, 'black jumper')
    expect(screen.queryByRole('button', { name: 'Put first' })).toBeNull()   // the first is shown
    await press(user, 'Photo 2')
    await press(user, 'Put first')
    await waitFor(async () => expect(await kept()).toEqual(['back+front']))
    expect(await store.get('garments', 't')).toMatchObject({ type: 'jumper', detail: 'crew neck, big star on the back', more: [{ id: 's', detail: 'small logo' }] })

    await press(user, 'Photo 2')
    await press(user, 'Separate')
    await waitFor(async () => expect(await kept()).toEqual(['back', 'front']))
    expect(await store.get('garments', 's')).toMatchObject({ id: 's', type: 't-shirt', detail: 'small logo' })
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Photo/ })).toBeNull())
  })

  it.each([['Put first', 'Separate'], ['Separate', 'Put first'], ['Separate', 'Separate'], ['Put first', 'Put first'], ['Put first', 'Save'], ['Put first', 'Set aside']])(
    'are all still there after %s and %s in a hurry', async (...names) => {
      const own = (id) => ({ ...garment(id, 'top', 'jumper'), detail: `${id} side`, image: { buf: new TextEncoder().encode(id).buffer, mime: 'image/jpeg' } })
      await store.put('garments', { ...own('front'), more: [own('back')] })
      const user = userEvent.setup()
      await openWardrobe(user)
      await press(user, 'black jumper')
      await press(user, 'Photo 2')
      const buttons = names.map(name => screen.getByRole('button', { name }))
      await act(async () => buttons.forEach(b => b.click()))   // the second before the page has seen what the first did
      await new Promise(r => setTimeout(r, 60))
      const photos = (await store.all('garments')).flatMap(g => [g, ...(g.more || [])])
      expect(photos.map(p => `${shows(p)}: ${p.detail}`).sort()).toEqual(['back: back side', 'front: front side'])
      expect(new Set(photos.map(p => p.id)).size).toBe(2)
    })

  it('keep their own notes when they change places and the label is saved', async () => {
    await store.put('garments', { ...garment('t', 'top', 'jumper'), detail: 'small logo', more: [{ ...garment('s', 'top', 'jumper'), detail: 'big star' }] })
    const user = userEvent.setup()
    await openWardrobe(user)
    await press(user, 'black jumper')
    await press(user, 'Photo 2')
    await press(user, 'Put first')
    await waitFor(() => expect(screen.getByLabelText('Detail')).toHaveValue('big star'))
    await press(user, 'Save')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(await store.get('garments', 't')).toMatchObject({ detail: 'big star', more: [{ detail: 'small logo' }] })
  })

  it('wait until the last ones are read, also when the piece was closed: there are never more than four', async () => {
    await store.put('garments', garment('t', 'top', 'jumper'))
    let answer
    routes.tag = () => new Promise(resolve => { answer = () => resolve(reply(BACK)) })
    const user = userEvent.setup()
    await openWardrobe(user)
    await press(user, 'black jumper')
    await addSide(user, 'a')
    await press(user, 'Close')
    await press(user, 'black jumper')
    expect(screen.getByLabelText('Add another side')).toBeDisabled()
    await waitFor(() => expect(answer).toBeTruthy())
    answer()
    await waitFor(() => expect(screen.getByLabelText('Add another side')).toBeEnabled())
    expect((await store.get('garments', 't')).more).toHaveLength(1)
  })

  it('keeps a photo that was added while its label is being changed', async () => {
    await store.put('garments', garment('t', 'top', 'jumper'))
    let answer
    routes.tag = () => new Promise(resolve => { answer = () => resolve(reply(BACK)) })
    const user = userEvent.setup()
    await openWardrobe(user)
    await press(user, 'black jumper')
    await addSide(user, 'back')
    await user.clear(screen.getByLabelText('Item'))
    await user.type(screen.getByLabelText('Item'), 'sweater')
    await press(user, 'Save')
    await waitFor(() => expect(answer).toBeTruthy())
    answer()
    await waitFor(async () => expect(await store.get('garments', 't')).toMatchObject({ type: 'sweater', more: [{ side: 'back' }] }))
  })

  it.each([['Set aside', ['one'], ['one+back', 'two']], ['Same piece', ['one', 'two'], ['one+back+two']]])(
    'keeps a photo that was just added when “%s” is pressed before the page shows it', async (button, pieces, left) => {
      const own = (id, added) => ({ ...garment(id, 'top', id), added, image: { buf: new TextEncoder().encode(id).buffer, mime: 'image/jpeg' } })
      await store.put('garments', own('one', 2))
      await store.put('garments', own('two', 1))
      const waiting = []
      routes.tag = () => new Promise(resolve => waiting.push(() => resolve(reply(BACK))))
      const user = userEvent.setup()
      await openWardrobe(user)
      await press(user, 'black one')
      await addSide(user, 'back', 'later')   // the first is read, the second takes its time
      await waitFor(() => expect(waiting).toHaveLength(1))
      waiting.shift()()
      await waitFor(async () => expect(await kept()).toEqual(['one+back', 'two']))
      await press(user, 'Close')
      await press(user, 'Select')
      for (const name of pieces) await press(user, `black ${name}`)
      await press(user, button)
      await waitFor(() => expect(screen.queryByRole('toolbar')).toBeNull())
      await new Promise(r => setTimeout(r, 40))
      expect(await kept()).toEqual(left)
    })

  it('cannot be added to a piece that was not read yet: it may turn out to be no piece at all', async () => {
    const { id, added, image } = garment('t', 'top', 'jumper')
    await store.put('garments', { id, added, image })
    const user = userEvent.setup()
    await openWardrobe(user)
    await press(user, 'Not read yet')
    expect(screen.getByLabelText('Item')).toBeInTheDocument()
    expect(screen.queryByLabelText('Add another side')).toBeNull()
  })

  it('keeps a photo that another tab added', async () => {
    await store.put('garments', garment('t', 'top', 'jumper'))
    const user = userEvent.setup()
    await openWardrobe(user)
    await press(user, 'black jumper')
    await store.change('garments', 't', g => ({ ...g, more: [garment('s', 'top', 'jumper')] }))
    await press(user, 'Set aside')
    await waitFor(async () => expect(await store.get('garments', 't')).toMatchObject({ away: true, more: [{ id: 's' }] }))
  })

  it('can be put together by hand, when they are of the same kind', async () => {
    const own = (id, category, added) => ({ ...garment(id, category, id), added, image: { buf: new TextEncoder().encode(id).buffer, mime: 'image/jpeg' } })
    for (const g of [own('one', 'top', 3), own('two', 'top', 2), own('jeans', 'bottom', 1)]) await store.put('garments', g)
    const user = userEvent.setup()
    await openWardrobe(user)
    await press(user, 'Select')
    await press(user, 'black two')
    expect(screen.queryByRole('button', { name: 'Same piece' })).toBeNull()
    await press(user, 'black jeans')
    expect(screen.queryByRole('button', { name: 'Same piece' })).toBeNull()
    await press(user, 'black jeans')
    await press(user, 'black one')
    await press(user, 'Same piece')
    expect(await screen.findByText('Put together')).toBeInTheDocument()
    expect(await kept()).toEqual(['jeans', 'two+one'])   // the first one pressed is in front
    await press(user, 'Undo')
    await waitFor(async () => expect(await kept()).toEqual(['jeans', 'one', 'two']))
  })

  it('come back from a backup', async () => {
    await store.put('garments', { ...garment('t', 'top', 'jumper'), more: [{ ...garment('s', 'top', 'jumper'), image: { buf: new TextEncoder().encode('back').buffer, mime: 'image/jpeg' } }] })
    const file = await (await store.exportBackup()).text()
    await store.eraseAll()
    await store.importBackup(file)
    expect((await store.get('garments', 't')).more.map(shows)).toEqual(['back'])
  })
})
