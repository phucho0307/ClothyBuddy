import { beforeEach, vi } from 'vitest'
import { screen } from '@testing-library/react'
import * as store from '../app/store.js'

export const image = { buf: new Uint8Array([1, 2, 3]).buffer, mime: 'image/jpeg' }
export const garment = (id, category, type) =>
  ({ id, category, type, colour: 'black', fabric: 'wool', detail: '', fit: 'regular', warmth: 'warm', added: 1, image })

export const BRIEF = {
  style: 'goth', month: 'December 2026', summary: 'Dark and long.', palette: [{ name: 'black', hex: '#000000' }],
  rules: [{ kind: 'garment', text: 'Long velvet coat', sources: [0, 1] }, { kind: 'avoid', text: 'neon', sources: [0] }],
  sources: [{ title: 'A', url: 'https://a.com', domain: 'a.com' }, { title: 'B', url: 'https://b.com', domain: 'b.com' }],
  verified: true,
}

export const stream = (...events) => {
  // Split mid-line to prove the reader buffers partial lines.
  const text = events.map(e => JSON.stringify(e) + '\n').join('')
  const bytes = new TextEncoder().encode(text)
  const chunks = [bytes.slice(0, 7), bytes.slice(7)]
  return { ok: true, body: { getReader: () => ({
    read: async () => chunks.length ? { value: chunks.shift(), done: false } : { done: true },
  }) } }
}
export const reply = (body, status = 200) => ({ ok: status < 400, status, json: async () => body })

// What the fake server answers, by the last part of the path. Tests add to it.
export const routes = {}

beforeEach(async () => {
  await store.eraseAll()
  await store.put('kv', { id: 'agreed' })
  await store.put('kv', { id: 'wear', value: 'both' })
  await store.put('kv', { id: 'about', done: true })
  history.replaceState(null, '', '#')   // the address holds the tab
  // jsdom has no modal dialogs.
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () {
    if (!this.open) return
    this.open = false
    this.dispatchEvent(new Event('close'))
  }
  URL.createObjectURL = vi.fn(() => 'blob:x')
  URL.revokeObjectURL = vi.fn()
  window.scrollTo = vi.fn()
  Object.keys(routes).forEach(k => delete routes[k])
  routes.render = () => reply({ image: 'aW1n', mime: 'image/png' })
  routes.portrait = () => reply(null, 204)
  routes.feedback = () => reply({}, 204)
  routes.suggest = () => stream({ type: 'pieces', pieces: [] })
  global.fetch = vi.fn(async (url, options) => routes[url.split('/').pop()](options))
})

export const lookUp = async (user) => {
  await user.type(await screen.findByLabelText('Style'), 'goth')
  await user.click(screen.getByRole('button', { name: 'Go' }))
}
