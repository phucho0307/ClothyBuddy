import { useEffect, useRef, useState } from 'react'
import * as store from './store.js'
import { told } from './about.js'
import { answerQuestion, composeOutfits, researchStyle, sendFeedback, suggestPieces } from './client.js'
import { shrink, toStored } from './images.js'
import { pictureOf, piecesOf, together, useDrawing } from './looks.js'
import Banner from './Banner.jsx'
import MustWear from './MustWear.jsx'
import Outfit, { Frame } from './Outfit.jsx'
import ToBuy from './ToBuy.jsx'
import { FileButton, Grow, Lines, MATCHING, Working } from './Controls.jsx'

const EXAMPLES = ['Goth', 'Y2K', 'Old money', 'Surprise me']

export default function StyleView({ garments, looks, person, wear, about, opened, onOpen, reload, tell, goToWardrobe }) {
  const [typed, setTyped] = useState('')
  // The result on screen: { id, typed, said, context, must, brief, skipped, outfits, note, simple, buy }. The last three:
  // why the outfits are not quite what was asked, whether code picked them because no AI could, and what to buy.
  const [run, setRun] = useState(null)
  const [recent, setRecent] = useState([])
  const [question, setQuestion] = useState(null)   // { question, options, thread, typed }
  const [reply, setReply] = useState('')
  const [context, setContext] = useState('')
  const [must, setMust] = useState([])   // ids of the clothes every outfit has to include
  const [busy, setBusy] = useState('')   // '', 'research' or the id of the result being dressed
  const [step, setStep] = useState('')
  const [error, setError] = useState('')
  const [nudged, setNudged] = useState(0)   // bumps to replay the glow
  const [advising, setAdvising] = useState([])   // the results whose pieces to buy are being named or drawn
  const stop = useRef(null)
  const [work, draw] = useDrawing(person, garments, about)

  const available = garments.filter(g => !g.away)   // set-aside clothes count as not there
  const ready = available.filter(g => g.category)
  const now = useRef()
  now.current = ready   // a search can end long after it began, with clothes added since
  const musts = piecesOf({ item_ids: together(must, ready) }, ready)
  const mustIds = musts.map(g => g.id)
  const shown = busy === 'research' || question ? null : run
  const home = !run && !question && busy !== 'research'

  const show = (row) => {
    setRun(row)
    setQuestion(null)
    setError('')
    if (busy !== 'research') setTyped(row?.typed || '')
    setContext(row?.context || '')
    setMust(row?.must || [])
  }

  useEffect(() => () => stop.current?.abort(), [])   // after Erase all, nothing more is stored

  // The address says which result is open: after a reload, Back, or a press on a recent one.
  useEffect(() => {
    if (opened.home) {
      if (busy !== 'research') show(null)
    } else if (!opened.id) {
      if (run) show(null)
    } else if (opened.id !== run?.id) {
      store.get('kv', opened.id).then(row => row ? show(row) : onOpen('', true), () => {})
    }
  }, [opened])

  useEffect(() => {
    if (home) store.runs().then(rows => setRecent(rows.filter(r => r.outfits.length)), () => {})
  }, [home, busy, garments])

  const attempt = async (what, work) => {
    document.activeElement?.blur()   // puts a phone's keyboard away
    stop.current = new AbortController()
    setBusy(what)
    setError('')
    try {
      await work(stop.current.signal)
    } catch (e) {
      if (e.name !== 'AbortError') setError(e.message)
    } finally {
      setBusy('')
    }
  }
  const guard = async (work) => {
    setError('')
    try { await work() } catch (e) { setError(e.message) }
  }

  // With nothing in the wardrobe there is nothing to dress, so point there instead.
  const research = (text) => available.length === 0 ? setNudged(n => n + 1) : attempt('research', async (signal) => {
    setTyped(text)
    setStep('Getting your vibe')
    setQuestion(null)
    await handle(await researchStyle(text.trim(), wear, setStep, signal), text.trim(), text.trim(), signal)
  })

  const answer = (text) => attempt('research', async (signal) => {
    setStep('Getting your vibe')
    const result = await answerQuestion(question.thread, question.typed, text.trim(), wear, setStep, signal)
    await handle(result, question.typed, `${question.typed}. ${text.trim()}`, signal)
  })

  // The agent either asks one question or returns a brief to dress from. Until then, what was on
  // screen stays: if this fails, it is still there.
  const handle = async ({ question: asked, brief }, typed, said, signal) => {
    if (brief?.error && !now.current.length) throw new Error(brief.error)   // nobody read it, and no clothes to show for it
    setReply('')
    setQuestion(asked ? { ...asked, typed } : null)
    if (asked) return
    // Personal details the agent split off (fit, body, plans) fill "Where to?" for the outfits.
    // Whatever it held was about the last search.
    const next = { id: `run:${Date.now()}`, typed, said, context: brief.needs || '', must: mustIds, brief, skipped: [], outfits: [] }
    setContext(next.context)
    setRun(next)
    store.addRun(next).catch(() => {})   // a convenience: never in the way of the outfits
    onOpen(next.id)
    if (now.current.length) await dress(next, signal)
  }

  // Changes a result on screen and in the store. It may no longer be the one on screen.
  const change = (id, fn) => {
    setRun(r => r?.id === id ? fn(r) : r)
    return store.change('kv', id, fn).catch(() => {})
  }

  // It may be saved too, even since a drawing began. Then both copies become what the saved one is.
  const changeLook = async (runId, lookId, patch) => {
    let now = patch
    await store.change('looks', lookId, l => (now = { ...l, ...patch }))
    await change(runId, r => ({ ...r, outfits: r.outfits.map(o => o.id === lookId ? { ...o, ...now } : o) }))
    reload('looks')
  }

  const drawFor = (runId, look) => draw(look, look.style, patch => changeLook(runId, look.id, patch))

  // Picks the outfits, then draws them all at once. Pictures arrive one by one. Returns what these replace.
  const dress = async (from, signal) => {
    setBusy(from.id)
    const { brief, skipped, said, context, must } = from
    const rules = brief.rules.filter((_, i) => !skipped.includes(i))
    const asked = { brief: { ...brief, rules }, garments: now.current, context, wear, said, ...told(about) }
    const { outfits: made, note, error } = await composeOutfits({ ...asked, must }, signal)
    const simple = !!error
    if (simple && from.outfits.length && !from.simple) throw new Error(error)   // they never replace what an AI chose
    const outfits = made.map(o => ({ ...o, id: store.newId(), style: brief.style }))
    let before = { outfits: [] }
    await change(from.id, r => {
      before = { outfits: r.outfits, note: r.note, simple: r.simple, buy: r.buy }
      return { ...r, context, must, outfits, note, simple, buy: [] }
    })
    if (!simple) {   // the day's few pictures are for what an AI chose
      outfits.forEach(o => drawFor(from.id, o))
      if (outfits.length) advise(from.id, { ...asked, outfits, note }, signal)
    }
    return before
  }

  // An extra, so nobody waits for it, and when it fails nothing is said. It is about these outfits: once others
  // have taken their place, what still comes in is dropped.
  const advise = async (id, asked, signal) => {
    const set = (fn) => change(id, r => r.outfits[0]?.id === asked.outfits[0].id ? { ...r, buy: fn(r.buy || []) } : r)
    setAdvising(ids => [...ids, id])
    await suggestPieces(asked, pieces => set(() => pieces), async (n, blob) => {
      const image = await toStored(blob)
      set(buy => buy.map((p, i) => i === n ? { ...p, image } : p))
    }, signal).catch(() => {})
    setAdvising(ids => ids.filter((_, i) => i !== ids.indexOf(id)))   // New outfits may have added it again
  }

  const ruleTexts = (skipped) => run.brief.rules.filter((_, i) => run.skipped.includes(i) === skipped).map(r => r.text)

  const redo = () => attempt(run.id, async (signal) => {
    if (run.skipped.length) sendFeedback(run.brief.style, ruleTexts(false), ruleTexts(true))
    const before = await dress({ ...run, context: context.trim(), must: mustIds }, signal)
    if (before.outfits.length) tell('Outfits redone', () => change(run.id, r => ({ ...r, ...before })))
  })
  // A request that nobody could read is not in the brief, so it starts over, with what was added since.
  const readAgain = () => research([run.said, context.trim()].filter(Boolean).join('. ').slice(0, 300))

  // From a piece of an outfit. The row it goes to may be out of sight, so say what comes of it.
  const toggleMust = ({ id }) => {
    const on = !mustIds.includes(id)
    setMust(on ? together([...mustIds, id], ready) : mustIds.filter(x => x !== id))
    tell(on ? 'New outfits will all have it' : 'No longer a must')
  }

  const save = (look) => guard(async () => {
    sendFeedback(run.brief.style, ruleTexts(false), [])
    await store.put('looks', { ...look, added: Date.now() })
    reload('looks')
  })

  const toggle = (i) => change(run.id, r => ({
    ...r, skipped: r.skipped.includes(i) ? r.skipped.filter(x => x !== i) : [...r.skipped, i],
  }))

  const usePhoto = ([file]) => guard(async () => {
    await store.put('kv', { id: 'person', image: await toStored(await shrink(file, 1024)) })
    await reload('person')
    tell('Photo added. Tap New picture to wear these.')
  })

  const ask = (e) => { e.preventDefault(); if (!busy && typed.trim().length > 1) research(typed) }

  return (
    <>
      {home && <Banner />}
      <div className={home ? 'start' : 'column'}>
        {available.length === 0 && (
          <button key={nudged} className={nudged ? 'nudge glow' : 'nudge'} onClick={goToWardrobe}>
            Put clothes in your wardrobe first <span aria-hidden="true">→</span>
          </button>
        )}
        <form className="ask" onSubmit={ask}>
          <Grow aria-label="Style" placeholder="Type whatever you want about style" value={typed} maxLength={300}
                onChange={setTyped} autoComplete="off" enterKeyHint="go" />
          {!home && !busy && (
            <button type="button" className="clear" aria-label="Start over" onClick={() => { show(null); onOpen('') }}>
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 7l10 10M17 7L7 17" /></svg>
            </button>
          )}
          <button className="primary" disabled={!!busy || typed.trim().length < 2}>Go</button>
        </form>

        {home && (
          <div className="tags">
            {EXAMPLES.map(x => <button key={x} disabled={!!busy} onClick={() => research(x)}>{x}</button>)}
          </div>
        )}

        <div role="status">
          {busy === 'research' && <Working onStop={() => stop.current.abort()}>{step}</Working>}
        </div>

        {question && !busy && (
          <section className="question">
            <h2>{question.question}</h2>
            <div className="tags">
              {[...new Set([...question.options, 'Surprise me'])].map(o => <button key={o} onClick={() => answer(o)}>{o}</button>)}
            </div>
            <form className="ask" onSubmit={e => { e.preventDefault(); if (reply.trim()) answer(reply) }}>
              <Grow aria-label="Your answer" placeholder="Or type your own" value={reply} maxLength={80}
                    onChange={setReply} autoComplete="off" enterKeyHint="go" />
              <button className="primary" disabled={!reply.trim()}>OK</button>
            </form>
          </section>
        )}

        {shown && (
          <section>
            <div className="brief-head">
              <h2>{shown.brief.style}</h2>
              <div className="palette" aria-hidden="true">
                {shown.brief.palette.map(c => <i key={c.name} title={c.name} style={{ background: c.hex }} />)}
              </div>
            </div>
            {shown.brief.note && <p className="brief-note">{shown.brief.note}</p>}
            {shown.brief.rules.length > 0 && (
              <div className="rules" role="group" aria-label="Style rules, tap to remove">
                {shown.brief.rules.map((r, i) => {
                  const off = shown.skipped.includes(i)
                  return (
                    <button key={i} aria-pressed={!off} className={r.kind === 'avoid' ? 'avoid' : undefined}
                            onClick={() => toggle(i)}>
                      {r.kind === 'avoid' ? `No ${r.text}` : r.text}
                      <svg viewBox="0 0 24 24" aria-hidden="true">
                        {off ? <path d="M12 6v12M6 12h12" /> : <path d="M7 7l10 10M17 7L7 17" />}
                      </svg>
                    </button>
                  )
                })}
              </div>
            )}

            {ready.length === 0 ? (
              <button className="primary wide" onClick={goToWardrobe}>Add clothes</button>
            ) : (
              <form className="ask" onSubmit={e => { e.preventDefault(); if (!busy) shown.brief.error ? readAgain() : redo() }}>
                <Grow aria-label="Where to (optional)" placeholder="Where to? Optional" value={context}
                      onChange={setContext} maxLength={240} enterKeyHint="go" />
                <button className="primary" disabled={!!busy}>New outfits</button>
              </form>
            )}
          </section>
        )}
        {(home || shown) && ready.length > 0 && <MustWear pieces={musts} garments={ready} onChange={setMust} />}

        <div role="status">
          {busy && busy !== 'research' && <Working onStop={() => stop.current.abort()}><Lines of={MATCHING} /></Working>}
        </div>
        {error && <p role="alert" className="error">{error}</p>}
        {shown?.note && <p className="because">{shown.note}</p>}

        {home && recent.length > 0 && (
          <section className="recent" aria-label="Recent">
            {recent.map(r => (
              <button key={r.id} onClick={() => onOpen(r.id)}>
                <Frame look={{ ...r.outfits.find(pictureOf) || r.outfits[0], name: '' }} garments={garments} />
                <span>{r.brief.style}</span>
              </button>
            ))}
          </section>
        )}
      </div>

      {shown?.outfits.length > 0 && (
        <>
          {!person && (
            <FileButton className="nudge" accept="image/*" onFiles={usePhoto}>
              Use my photo <span aria-hidden="true">→</span>
            </FileButton>
          )}
          <div className={busy === shown.id ? 'looks waiting' : 'looks'}>
            {shown.outfits.map(outfit => {
              const saved = looks.find(l => l.id === outfit.id)
              const look = saved || outfit   // it may have been changed in Looks
              const tip = shown.buy?.length > 0 && { missing: '' }   // said below, with a picture
              return (
                <Outfit key={look.id} look={{ ...look, ...tip, ...work[look.id] }} garments={garments} must={mustIds} onMust={toggleMust}
                        onChange={patch => changeLook(shown.id, look.id, patch)}>
                  <button onClick={() => save(look)} disabled={!!busy || !!saved}>{saved ? 'Saved' : 'Save'}</button>
                  <button onClick={() => drawFor(shown.id, look)} disabled={work[look.id]?.drawing}>
                    {pictureOf(look) ? 'New picture' : 'Draw'}
                  </button>
                </Outfit>
              )
            })}
          </div>
          {shown.buy?.length > 0 && <ToBuy pieces={shown.buy} garments={garments} drawing={advising.includes(shown.id)} />}
        </>
      )}
    </>
  )
}
