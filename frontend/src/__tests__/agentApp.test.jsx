import 'fake-indexeddb/auto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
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

describe('Clothy Buddy', () => {
  it('asks what you wear before anything else, and sends it', async () => {
    await store.eraseAll()
    await store.put('garments', garment('t', 'top', 'jumper'))
    await store.put('garments', garment('b', 'bottom', 'trousers'))
    let sent
    routes.brief = (o) => { sent = JSON.parse(o.body); return stream({ type: 'brief', brief: BRIEF }) }
    routes.outfits = () => reply({ outfits: [] })
    const user = userEvent.setup()
    render(<App />)
    const start = await screen.findByRole('button', { name: 'Start' })
    expect(start).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Menswear' }))
    await user.click(start)
    await user.click(await screen.findByRole('button', { name: 'Skip all' }))
    await lookUp(user)
    await waitFor(() => expect(sent).toEqual({ style: 'goth', wear: 'men' }))
  })

  it('asks an older install what it wears, once', async () => {
    await store.remove('kv', 'wear')
    const user = userEvent.setup()
    render(<App />)
    await user.click(await screen.findByRole('button', { name: 'Womenswear' }))
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    expect(await screen.findByLabelText('Style')).toBeInTheDocument()
    expect((await store.get('kv', 'wear')).value).toBe('women')
  })

  it('goes from style to generated picture to saved look', async () => {
    await store.put('garments', garment('t', 'top', 'jumper'))
    await store.put('garments', garment('b', 'bottom', 'trousers'))
    routes.brief = () => stream({ type: 'step', text: 'Searching' }, { type: 'brief', brief: BRIEF })
    let sent
    routes.outfits = (o) => {
      sent = o.body
      return reply({ outfits: [{ name: 'Night walk', item_ids: ['t', 'b'], why: 'Dark.', missing: 'a long coat' }] })
    }
    const user = userEvent.setup()
    render(<App />)
    await lookUp(user)
    expect(await screen.findByRole('button', { name: 'Long velvet coat' })).toBeInTheDocument()
    expect(await screen.findByAltText('Night walk')).toBeInTheDocument()   // drawn without another tap

    await user.click(screen.getByRole('button', { name: 'No neon' }))
    await user.click(await screen.findByRole('button', { name: 'New outfits' }))
    expect(await screen.findByAltText('Night walk')).toBeInTheDocument()   // the generated picture

    const body = JSON.parse(sent)
    expect(body.brief.rules.map(r => r.text)).toEqual(['Long velvet coat'])
    expect(body.said).toBe('goth')   // the words as typed, on Redo too
    expect(Object.keys(body.garments[0]).sort()).toEqual(['category', 'colour', 'detail', 'fabric', 'fit', 'id', 'type', 'warmth'])

    await user.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(async () => expect((await store.all('looks'))[0]).toMatchObject({ name: 'Night walk', image: { mime: 'image/png' } }))
  })

  it('does not carry what was written for one search into the next', async () => {
    await store.put('garments', garment('t', 'top', 'jumper'))
    await store.put('garments', garment('b', 'bottom', 'trousers'))
    const contexts = []
    let needs = 'show my muscles'
    routes.brief = () => stream({ type: 'brief', brief: { ...BRIEF, needs } })
    routes.outfits = (o) => { contexts.push(JSON.parse(o.body).context); return reply({ outfits: [] }) }
    const user = userEvent.setup()
    render(<App />)
    const search = async (n) => {
      await user.click(screen.getByRole('button', { name: 'Go' }))
      await waitFor(() => expect(contexts).toHaveLength(n))
      await waitFor(() => expect(screen.getByRole('button', { name: 'Go' })).toBeEnabled())
    }
    await user.type(await screen.findByLabelText('Style'), 'goth')
    await search(1)
    needs = ''
    await search(2)
    await user.type(screen.getByLabelText('Where to (optional)'), 'a concert')
    await search(3)
    expect(contexts).toEqual(['show my muscles', '', ''])
    expect(screen.getByLabelText('Where to (optional)')).toHaveValue('')
  })

  it('shows a picture failure next to its outfit', async () => {
    await store.put('garments', garment('t', 'onepiece', 'dress'))
    await store.put('kv', { id: 'person', image })
    routes.brief = () => stream({ type: 'brief', brief: BRIEF })
    routes.outfits = () => reply({ outfits: [{ name: 'Night walk', item_ids: ['t'], why: 'Dark.', missing: '' }] })
    routes.render = () => reply({ detail: 'It needs billing turned on.' }, 503)
    const user = userEvent.setup()
    render(<App />)
    await lookUp(user)
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('needs billing')
    expect(alert.closest('.outfit')).not.toBeNull()
  })

  it('saves a look made from the user’s own clothes', async () => {
    await store.put('garments', garment('g1', 'top', 'shirt'))
    await store.put('garments', garment('g2', 'bottom', 'jeans'))
    const user = userEvent.setup()
    render(<App />)
    await user.click(await screen.findByRole('button', { name: 'Looks' }))
    await user.click(screen.getByRole('button', { name: 'New look' }))
    const save = screen.getByRole('button', { name: /^Save/ })
    expect(save).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'black shirt' }))
    await user.click(screen.getByRole('button', { name: 'black jeans' }))
    await user.type(screen.getByLabelText('Name'), 'Friday')
    await user.click(save)
    await waitFor(async () => expect((await store.all('looks'))[0]).toMatchObject({ name: 'Friday', mine: true, item_ids: ['g1', 'g2'] }))
    expect(await screen.findByText('Mine')).toBeInTheDocument()
  })

  it('sets clothes aside and deletes them in bulk, and leaves set-aside clothes out of outfits', async () => {
    await store.put('garments', garment('a', 'top', 'shirt'))
    await store.put('garments', garment('b', 'bottom', 'jeans'))
    await store.put('garments', garment('c', 'shoes', 'boots'))
    await store.put('garments', garment('d', 'onepiece', 'dress'))
    const user = userEvent.setup()
    render(<App />)
    await user.click(await screen.findByRole('button', { name: 'Wardrobe' }))
    await user.click(screen.getByRole('button', { name: 'Select' }))
    await user.click(screen.getByRole('button', { name: 'black shirt' }))
    await user.click(screen.getByRole('button', { name: 'black jeans' }))
    await user.click(screen.getByRole('button', { name: 'Set aside' }))
    await waitFor(async () => expect((await store.all('garments')).filter(g => g.away).map(g => g.id).sort()).toEqual(['a', 'b']))

    await user.click(screen.getByRole('button', { name: 'Select' }))   // each action ends selecting
    await user.click(screen.getByRole('button', { name: 'black boots' }))
    await user.click(screen.getByRole('button', { name: 'Delete' }))
    await user.click(screen.getByRole('button', { name: 'Delete 1' }))
    await waitFor(async () => expect((await store.all('garments')).map(g => g.id).sort()).toEqual(['a', 'b', 'd']))

    let sent
    routes.brief = () => stream({ type: 'brief', brief: BRIEF })
    routes.outfits = (o) => { sent = JSON.parse(o.body); return reply({ outfits: [] }) }
    await user.click(screen.getByRole('button', { name: 'Style' }))
    await lookUp(user)
    await waitFor(() => expect(sent.garments.map(g => g.id)).toEqual(['d']))
  })

  it('points an empty wardrobe at adding clothes instead of searching', async () => {
    const user = userEvent.setup()
    render(<App />)
    expect(await screen.findByRole('button', { name: /wardrobe first/ })).not.toHaveClass('glow')
    await lookUp(user)
    expect(screen.getByRole('button', { name: /wardrobe first/ })).toHaveClass('glow')
    expect(fetch).not.toHaveBeenCalled()
  })

  it('treats a wardrobe with everything set aside as empty', async () => {
    await store.put('garments', { ...garment('a', 'top', 'shirt'), away: true })
    const user = userEvent.setup()
    render(<App />)
    await lookUp(user)
    expect(await screen.findByRole('button', { name: /wardrobe first/ })).toHaveClass('glow')
    expect(fetch).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Wardrobe' }))
    expect(screen.getByText('One clear photo per item, nobody in it.')).toBeInTheDocument()
    expect(screen.queryByText('Ready to make your outfits?')).toBeNull()
  })

  it('hides the wardrobe nudge once there are clothes', async () => {
    await store.put('garments', garment('t', 'top', 'shirt'))
    render(<App />)
    await screen.findByLabelText('Style')
    await waitFor(() => expect(screen.queryByRole('button', { name: /wardrobe first/ })).toBeNull())
  })

  it('asks one question for a vague style, then dresses from the answer', async () => {
    await store.put('garments', garment('t', 'top', 'jumper'))
    await store.put('garments', garment('b', 'bottom', 'trousers'))
    routes.brief = () => stream({ type: 'step', text: 'Checking' },
      { type: 'question', thread: 'th1', question: 'Which vibe?', options: ['goth', 'y2k'] })
    let answered
    routes.answer = (o) => { answered = JSON.parse(o.body); return stream({ type: 'brief', brief: BRIEF }) }
    let said
    routes.outfits = (o) => {
      said = JSON.parse(o.body).said
      return reply({ outfits: [{ name: 'Night walk', item_ids: ['t', 'b'], why: 'Dark.', missing: '' }] })
    }
    const user = userEvent.setup()
    render(<App />)
    await user.type(await screen.findByLabelText('Style'), 'something nice')
    await user.click(screen.getByRole('button', { name: 'Go' }))
    expect(await screen.findByRole('heading', { name: 'Which vibe?' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'goth' }))
    expect(await screen.findByAltText('Night walk')).toBeInTheDocument()
    expect(said).toBe('something nice. goth')
    expect(answered).toEqual({ thread: 'th1', style: 'something nice', answer: 'goth', wear: 'both' })
    expect(screen.queryByRole('heading', { name: 'Which vibe?' })).toBeNull()
  })

  it('passes on what the agent says about a brief, and can redo one without rules', async () => {
    await store.put('garments', garment('t', 'onepiece', 'dress'))
    routes.brief = () => stream({ type: 'brief', brief: { ...BRIEF, rules: [], sources: [], note: 'Few sites cover this.' } })
    let dressed = 0
    routes.outfits = () => { dressed++; return reply({ outfits: [] }) }
    const user = userEvent.setup()
    render(<App />)
    await lookUp(user)
    expect(await screen.findByText('Few sites cover this.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'New outfits' }))
    await waitFor(() => expect(dressed).toBe(2))
  })

  it('shows errors sent inside the stream', async () => {
    await store.put('garments', garment('t', 'top', 'shirt'))
    routes.brief = () => stream({ type: 'error', message: 'Nothing useful came up.' })
    const user = userEvent.setup()
    render(<App />)
    await lookUp(user)
    expect(await screen.findByRole('alert')).toHaveTextContent('Nothing useful came up.')
  })

  const TAGS = { category: 'top', type: 'jumper', colour: 'black', fabric: '', detail: '', fit: 'loose', warmth: 'warm' }
  const photos = (n) => Array.from({ length: n }, (_, i) => new File(['x'], `${i}.jpg`, { type: 'image/jpeg' }))
  let waits
  afterEach(() => { waits?.mockRestore(); waits = null })
  const noLongWaits = () => {
    const real = globalThis.setTimeout
    waits = vi.spyOn(globalThis, 'setTimeout').mockImplementation((f, ms, ...rest) => real(f, ms > 9000 ? 0 : ms, ...rest))
  }

  it('reads photos again by itself when the AI was too busy for them', async () => {
    noLongWaits()
    let calls = 0
    routes.tag = () => ++calls <= 3 ? reply({ detail: 'The AI service is busy.' }, 503) : reply(TAGS)
    const user = userEvent.setup()
    render(<App />)
    await user.click(await screen.findByRole('button', { name: 'Wardrobe' }))
    await user.upload(screen.getByLabelText('Add clothes'), photos(5))
    await waitFor(() => expect(screen.getAllByAltText('black jumper')).toHaveLength(5))
    await waitFor(() => expect(screen.getByLabelText('Add clothes')).toBeEnabled())
    expect(calls).toBe(8)
    expect(await store.all('garments')).toHaveLength(5)   // read twice, added once
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('stops trying when the AI stays busy, and does not retry what waiting cannot fix', async () => {
    noLongWaits()
    let calls = 0
    routes.tag = () => { calls++; return reply({ detail: 'The AI service is busy.' }, 503) }
    const user = userEvent.setup()
    render(<App />)
    await user.click(await screen.findByRole('button', { name: 'Wardrobe' }))
    await user.upload(screen.getByLabelText('Add clothes'), photos(2))
    expect(await screen.findByRole('alert')).toHaveTextContent('busy')
    expect(calls).toBe(4)

    calls = 0
    routes.tag = () => { calls++; return reply({ detail: 'Today’s free AI requests are used up. Try again tomorrow.' }, 429) }
    await user.click(screen.getByRole('button', { name: 'Read 2 again' }))
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('tomorrow'))
    expect(calls).toBe(2)
  })

  it('lets a wrong detail be fixed', async () => {
    await store.put('garments', { ...garment('t', 'top', 'jumper'), detail: 'striped' })
    const user = userEvent.setup()
    render(<App />)
    await user.click(await screen.findByRole('button', { name: 'Wardrobe' }))
    await user.click(await screen.findByRole('button', { name: 'black jumper' }))
    const detail = await screen.findByLabelText('Detail')
    expect(detail).toHaveValue('striped')
    await user.clear(detail)
    await user.type(detail, 'plain, cropped')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(async () => expect((await store.get('garments', 't')).detail).toBe('plain, cropped'))
  })

  it('keeps a photo whose labelling failed, and can retry it', async () => {
    routes.tag = () => reply({ detail: 'The AI service is busy.' }, 502)
    const user = userEvent.setup()
    render(<App />)
    await user.click(await screen.findByRole('button', { name: 'Wardrobe' }))
    await user.upload(screen.getByLabelText('Add clothes'), new File(['x'], 'a.jpg', { type: 'image/jpeg' }))
    expect(await screen.findByAltText('Not read yet')).toBeInTheDocument()
    expect(await screen.findByRole('alert')).toHaveTextContent('busy')

    routes.tag = () => reply(TAGS)
    await user.click(screen.getByRole('button', { name: 'Read 1 again' }))
    expect(await screen.findByAltText('black jumper')).toBeInTheDocument()
  })

  const refuse = (detail) => reply({ detail }, 422)

  it('keeps out photos that are not one clear piece, and says why', async () => {
    const answers = [reply(TAGS), refuse('One per photo, please.'), refuse('Can’t wear that.'), refuse('Can’t wear that.')]
    routes.tag = () => answers.shift()
    const user = userEvent.setup()
    render(<App />)
    await user.click(await screen.findByRole('button', { name: 'Wardrobe' }))
    await user.upload(screen.getByLabelText('Add clothes'), photos(4))
    const box = await screen.findByRole('region', { name: 'Not added' })
    await waitFor(() => expect(box.querySelectorAll('img')).toHaveLength(3))
    expect(box).toHaveTextContent('One per photo, please.')
    expect(within(box).getAllByText('Can’t wear that.')).toHaveLength(1)   // said once for both
    await waitFor(async () => expect((await store.all('garments')).map(g => g.type)).toEqual(['jumper']))
    await waitFor(() => expect(screen.queryByAltText('Not read yet')).toBeNull())
    expect(document.querySelector('.error')).toBeNull()

    await user.click(within(box).getByRole('button', { name: 'OK' }))
    expect(screen.queryByRole('region', { name: 'Not added' })).toBeNull()
    expect(screen.getByAltText('black jumper')).toBeInTheDocument()
  })

  it('forgets what it turned away once more photos are added', async () => {
    routes.tag = () => refuse('Can’t wear that.')
    const user = userEvent.setup()
    render(<App />)
    await user.click(await screen.findByRole('button', { name: 'Wardrobe' }))
    await user.upload(screen.getByLabelText('Add clothes'), photos(1))
    await screen.findByText('Can’t wear that.')
    await waitFor(() => expect(screen.getByLabelText('Add clothes')).toBeEnabled())

    routes.tag = () => reply(TAGS)
    await user.upload(screen.getByLabelText('Add clothes'), photos(1))
    expect(await screen.findByAltText('black jumper')).toBeInTheDocument()
    expect(screen.queryByText('Can’t wear that.')).toBeNull()
  })

  it('keeps a photo out when it could only be read later', async () => {
    routes.tag = () => reply({ detail: 'The AI service is busy.' }, 502)
    const user = userEvent.setup()
    render(<App />)
    await user.click(await screen.findByRole('button', { name: 'Wardrobe' }))
    await user.upload(screen.getByLabelText('Add clothes'), photos(1))
    await screen.findByRole('alert')
    expect(await store.all('garments')).toHaveLength(1)   // nobody has looked at it yet

    routes.tag = () => refuse('Can’t wear that.')
    await user.click(screen.getByRole('button', { name: 'Read 1 again' }))
    expect(await screen.findByText('Can’t wear that.')).toBeInTheDocument()
    await waitFor(async () => expect(await store.all('garments')).toHaveLength(0))
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Read/ })).toBeNull())
  })

  it('never takes out clothes that were in the wardrobe before the rule', async () => {
    const { fit: _, ...old } = garment('t', 'top', 'sweater')
    await store.put('garments', old)
    routes.tag = () => refuse('One per photo, please.')
    const user = userEvent.setup()
    render(<App />)
    await user.click(await screen.findByRole('button', { name: 'Wardrobe' }))
    await user.click(await screen.findByRole('button', { name: 'Read 1 again' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('One per photo, please.')
    expect(screen.queryByRole('region', { name: 'Not added' })).toBeNull()
    expect(await store.get('garments', 't')).toMatchObject({ type: 'sweater' })
  })

  it('reads clothes that have no fit yet once more, and keeps what was corrected by hand', async () => {
    const { fit: _, ...old } = garment('t', 'top', 'sweater')
    await store.put('garments', { ...old, colour: 'navy' })
    await store.put('garments', { ...garment('s', 'shoes', 'boots'), fit: undefined })   // shoes have none
    routes.tag = () => reply({ ...TAGS, detail: 'crew neck, long sleeve' })
    const user = userEvent.setup()
    render(<App />)
    await user.click(await screen.findByRole('button', { name: 'Wardrobe' }))
    await user.click(await screen.findByRole('button', { name: 'Read 1 again' }))
    await waitFor(async () => expect(await store.get('garments', 't')).toMatchObject(
      { colour: 'navy', type: 'sweater', fit: 'loose', detail: 'crew neck, long sleeve' }))
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Read/ })).toBeNull())

    await user.click(screen.getByRole('button', { name: 'navy sweater' }))
    expect(await screen.findByLabelText('Fit')).toHaveValue('loose')
    await user.selectOptions(screen.getByLabelText('Fit'), 'Fitted')
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(async () => expect((await store.get('garments', 't')).fit).toBe('fitted'))
  })

  it('plans a work week from a template and keeps it on the device', async () => {
    await store.put('garments', garment('t', 'top', 'shirt'))
    await store.put('garments', garment('b', 'bottom', 'trousers'))
    let sent
    routes.plan = (o) => {
      sent = JSON.parse(o.body)
      return reply({ looks: sent.events.map(e => ({ event_id: e.id, item_ids: ['t', 'b'], why: 'Smart.', missing: '' })) })
    }
    const user = userEvent.setup()
    render(<App />)
    await user.click(await screen.findByRole('button', { name: 'Plan' }))
    await user.click(screen.getByRole('button', { name: /Work week/ }))
    await user.type(screen.getByLabelText('Vibe (optional)'), 'old money')
    await user.click(screen.getByRole('button', { name: 'Dress my week' }))

    expect(await screen.findByRole('button', { name: 'Redo my week' })).toBeInTheDocument()
    expect(sent.events).toHaveLength(5)
    expect(sent.events[0]).toMatchObject({ day: 0, start: '09:00', end: '17:00', title: 'Work' })
    expect(sent.vibe).toBe('old money')
    expect(Object.keys(sent.garments[0]).sort()).toEqual(['category', 'colour', 'detail', 'fabric', 'fit', 'id', 'type', 'warmth'])
    const saved = await store.get('kv', 'plan')
    expect(Object.keys(saved.looks)).toHaveLength(5)

    // Redoing one event plans around the other four.
    await user.click(screen.getByRole('button', { name: 'Wed 09:00 Work' }))
    await user.click(await screen.findByRole('button', { name: 'New outfit' }))
    await waitFor(() => expect(sent.keep).toHaveLength(4))
  })

  it('adds an event on several days and checks the times', async () => {
    const user = userEvent.setup()
    render(<App />)
    await user.click(await screen.findByRole('button', { name: 'Plan' }))
    await user.click(screen.getByRole('button', { name: 'Add on Mon at 18:00' }))
    await user.type(screen.getByLabelText('What'), 'Leg day')
    await user.click(screen.getByRole('button', { name: 'Wed' }))
    await user.click(screen.getByRole('button', { name: 'Fri' }))
    const end = screen.getByLabelText('To')
    await user.clear(end)
    await user.type(end, '17:00')
    await user.click(screen.getByRole('button', { name: 'Add' }))
    expect(screen.getByRole('alert')).toHaveTextContent('ends before it starts')

    await user.clear(end)
    await user.type(end, '19:00')
    await user.click(screen.getByRole('button', { name: 'Add' }))
    for (const day of ['Mon', 'Wed', 'Fri']) {
      expect(await screen.findByRole('button', { name: `${day} 18:00 Leg day` })).toBeInTheDocument()
    }
    expect((await store.get('kv', 'plan')).events).toHaveLength(3)
  })

  it('round-trips a backup and rejects other files', async () => {
    await store.put('garments', garment('t', 'top', 'jumper'))
    const file = await store.exportBackup()
    const text = await new Promise(done => {
      const r = new FileReader()
      r.onload = () => done(r.result)
      r.readAsText(file)
    })
    await store.eraseAll()
    await store.importBackup(text)
    const [row] = await store.all('garments')
    expect(row.type).toBe('jumper')
    expect([...new Uint8Array(row.image.buf)]).toEqual([1, 2, 3])
    await expect(store.importBackup('{"app":"other"}')).rejects.toThrow('isn’t a Clothy Buddy backup')
  })
})
