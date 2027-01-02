import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import * as store from '../app/store.js'
import App from '../app/App.jsx'
import { BRIEF, garment, image, lookUp, reply, routes, stream } from './helpers.js'

const LOOKS = [['One', ['t', 'b']], ['Two', ['t', 'c']], ['Three', ['u', 'b']]].map(([name, item_ids]) => ({ name, item_ids, why: '', missing: '' }))
const me = async () => (await store.get('kv', 'person'))
const best = async () => new TextDecoder().decode((await me())?.best?.buf)
let asked, drawn

beforeEach(async () => {
  asked = []; drawn = []
  for (const [id, kind] of [['t', 'top'], ['u', 'top'], ['b', 'bottom'], ['c', 'bottom']]) await store.put('garments', garment(id, kind, id))
  await store.put('kv', { id: 'person', image: { ...image, at: 1 } })
  routes.brief = () => stream({ type: 'brief', brief: BRIEF })
  routes.outfits = () => reply({ outfits: LOOKS, note: '', error: '' })
  routes.portrait = (o) => { asked.push(o.body.get('person').size); return reply({ image: btoa('better me'), mime: 'image/jpeg' }) }
  routes.render = (o) => { drawn.push(o.body.get('person').size); return reply({ image: 'aW1n', mime: 'image/png' }) }
})

describe('Their photo at its best', () => {
  it('is made once, kept beside the photo, and every outfit is drawn from it', async () => {
    const user = userEvent.setup()
    const { unmount } = render(<App />)
    await lookUp(user)
    await waitFor(() => expect(drawn).toEqual([9, 9, 9]))
    expect(asked).toEqual([3])
    await user.click((await screen.findAllByRole('button', { name: /^New picture/ }))[0])
    await waitFor(() => expect(drawn).toHaveLength(4))
    expect(await best()).toBe('better me')
    expect((await me()).image.buf.byteLength).toBe(3)   // theirs is left as it is
    unmount()
    render(<App />)
    await user.click((await screen.findAllByRole('button', { name: /^New picture/ }))[0])
    await waitFor(() => expect(drawn).toEqual([9, 9, 9, 9, 9]))
    expect(asked).toEqual([3])
  })

  it('is made again when the one they have is from before photos were touched up as they are now', async () => {
    await store.put('kv', { id: 'person', image: { ...image, at: 1 }, best: image })
    const user = userEvent.setup()
    render(<App />)
    await lookUp(user)
    await waitFor(() => expect(drawn).toEqual([9, 9, 9]))
    expect(asked).toEqual([3])
    expect(await best()).toBe('better me')
  })

  it('gives way to the photo itself when it can’t be made, and is tried again', async () => {
    const works = routes.portrait
    routes.portrait = (o) => { works(o); return reply({ detail: 'Busy.' }, 503) }
    const user = userEvent.setup()
    render(<App />)
    await lookUp(user)
    await waitFor(() => expect(drawn).toEqual([3, 3, 3]))
    expect(asked).toEqual([3])
    expect(screen.queryByText('Busy.')).toBeNull()
    routes.portrait = works
    await user.click((await screen.findAllByRole('button', { name: /^New picture/ }))[0])
    await waitFor(() => expect(drawn).toEqual([3, 3, 3, 9]))
  })

  it('never lands beside a photo that replaced the one it is of, or comes back after it is gone', async () => {
    for (const next of [{ id: 'person', image: { ...image, at: 2 } }, null]) {
      await store.put('kv', { id: 'person', image: { ...image, at: 1 } })
      asked = []; drawn = []
      let finish
      const works = routes.portrait
      routes.portrait = (o) => { works(o); return new Promise(r => { finish = () => r(reply({ image: btoa('better me'), mime: 'image/jpeg' })) }) }
      const user = userEvent.setup()
      const { unmount } = render(<App />)
      await lookUp(user)
      await waitFor(() => expect(asked).toEqual([3]))
      await (next ? store.put('kv', next) : store.remove('kv', 'person'))
      finish()
      await waitFor(() => expect(drawn).toHaveLength(3))
      expect((await me())?.best).toBeUndefined()
      expect(!!await me()).toBe(!!next)
      unmount()
      routes.portrait = works
      for (const run of await store.runs()) await store.remove('kv', run.id)
      history.replaceState(null, '', '#')
    }
  })
})
