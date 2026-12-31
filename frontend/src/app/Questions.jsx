import { useEffect, useRef, useState } from 'react'
import { applies, optionsOf, said } from './about.js'

const PAUSE = 250   // ms, so a choice is seen before the next question takes its place

// Asks the questions `of`, one at a time. `onChange` gets all answers whenever one is given, so a page closed halfway
// loses nothing, and `onEnd` when none is left to ask.
export default function Questions({ of, about, wear, first, onChange, onEnd }) {
  const [a, setA] = useState(about)
  const asked = of.filter(q => applies(q, a))
  const [name, setName] = useState(about.at)
  const heading = useRef(null)
  const going = useRef(0)   // the pause under way
  const fresh = useRef(true)   // nothing was pressed since this question came
  const q = asked.find(q => q.name === name) || asked[0]
  const at = asked.indexOf(q)
  const answered = !!said(q, a)
  const Title = first ? 'h1' : 'h3'

  useEffect(() => {
    heading.current.focus()
    heading.current.closest('form').scrollIntoView?.()
  }, [q.name])
  useEffect(() => () => clearTimeout(going.current), [])

  const stay = () => { clearTimeout(going.current); going.current = 0 }
  const give = (patch) => {
    const answers = { ...a, ...patch }
    stay()
    setA(answers)
    onChange(answers)
    return answers
  }
  const move = (by, answers = a) => {
    stay()
    const list = of.filter(q => applies(q, answers))
    const to = list[list.findIndex(one => one.name === q.name) + by]
    if (!to) return onEnd(answers)
    fresh.current = true
    setName(to.name)
    if (first) onChange({ ...answers, at: to.name })   // a reload goes on from here
  }

  const set = (part, value) => give({ [part.id]: value, ...(value !== a[part.id] && Object.fromEntries((part.clears || []).map(id => [id, undefined]))) })
  const pick = (part, option, e) => {
    if (e.detail > 1 && fresh.current) return   // the end of a double click on the question before
    fresh.current = false
    const on = a[part.id]
    if (part.many) {
      const without = (list = []) => list.filter(o => o !== option)
      return give({ [part.id]: on?.includes(option) ? without(on) : [...(on || []), option], ...(part.not && { [part.not]: without(a[part.not]) }) })
    }
    if (on === option && !going.current) return set(part, undefined)   // pressed again: taken back
    const answers = set(part, option)
    // Goes on by itself when this is the whole answer.
    if (q.parts.every(p => p === part || part.clears?.includes(p.id))) going.current = setTimeout(() => move(1, answers), PAUSE)
  }

  const field = (part) => part.range ? <Slider key={part.id} part={part} value={a[part.id]} onChange={v => set(part, v)} /> : (
    <div key={part.id} className="part">
      {part.label && <h2 className="wear-label">{part.label}</h2>}
      {part.options && (
        <div className={part.short ? 'choices short' : 'choices'} role="group" aria-label={part.label || q.title}>
          {optionsOf(part, wear, a).map(o => (
            <button key={o} type="button" aria-pressed={[].concat(a[part.id]).includes(o)} onClick={e => pick(part, o, e)}>{o}</button>
          ))}
        </div>
      )}
      {part.other && (
        <input aria-label={part.other} placeholder={part.other} maxLength={part.most} autoComplete="off" spellCheck enterKeyHint="next"
               value={a[part.id] || ''} onChange={e => set(part, e.target.value.trimStart())} />
      )}
    </div>
  )

  return (
    <form className="asking" onSubmit={e => { e.preventDefault(); move(1) }}>
      {of.length > 1 && (
        <div className="steps">
          <div role="progressbar" aria-label="Questions" aria-valuemin={1} aria-valuemax={asked.length} aria-valuenow={at + 1}>
            <i style={{ width: `${(at + 1) / asked.length * 100}%` }} />
          </div>
          {first && <button type="button" onClick={() => { stay(); onEnd(a) }}>Skip all</button>}
        </div>
      )}
      <div key={q.name} className="one">
        <Title ref={heading} tabIndex={-1} className="title">{q.title}</Title>
        {first && at === 0 && <p>A few taps, so outfits look like you. Skip what you like.</p>}
        {q.parts.map(field)}
      </div>
      <div className={first ? 'actions' : 'actions foot'}>
        {at > 0 && <button type="button" onClick={() => move(-1)}>Back</button>}
        <button className={answered ? 'primary' : ''}>{at === asked.length - 1 ? 'Done' : answered ? 'Next' : 'Skip'}</button>
      </div>
    </form>
  )
}

// Says nothing until it is touched: a press where it stands counts too.
function Slider({ part, value, onChange }) {
  const [least, most, start] = part.range
  const set = (e) => onChange(Number(e.target.value))
  return (
    <div className={value ? 'slide' : 'slide unset'}>
      <label htmlFor={part.id} className="wear-label">{part.label}</label>
      <output>{value ? part.say(value) : '–'}</output>
      {value && (
        <button type="button" className="close" aria-label={`Clear ${part.label.toLowerCase()}`} onClick={() => onChange(undefined)}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 7l10 10M17 7L7 17" /></svg>
        </button>
      )}
      <input id={part.id} type="range" min={least} max={most} value={value || start} onChange={set} onClick={set}
             style={{ '--at': value ? `${(value - least) / (most - least) * 100}%` : '0%' }}
             aria-valuetext={value ? part.say(value) : 'Not set'} />
    </div>
  )
}
