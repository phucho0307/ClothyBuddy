import { useCallback, useEffect, useRef, useState } from 'react'
import * as store from './store.js'
import { WEARS } from './store.js'
import { QUESTIONS } from './about.js'
import { readNever } from './client.js'
import Banner from './Banner.jsx'
import Questions from './Questions.jsx'
import StyleView from './StyleView.jsx'
import WardrobeView from './WardrobeView.jsx'
import LooksView from './LooksView.jsx'
import PlanView from './PlanView.jsx'
import './app.css'

const TABS = [['style', 'Style'], ['wardrobe', 'Wardrobe'], ['plan', 'Plan'], ['looks', 'Looks']]
const ICONS = {
  style: <path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z" />,
  wardrobe: <path d="M12 7a2 2 0 1 1 2-2M12 7v2L3 16h18l-9-7" />,
  plan: <path d="M4 6h16v14H4zM4 10h16M8 3v5M16 3v5" />,
  looks: <path d="M7 3h10v18l-5-4-5 4z" />,
}
const NOTICE_MS = 7000

const newestFirst = async (name) => (await store.all(name)).sort((a, b) => b.added - a.added)
const READ = {
  garments: () => newestFirst('garments'), looks: () => newestFirst('looks'),
  person: () => store.get('kv', 'person'), plan: () => store.get('kv', 'plan'),
  agreed: async () => !!await store.get('kv', 'agreed'), wear: async () => (await store.get('kv', 'wear'))?.value,
  about: async () => ({ ...await store.get('kv', 'about'), read: await store.get('kv', 'neverRead') }),
}

// What was read again is new to React even when nothing changed. Keeping the old picture objects
// stops one small save from loading every photo on screen again.
const samePicture = (a, b) => a && b && a.at === b.at && a.buf.byteLength === b.buf.byteLength
const settle = (old, now) => !Array.isArray(now) ? now : now.map(row => {
  const was = old?.find(o => o.id === row.id)
  const kept = samePicture(was?.image, row.image) ? { ...row, image: was.image } : row
  return row.more ? { ...kept, more: settle(was?.more, row.more) } : kept
})

// The address holds the tab and the open result, so Back, reload and links work as on any site.
const address = () => {
  const [tab, id = ''] = location.hash.slice(1).split('/')
  return TABS.some(([t]) => t === tab) ? { tab, opened: { id } } : { tab: 'style', opened: { id: '' } }
}

export default function App() {
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  const [{ tab, opened }, setPlace] = useState(address)
  const [notice, setNotice] = useState(null)   // { text, undo }
  const here = useRef(tab)
  here.current = tab

  // Reads everything, or only the parts that changed.
  const reload = useCallback(async (...parts) => {
    const names = parts.length ? parts : Object.keys(READ)
    try {
      const values = await Promise.all(names.map(n => READ[n]()))
      setData(old => ({ ...old, ...Object.fromEntries(names.map((n, i) => [n, settle(old?.[n], values[i])])) }))
    } catch {
      setError('Can’t save here. Turn off private browsing and reload.')
    }
  }, [])

  useEffect(() => { reload() }, [reload])

  useEffect(() => {
    const follow = () => {
      // An open window would come along and block the page it no longer belongs to.
      document.querySelectorAll('dialog[open]').forEach(d => d.close())
      setPlace(was => {
        const now = address()
        return now.tab === 'style' ? now : { ...now, opened: was.opened }
      })
    }
    addEventListener('popstate', follow)
    return () => removeEventListener('popstate', follow)
  }, [])

  const visit = (tab, opened, replace) => {
    const hash = `#${tab}${tab === 'style' && opened.id ? `/${opened.id}` : ''}`
    if (hash !== location.hash) history[replace ? 'replaceState' : 'pushState'](null, '', hash)
    setPlace({ tab, opened })
  }
  // Pressing Style while on it, or the name of the app, goes back to its first screen.
  const go = (next) => {
    visit(next, next === 'style' && tab === 'style' ? { id: '', home: true } : opened)
    window.scrollTo(0, 0)
  }
  // A search that ends while another tab is open waits there.
  const open = (id, replace) =>
    here.current === 'style' ? visit('style', { id }, replace) : setPlace(p => ({ ...p, opened: { id } }))

  const tell = useCallback((text, undo) => setNotice(text ? { text, undo } : null), [])
  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => setNotice(null), NOTICE_MS)
    return () => clearTimeout(timer)
  }, [notice])

  // What they typed that they never wear can be in any language, so a model reads it, once. Until it has, the words
  // are used as they are.
  const typed = data?.about.done ? data.about.neverToo : '', known = data?.about.read?.text
  useEffect(() => {
    if (!typed || typed === known) return
    readNever(typed).then(names => store.put('kv', { id: 'neverRead', text: typed, names })).then(() => reload('about')).catch(() => {})
  }, [typed, known, reload])

  const finish = async (answers) => {
    await store.saveAbout({ ...answers, done: true, at: undefined })
    window.scrollTo(0, 0)
    reload('about')
  }
  const agree = async (wear) => {
    await store.put('kv', { id: 'wear', value: wear })
    await store.put('kv', { id: 'agreed', at: Date.now() })
    store.keepData()
    reload()
  }

  if (error) return <main className="welcome"><p role="alert">{error}</p></main>
  if (!data) return null

  // First launch, or an older install that never said what it wears.
  if (!data.agreed || !data.wear) return <Welcome agreed={data.agreed} onDone={agree} />

  // Then once about them, for older installs too.
  if (!data.about.done) return (
    <main className="welcome">
      <Questions first of={QUESTIONS} about={data.about} wear={data.wear} onChange={store.saveAbout} onEnd={finish} />
      <p className="promise">Saved on this device, sent only to make your outfits</p>
    </main>
  )

  const shared = { ...data, reload, tell, goToWardrobe: () => go('wardrobe') }
  // Every view stays mounted so research and labelling survive a tab switch.
  return (
    <>
      <header className="bar">
        <button className="mark" onClick={() => go('style')}>
          <i aria-hidden="true" />Clothy Buddy
        </button>
        <nav aria-label="Main">
          {TABS.map(([id, label]) => (
            <button key={id} aria-current={tab === id ? 'page' : undefined} onClick={() => go(id)}>
              <svg viewBox="0 0 24 24" aria-hidden="true">{ICONS[id]}</svg>
              {label}
            </button>
          ))}
        </nav>
      </header>
      <main hidden={tab !== 'style'}><StyleView {...shared} opened={opened} onOpen={open} /></main>
      <main hidden={tab !== 'wardrobe'}><WardrobeView {...shared} goToStyle={() => go('style')} /></main>
      <main hidden={tab !== 'plan'}><PlanView {...shared} /></main>
      <main hidden={tab !== 'looks'}><LooksView {...shared} /></main>
      <div role="status">
        {notice && (
          <div className="notice">
            {notice.text}
            {notice.undo && <button onClick={() => { setNotice(null); notice.undo() }}>Undo</button>}
          </div>
        )}
      </div>
    </>
  )
}

function Welcome({ agreed, onDone }) {
  const [wear, setWear] = useState('')
  return (
    <main>
      <Banner />
      <div className="start">
        <h2 className="wear-label">I wear</h2>
        <div className="filters wear" role="group" aria-label="I wear">
          {WEARS.map(([id, label]) => (
            <button key={id} aria-pressed={wear === id} onClick={() => setWear(id)}>{label}</button>
          ))}
        </div>
        <button className="primary wide" disabled={!wear} onClick={() => onDone(wear)}>
          {agreed ? 'Continue' : 'Start'}
        </button>
        <p className="promise">Your wardrobe is private and safe</p>
      </div>
    </main>
  )
}
