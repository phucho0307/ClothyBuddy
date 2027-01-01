import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import App from '../app/App.jsx'
import * as store from '../app/store.js'
import { build, measured, optionsOf, QUESTIONS, said, told } from '../app/about.js'
import { BRIEF, garment, image, lookUp, reply, routes, stream } from './helpers.js'

// jsdom has no canvas, so photos pass through untouched.
vi.mock('../app/images.js', async (original) => ({
  ...(await original()),
  shrink: vi.fn(async (blob) => blob),
  toStored: async (blob) => ({ buf: new Uint8Array([1, 2, 3]).buffer, mime: blob.type }),
}))

const press = (user, name) => user.click(screen.getByRole('button', { name }))
const title = (name) => screen.findByRole('heading', { name })
const stored = () => store.get('kv', 'about')

// What the server was sent, by the last part of the path.
let sent
beforeEach(async () => {
  sent = {}
  await store.put('garments', garment('t', 'top', 'jumper'))
  await store.put('garments', garment('b', 'bottom', 'trousers'))
  const keep = (path, answer) => { routes[path] = (o) => { sent[path] = JSON.parse(o.body); return answer(sent[path]) } }
  keep('brief', () => stream({ type: 'brief', brief: BRIEF }))
  keep('outfits', () => reply({ outfits: [{ name: 'Night walk', item_ids: ['t', 'b'], why: 'Dark.', missing: '' }] }))
  keep('suggest', () => stream({ type: 'pieces', pieces: [] }))
  keep('never', () => reply({ names: ['pink', 'turtlenecks'] }))
  routes.render = (o) => { sent.render = o.body; return reply({ image: 'aW1n', mime: 'image/png' }) }
})

describe('Questions on first launch', () => {
  beforeEach(() => store.remove('kv', 'about'))

  it('come once, go on by themselves after a choice, and reach every request but the search', async () => {
    const user = userEvent.setup()
    const { unmount } = render(<App />)
    await title('What do you do?')
    await press(user, 'Office')
    await title('What do people wear there?')
    await press(user, 'Suits')
    await title('At a party, you’re…')
    await press(user, 'Already home')
    await title('How should clothes fit?')
    await press(user, 'Skip')
    await title('Anything to show off or play down?')
    await user.click(within(screen.getByRole('group', { name: 'Play down' })).getByRole('button', { name: 'Belly' }))
    await press(user, 'Next')
    await title('What will you never wear?')
    await press(user, 'Leather')
    await press(user, 'Big logos')
    await user.type(screen.getByLabelText('Pink, turtlenecks…'), 'áo hồng, cổ lọ')
    await press(user, 'Next')
    await title('What’s your weather like?')
    await press(user, 'Hot all year')
    await title('How old are you?')
    await press(user, '25–34')
    await title('What’s your size?')
    fireEvent.change(screen.getByLabelText('Height'), { target: { value: '165' } })
    await press(user, 'M')
    await press(user, 'Next')
    await title('Got a tape measure?')
    fireEvent.change(screen.getByLabelText('Waist'), { target: { value: '76' } })
    expect(screen.getByText('76 cm / 30″')).toBeInTheDocument()
    await press(user, 'Done')

    await waitFor(() => expect(sent.never).toEqual({ text: 'áo hồng, cổ lọ' }))
    await waitFor(async () => expect((await store.get('kv', 'neverRead')).names).toEqual(['pink', 'turtlenecks']))
    await lookUp(user)
    await waitFor(() => expect(sent.suggest).toBeTruthy())
    const about = 'Work: Office.\nPeople at their work wear Suits.\nPersonality: private, would rather not be noticed.\n'
      + 'Likes to play down: Belly.\nWeather where they live: Hot all year.\n'
      + 'Age: 25–34.\nHeight: 165 cm.\nClothes size: M.\nWaist 76 cm.'
    const never = ['leather', 'big logos', 'pink', 'turtlenecks']
    expect(sent.outfits).toMatchObject({ about, never, wear: 'both' })
    expect(sent.suggest).toMatchObject({ about, never })
    expect(sent.brief).toEqual({ style: 'goth', wear: 'both' })
    await waitFor(() => expect(sent.render?.get('build')).toBe('25–34 years old, 165 cm tall, size M, waist 76 cm'))

    unmount()
    render(<App />)
    expect(await screen.findByLabelText('Style')).toBeInTheDocument()
    expect(screen.queryByText('What do you do?')).toBeNull()
  })

  it('can all be skipped with one press, which sends nothing', async () => {
    const user = userEvent.setup()
    render(<App />)
    await title('What do you do?')
    await press(user, 'Skip all')
    await lookUp(user)
    await waitFor(() => expect(sent.outfits).toMatchObject({ about: '', never: [] }))
    await waitFor(() => expect(sent.render).toBeTruthy())
    expect(sent.render.has('build')).toBe(false)
    expect(sent.never).toBeUndefined()
  })

  it('leave out what does not apply, and take an answer back when it is pressed again', async () => {
    const user = userEvent.setup()
    render(<App />)
    await title('What do you do?')
    await press(user, 'At home')
    await title('At a party, you’re…')
    await press(user, 'Back')
    await title('What do you do?')
    const home = screen.getByRole('button', { name: 'At home' })
    expect(home).toHaveAttribute('aria-pressed', 'true')
    await user.click(home)
    expect(home).toHaveAttribute('aria-pressed', 'false')
    await new Promise(r => setTimeout(r, 400))
    await title('What do you do?')
    await press(user, 'Skip')
    await title('At a party, you’re…')
    expect(told(await stored()).about).toBe('')
  })

  it('count what was typed, and ask again what people wear at a new job', async () => {
    const user = userEvent.setup()
    render(<App />)
    await title('What do you do?')
    await press(user, 'Skip')
    await press(user, 'Back')
    await user.type(await screen.findByLabelText('Something else'), 'Office nurse{Enter}')   // begins like a choice
    await title('What do people wear there?')
    await press(user, 'Uniform')
    await title('At a party, you’re…')
    expect(told(await stored()).about).toBe('Work: Office nurse.\nPeople at their work wear a uniform.')
    await press(user, 'Back')
    await press(user, 'Back')
    expect(await screen.findByLabelText('Something else')).toHaveValue('Office nurse')
    await press(user, 'Student')
    expect(screen.getByLabelText('Something else')).toHaveValue('')
    await title('What do people wear there?')
    expect(screen.getByRole('button', { name: 'Uniform' })).toHaveAttribute('aria-pressed', 'false')
    expect(told(await stored()).about).toBe('Work: Student.')
  })

  it('ignore the second half of a double click', async () => {
    render(<App />)
    await title('What do you do?')
    const office = screen.getByRole('button', { name: 'Office' })
    fireEvent.click(office, { detail: 1 })
    fireEvent.click(office, { detail: 2 })   // quick: still the same question
    await title('What do people wear there?')
    fireEvent.click(screen.getByRole('button', { name: 'Smart casual' }), { detail: 2 })   // slow: already the next one
    expect(await stored()).toMatchObject({ work: 'Office' })
    expect((await stored()).dress).toBeUndefined()
    fireEvent.click(screen.getByRole('button', { name: 'Suits' }), { detail: 1 })
    await title('At a party, you’re…')
  })

  it('go on where a reload cut them off', async () => {
    const user = userEvent.setup()
    const { unmount } = render(<App />)
    await title('What do you do?')
    await press(user, 'Skip')
    await title('At a party, you’re…')
    await press(user, 'Deep in a talk')
    await title('How should clothes fit?')
    unmount()
    render(<App />)
    await title('How should clothes fit?')
    await press(user, 'Back')
    await title('At a party, you’re…')
    expect(screen.getByRole('button', { name: 'Deep in a talk' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('start over, with the answers, when the one they were at is gone', async () => {
    await store.put('kv', { id: 'about', at: 'Comfort', work: 'Office' })
    const user = userEvent.setup()
    render(<App />)
    await title('What do you do?')
    expect(screen.getByRole('button', { name: 'Office' })).toHaveAttribute('aria-pressed', 'true')
    await press(user, 'Next')
    await title('What do people wear there?')
  })

  it('offer what suits the clothes they wear', async () => {
    await store.put('kv', { id: 'wear', value: 'men' })
    await store.put('kv', { id: 'about', at: 'Never' })
    render(<App />)
    await title('What will you never wear?')
    expect(screen.getByRole('button', { name: 'Ties' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Heels' })).toBeNull()
  })
})

describe('What they told, in the wardrobe', () => {
  const chips = () => screen.getByRole('group', { name: 'About you', hidden: true })
  const openWardrobe = async (user) => {
    render(<App />)
    await user.click(await screen.findByRole('button', { name: 'Wardrobe' }))
  }

  it('shows each answer, which opens its own question', async () => {
    await store.put('kv', { id: 'about', done: true, work: 'Office', fit: 'Loose', show: ['Legs'], hide: ['Belly'], at: undefined })
    const user = userEvent.setup()
    await openWardrobe(user)
    expect(within(chips()).getAllByRole('button').map(b => b.textContent)).toEqual(
      ['Work Office', 'Fit Loose', 'Body Show off: Legs · Play down: Belly', '6 more'])
    await user.click(within(chips()).getByRole('button', { name: 'Fit Loose' }))
    const sheet = await screen.findByRole('dialog', { name: 'About you' })
    expect(within(sheet).getByRole('button', { name: 'Loose' })).toHaveAttribute('aria-pressed', 'true')
    await user.click(within(sheet).getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('changes an answer in one press', async () => {
    await store.put('kv', { id: 'about', done: true, weather: 'Mostly cold' })
    const user = userEvent.setup()
    await openWardrobe(user)
    await user.click(within(chips()).getByRole('button', { name: 'Weather Mostly cold' }))
    await user.click(await screen.findByRole('button', { name: 'Four seasons' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(await within(chips()).findByRole('button', { name: 'Weather Four seasons' })).toBeInTheDocument()
    expect(await stored()).toMatchObject({ weather: 'Four seasons', done: true })
  })

  it('asks the ones left, one after another', async () => {
    await store.put('kv', { id: 'about', done: true, party: 'Already home', fit: 'Loose', show: ['Legs'], never: ['Wool'], weather: 'Mostly cold', age: '55+' })
    const user = userEvent.setup()
    await openWardrobe(user)
    await user.click(within(chips()).getByRole('button', { name: '2 more' }))
    await user.click(await screen.findByRole('button', { name: 'Outdoors' }))
    await title('What do people wear there?')   // asked now that there is work
    await user.click(screen.getByRole('button', { name: 'Anything' }))
    await title('What’s your size?')
    await user.click(screen.getByRole('button', { name: 'Done' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(within(chips()).getAllByRole('button').at(-1)).toHaveTextContent('1 more')
  })

  it('reads what was typed once, and uses the words themselves until it can', async () => {
    let busy = true, reads = 0
    routes.never = () => { reads++; return busy ? reply({ detail: 'The AI is busy.' }, 503) : reply({ names: ['pink'] }) }
    await store.put('kv', { id: 'about', done: true, never: ['Wool'], neverToo: 'áo hồng; Crop tops' })
    const user = userEvent.setup()
    const { unmount } = render(<App />)
    await waitFor(() => expect(reads).toBe(1))
    await lookUp(user)
    await waitFor(() => expect(sent.outfits?.never).toEqual(['wool', 'áo hồng', 'crop tops']))
    unmount()
    busy = false
    const again = render(<App />)
    await waitFor(async () => expect(await store.get('kv', 'neverRead')).toMatchObject({ text: 'áo hồng; Crop tops', names: ['pink'] }))
    again.unmount()
    render(<App />)
    await screen.findByLabelText('Style')
    expect(reads).toBe(2)
  })

  it('leaves height and weight out until they are touched, and can clear them', async () => {
    const user = userEvent.setup()
    await store.put('kv', { id: 'about', done: true, size: 'M' })
    await openWardrobe(user)
    await user.click(within(chips()).getByRole('button', { name: 'Size M' }))
    const height = await screen.findByLabelText('Height')
    expect(height).toHaveAttribute('aria-valuetext', 'Not set')
    fireEvent.click(height)   // where it stands
    expect(await stored()).toMatchObject({ height: 170, size: 'M' })
    await user.click(screen.getByRole('button', { name: 'Clear height' }))
    expect((await stored()).height).toBeUndefined()
    fireEvent.change(screen.getByLabelText('Weight'), { target: { value: '80' } })
    expect(screen.getByText('80 kg / 176 lb')).toBeInTheDocument()
  })

  it('goes with a week plan too, and a photo of them needs no build', async () => {
    await store.put('kv', { id: 'about', done: true, age: '35–44', never: ['Ties'] })
    await store.put('kv', { id: 'person', image })
    await store.put('kv', { id: 'plan', vibe: '', events: [{ id: 'e', day: 1, start: '09:00', end: '17:00', title: 'Work', note: '' }], looks: {} })
    routes.plan = (o) => { sent.plan = JSON.parse(o.body); return reply({ looks: [{ event_id: 'e', item_ids: ['t', 'b'], why: '', missing: '' }], simple: [], note: '', error: '' }) }
    const user = userEvent.setup()
    render(<App />)
    await user.click(await screen.findByRole('button', { name: 'Plan' }))
    await user.click(await screen.findByRole('button', { name: /^Dress/ }))
    await waitFor(() => expect(sent.plan).toMatchObject({ wear: 'both', about: 'Age: 35–44.', never: ['ties'], vibe: '' }))
    await user.click(screen.getByRole('button', { name: 'Style' }))
    await lookUp(user)
    await waitFor(() => expect(sent.render).toBeTruthy())
    expect(sent.render.has('person')).toBe(true)
    expect(sent.render.has('build')).toBe(false)
    expect(sent.render.has('body')).toBe(false)
  })

  it('draws them from their photo with what they measured', async () => {
    await store.put('kv', { id: 'about', done: true, height: 172, waist: 80, back: 46, weight: 65 })
    await store.put('kv', { id: 'person', image })
    const user = userEvent.setup()
    render(<App />)
    await lookUp(user)
    await waitFor(() => expect(sent.render).toBeTruthy())
    expect(JSON.parse(sent.render.get('body'))).toEqual({ height: 172, waist: 80, back: 46 })
    expect(sent.render.has('build')).toBe(false)
  })
})

describe('What the server gets', () => {
  const EVERYTHING = Object.fromEntries(QUESTIONS.flatMap(q => q.parts).map(p => [p.id,
    p.range ? p.range[1] : p.other && p.most ? 'x'.repeat(p.most) : p.many ? optionsOf(p, 'both', {}) : optionsOf(p, 'both', {}).toSorted((a, b) => b.length - a.length)[0]]))

  it('fits what it takes, whatever was answered', () => {
    const { about, never } = told({ ...EVERYTHING, party: 'Already home', fit: 'Regular' })
    expect(about.length).toBeLessThanOrEqual(600)
    expect(never.length).toBeLessThanOrEqual(80)
    expect(Math.max(...never.map(n => n.length))).toBeLessThanOrEqual(40)
    expect(build(EVERYTHING).length).toBeLessThanOrEqual(120)
    expect(JSON.stringify(measured(EVERYTHING)).length).toBeLessThanOrEqual(120)
    expect(told({ neverToo: 'a,'.repeat(100) }).never).toEqual(['a'])
    expect(told({ neverToo: Array.from({ length: 99 }, (_, i) => i).join() }).never.length).toBeLessThanOrEqual(80)
  })

  it('is nothing when nothing was answered, or every answer was taken back', () => {
    expect(told({})).toEqual({ about: '', never: [] })
    expect(told({ work: '', show: [], never: [], neverToo: '', read: { text: 'pink', names: ['pink'] } })).toEqual({ about: '', never: [] })
    expect(build({})).toBe('')
    expect(measured({ waist: 80 })).toBeNull()   // a photo has no scale without a height
    expect(measured({ height: 172 })).toBeNull()
    QUESTIONS.forEach(q => expect(said(q, { work: '', show: [] })).toBe(''))
  })

  it('takes a part they play down off what they show, and the other way round', async () => {
    await store.put('kv', { id: 'about', at: 'Body', show: ['Arms', 'Legs'] })
    const user = userEvent.setup()
    render(<App />)
    await title('Anything to show off or play down?')
    await user.click(within(screen.getByRole('group', { name: 'Play down' })).getByRole('button', { name: 'Arms' }))
    expect(await stored()).toMatchObject({ show: ['Legs'], hide: ['Arms'] })
    await user.click(within(screen.getByRole('group', { name: 'Show off' })).getByRole('button', { name: 'Arms' }))
    expect(await stored()).toMatchObject({ show: ['Legs', 'Arms'], hide: [] })
  })
})
