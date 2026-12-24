import { useState } from 'react'
import * as store from './store.js'
import { answerQuestion, composeOutfits, drawLook, researchStyle, sendFeedback } from './client.js'
import { toStored } from './images.js'
import Banner from './Banner.jsx'
import Outfit from './Outfit.jsx'

const EXAMPLES = ['Goth', 'Y2K', 'Old money']

export default function StyleView({ garments, person, wear, reload, goToWardrobe }) {
  const [style, setStyle] = useState('')
  const [step, setStep] = useState('')
  const [brief, setBrief] = useState(null)
  const [question, setQuestion] = useState(null)   // { question, options, thread, typed }
  const [reply, setReply] = useState('')
  const [said, setSaid] = useState('')   // the request in the user's own words, answer included
  const [skipped, setSkipped] = useState(new Set())
  const [context, setContext] = useState('')
  const [filled, setFilled] = useState('')   // what the agent put in "Where to?", as opposed to the user
  const [outfits, setOutfits] = useState([])
  const [busy, setBusy] = useState('')   // '', 'research' or 'compose'
  const [error, setError] = useState('')
  const [nudged, setNudged] = useState(0)   // bumps to replay the glow

  const available = garments.filter(g => !g.away)   // set-aside clothes count as not there
  const ready = available.filter(g => g.category)

  const attempt = async (what, work) => {
    setBusy(what)
    setError('')
    try { await work() } catch (e) { setError(e.message) } finally { setBusy('') }
  }

  // With nothing in the wardrobe there is nothing to dress, so point there instead.
  const research = (text) => available.length === 0 ? setNudged(n => n + 1) : attempt('research', async () => {
    setStyle(text)
    setStep('Checking')
    setBrief(null)
    setQuestion(null)
    setOutfits([])
    setSkipped(new Set())
    await handle(await researchStyle(text.trim(), wear, setStep), text.trim())
  })

  const answer = (text) => attempt('research', async () => {
    const asked = question
    setStep('Checking')
    setQuestion(null)
    setReply('')
    await handle(await answerQuestion(asked.thread, asked.typed, text.trim(), wear, setStep), asked.typed, `${asked.typed}. ${text.trim()}`)
  })

  // The agent either asks one question or returns a brief to dress from.
  const handle = async (result, typed, words = typed) => {
    if (result.question) return setQuestion({ ...result.question, typed })
    // Personal details the agent split off (fit, body, plans) fill "Where to?" for the outfits.
    // What it filled in for the last search doesn't carry over to this one; the user's own words do.
    const where = result.brief.needs || (context === filled ? '' : context.trim())
    setContext(where)
    setFilled(where)
    setSaid(words)
    setBrief(result.brief)
    if (ready.length) await dress(result.brief, where, words)
  }

  // Picks the outfits, then draws them all at once. Pictures arrive one by one.
  const dress = async (wanted, where = context.trim(), words = said) => {
    setBusy('compose')
    setOutfits([])
    const made = await composeOutfits(wanted, ready, where, wear, words)
    const looks = made.map(o => ({ ...o, id: store.newId(), style: wanted.style }))
    setOutfits(looks)
    looks.forEach(draw)
  }

  const redo = () => attempt('compose', () => {
    const kept = brief.rules.filter((_, i) => !skipped.has(i))
    if (skipped.size) sendFeedback(brief.style, kept.map(r => r.text), brief.rules.filter((_, i) => skipped.has(i)).map(r => r.text))
    return dress({ ...brief, rules: kept })
  })

  const update = (id, change) => setOutfits(list => list.map(o => o.id === id ? { ...o, ...change } : o))

  const draw = async (look) => {
    update(look.id, { drawing: true, failed: '' })
    try {
      const image = await toStored(await drawLook(person, garments, look.item_ids, look.style))
      update(look.id, { image, drawing: false })
      const saved = await store.get('looks', look.id)   // it may have been saved while drawing
      if (saved) {
        await store.put('looks', { ...saved, image })
        reload()
      }
    } catch (e) {
      update(look.id, { drawing: false, failed: e.message })
    }
  }

  const save = ({ drawing, failed, ...look }) => attempt('', async () => {
    if (brief) sendFeedback(brief.style, brief.rules.filter((_, i) => !skipped.has(i)).map(r => r.text), [])
    await store.put('looks', { ...look, added: Date.now() })
    update(look.id, { saved: true })
    reload()
  })

  const toggle = (i) => setSkipped(s => {
    const next = new Set(s)
    if (!next.delete(i)) next.add(i)
    return next
  })

  const home = !brief && !question && busy !== 'research'

  return (
    <>
      {home && <Banner />}
      <div className={home ? 'start' : 'column'}>
        {available.length === 0 && (
          <button key={nudged} className={nudged ? 'nudge glow' : 'nudge'} onClick={goToWardrobe}>
            Put clothes in your wardrobe first <span aria-hidden="true">→</span>
          </button>
        )}
        <form className="ask" onSubmit={e => { e.preventDefault(); if (style.trim().length > 1) research(style) }}>
          <input spellCheck aria-label="Style" placeholder="Type whatever you want about style" value={style} maxLength={300}
                 onChange={e => setStyle(e.target.value)} autoComplete="off" enterKeyHint="go" />
          <button className="primary" disabled={!!busy || style.trim().length < 2}>Go</button>
        </form>

        {home && (
          <div className="tags">
            {EXAMPLES.map(x => <button key={x} onClick={() => research(x)}>{x}</button>)}
          </div>
        )}

        <div role="status">
          {busy === 'research' && <p className="working">{step}</p>}
          {busy === 'compose' && <p className="working">Picking your clothes</p>}
        </div>

        {question && !busy && (
          <section className="question">
            <h2>{question.question}</h2>
            <div className="tags">
              {question.options.map(o => <button key={o} onClick={() => answer(o)}>{o}</button>)}
            </div>
            <form className="ask" onSubmit={e => { e.preventDefault(); if (reply.trim()) answer(reply) }}>
              <input spellCheck aria-label="Your answer" placeholder="Or type your own" value={reply} maxLength={80}
                     onChange={e => setReply(e.target.value)} autoComplete="off" />
              <button className="primary" disabled={!reply.trim()}>OK</button>
            </form>
          </section>
        )}

        {brief && busy !== 'compose' && (
          <section>
            <div className="brief-head">
              <h2>{brief.style}</h2>
              <div className="palette" aria-hidden="true">
                {brief.palette.map(c => <i key={c.name} title={c.name} style={{ background: c.hex }} />)}
              </div>
            </div>
            <div className="rules" role="group" aria-label="Style rules, tap to remove">
              {brief.rules.map((r, i) => (
                <button key={i} aria-pressed={!skipped.has(i)} className={r.kind === 'avoid' ? 'avoid' : undefined}
                        onClick={() => toggle(i)}>
                  {r.kind === 'avoid' ? `No ${r.text}` : r.text}
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    {skipped.has(i) ? <path d="M12 6v12M6 12h12" /> : <path d="M7 7l10 10M17 7L7 17" />}
                  </svg>
                </button>
              ))}
            </div>

            {ready.length === 0 ? (
              <button className="primary wide" onClick={goToWardrobe}>Add clothes</button>
            ) : (
              <div className="ask">
                <input spellCheck aria-label="Where to (optional)" placeholder="Where to? Optional" value={context}
                       onChange={e => setContext(e.target.value)} maxLength={240} />
                <button className="primary" onClick={redo} disabled={!!busy || skipped.size === brief.rules.length}>
                  Redo
                </button>
              </div>
            )}
          </section>
        )}

        {error && <p role="alert" className="error">{error}</p>}

      </div>

      <div className="looks">
        {outfits.map(look => (
          <Outfit key={look.id} look={look} garments={garments}>
            <button onClick={() => save(look)} disabled={!!busy || look.saved}>{look.saved ? 'Saved' : 'Save'}</button>
            <button onClick={() => draw(look)} disabled={look.drawing}>Redraw</button>
            {!person && <button onClick={goToWardrobe}>Use my photo</button>}
          </Outfit>
        ))}
      </div>
    </>
  )
}
