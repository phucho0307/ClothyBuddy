import { useCallback, useEffect, useState } from 'react'
import * as store from './store.js'
import { WEARS } from './store.js'
import Banner from './Banner.jsx'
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
const newestFirst = (a, b) => b.added - a.added

export default function App() {
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  const [tab, setTab] = useState('style')

  const reload = useCallback(async () => {
    try {
      const [garments, looks, person, agreed, plan, wear] = await Promise.all([
        store.all('garments'), store.all('looks'), store.get('kv', 'person'), store.get('kv', 'agreed'),
        store.get('kv', 'plan'), store.get('kv', 'wear'),
      ])
      setData({
        garments: garments.sort(newestFirst), looks: looks.sort(newestFirst), person, agreed: !!agreed, plan,
        wear: wear?.value,
      })
    } catch {
      setError('Can’t save here. Turn off private browsing and reload.')
    }
  }, [])

  useEffect(() => { reload() }, [reload])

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

  // Every view stays mounted so research and labelling survive a tab switch.
  return (
    <>
      <header className="bar">
        <button className="mark" onClick={() => { setTab('style'); window.scrollTo(0, 0) }}>
          <i aria-hidden="true" />Clothy Buddy
        </button>
        <nav aria-label="Main">
          {TABS.map(([id, label]) => (
            <button key={id} aria-current={tab === id ? 'page' : undefined}
                    onClick={() => { setTab(id); window.scrollTo(0, 0) }}>
              <svg viewBox="0 0 24 24" aria-hidden="true">{ICONS[id]}</svg>
              {label}
            </button>
          ))}
        </nav>
      </header>
      <main hidden={tab !== 'style'}>
        <StyleView {...data} reload={reload} goToWardrobe={() => { setTab('wardrobe'); window.scrollTo(0, 0) }} />
      </main>
      <main hidden={tab !== 'wardrobe'}><WardrobeView {...data} reload={reload} goToStyle={() => { setTab('style'); window.scrollTo(0, 0) }} /></main>
      <main hidden={tab !== 'plan'}>
        <PlanView {...data} reload={reload} goToWardrobe={() => { setTab('wardrobe'); window.scrollTo(0, 0) }} />
      </main>
      <main hidden={tab !== 'looks'}><LooksView {...data} reload={reload} /></main>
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
