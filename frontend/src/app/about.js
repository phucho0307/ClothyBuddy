// What someone is asked about themselves on first launch, and can change under Wardrobe. To add, drop or reword a
// question, change only this list. An option written as a pair says in its second half what the AI is told instead.
// A part `clears` the answers that a new one makes untrue.
export const QUESTIONS = [
  { name: 'Work', title: 'What do you do?', parts: [{
    id: 'work', clears: ['workToo', 'dress'], tell: v => `Work: ${v}.`,
    options: ['Student', 'Office', ['On my feet', 'on their feet all day'], 'Outdoors', ['Creative', 'a creative job'], 'At home'],
  }, { id: 'workToo', clears: ['work', 'dress'], other: 'Something else', most: 60, tell: v => `Work: ${v}.` }] },
  { name: 'Dress code', title: 'What do people wear there?', when: a => a.workToo || a.work && a.work !== 'At home', parts: [{
    id: 'dress', tell: v => `People at their work wear ${v}.`,
    options: ['Suits', 'Smart casual', ['Anything', 'whatever they like'], ['Uniform', 'a uniform']],
  }] },
  { name: 'Party', title: 'At a party, you’re…', parts: [{
    id: 'party', tell: v => `Personality: ${v}.`,
    options: [['Dancing on the table', 'outgoing, likes to stand out'], ['Making people laugh', 'playful, likes one fun detail'],
      ['Deep in a talk', 'calm, likes quiet good taste'], ['Already home', 'private, would rather not be noticed']],
  }] },
  { name: 'Fit', title: 'How should clothes fit?', parts: [{
    id: 'fit', tell: v => `Likes clothes to fit ${v}.`,
    options: [['Fitted', 'close to the body'], ['Regular', 'regular, neither tight nor loose'], 'Loose', ['A mix', 'in a mix of close and loose']],
  }] },
  { name: 'Body', title: 'Anything to show off or play down?', parts: [{
    id: 'show', label: 'Show off', many: true, not: 'hide', tell: v => `Likes to show off: ${v}.`,
    options: ['Shoulders', 'Arms', 'Chest', 'Waist', 'Legs'],
  }, {
    id: 'hide', label: 'Play down', many: true, not: 'show', tell: v => `Likes to play down: ${v}.`,
    options: ['Belly', 'Arms', 'Hips', 'Legs'],
  }] },
  { name: 'Never', title: 'What will you never wear?', parts: [
    { id: 'never', many: true, options: ['Leather', 'Wool', 'Shorts', 'Big logos', 'Ties', 'Heels', 'Bare shoulders'] },
    { id: 'neverToo', other: 'Pink, turtlenecks…', most: 200 },
  ] },
  { name: 'Weather', title: 'What’s your weather like?', parts: [{
    id: 'weather', tell: v => `Weather where they live: ${v}.`, options: ['Hot all year', 'Four seasons', 'Mostly cold'],
  }] },
  { name: 'Age', title: 'How old are you?', parts: [{
    id: 'age', tell: v => `Age: ${v}.`, options: ['18–24', '25–34', '35–44', '45–54', '55+'],
  }] },
  { name: 'Size', title: 'What’s your size?', parts: [
    { id: 'height', label: 'Height', range: [140, 210, 170], say: feet, tell: v => `Height: ${v} cm.` },
    { id: 'weight', label: 'Weight', range: [35, 150, 65], say: kg => `${kg} kg / ${Math.round(kg * 2.2046)} lb`, tell: v => `Weight: ${v} kg.` },
    { id: 'size', short: true, options: ['XS', 'S', 'M', 'L', 'XL', 'XXL'], tell: v => `Clothes size: ${v}.` },
  ] },
  { name: 'Measurements', title: 'Got a tape measure?', when: a => a.height, parts: [   // a photo has no scale without a height
    { id: 'shoulders', label: 'Across shoulders', range: [32, 60, 42], say: inches, tell: v => `Shoulders ${v} cm.` },
    { id: 'chest', label: 'Chest', range: [70, 140, 95], say: inches, tell: v => `Chest ${v} cm.` },
    { id: 'waist', label: 'Waist', range: [55, 140, 80], say: inches, tell: v => `Waist ${v} cm.` },
    { id: 'hips', label: 'Hips', range: [70, 150, 96], say: inches, tell: v => `Hips ${v} cm.` },
    { id: 'back', label: 'Back, neck to waist', range: [34, 56, 43], say: inches, tell: v => `Back ${v} cm.` },
    { id: 'inseam', label: 'Inside leg', range: [60, 100, 78], say: inches, tell: v => `Inside leg ${v} cm.` },
  ] },
]
// Only offered to who wears that kind, or both.
const ONLY = { Chest: 'men', Ties: 'men', Waist: 'women', Heels: 'women', 'Bare shoulders': 'women' }

function feet(cm) {
  const inches = Math.round(cm / 2.54)
  return `${cm} cm / ${Math.floor(inches / 12)}′${inches % 12}″`
}

function inches(cm) {
  return `${cm} cm / ${Math.round(cm / 2.54)}″`
}

export const applies = (q, a) => !q.when || !!q.when(a)
const given = (part, a) => [].concat(a[part.id] ?? []).filter(v => v !== '')   // one answer or many

// What was chosen earlier stays on offer, or it could not be taken back.
export const optionsOf = (part, wear, a) => part.options.map(o => [].concat(o)[0])
  .filter(o => wear === 'both' || !ONLY[o] || ONLY[o] === wear || given(part, a).includes(o))

// An answer as the screen shows it, '' when there is none.
export const said = (q, a) => q.parts.map(p => {
  const all = given(p, a).map(v => p.say ? p.say(v) : v).join(', ')
  return all && p.label && p.options ? `${p.label}: ${all}` : all
}).filter(Boolean).join(' · ')

const meant = (part, v) => part.options?.find(o => o[0] === v && Array.isArray(o))?.[1] ?? v

// What they never wear. What was typed is taken as it is until a model has read it.
const names = ({ never = [], neverToo = '', read }) => [...new Set(
  [...never, ...(read?.text === neverToo ? read.names : neverToo.split(/[,;]/))].map(n => n.trim().toLowerCase().slice(0, 40)),
)].filter(Boolean).slice(0, 80)   // the most the server takes

// What goes along with every request that sees their clothes, and never with a search.
export const told = (a) => ({
  about: QUESTIONS.filter(q => applies(q, a)).flatMap(q => q.parts).filter(p => p.tell && given(p, a).length)
    .map(p => p.tell(given(p, a).map(v => meant(p, v)).join(', '))).join('\n'),
  never: names(a),
})

// For a drawing without a photo of them: someone of their age and size wears it.
export const build = ({ age, height, weight, size, chest, waist, hips }) =>
  [age && `${age} years old`, height && `${height} cm tall`, weight && `${weight} kg`, size && `size ${size}`, chest && `chest ${chest} cm`,
    waist && `waist ${waist} cm`, hips && `hips ${hips} cm`].filter(Boolean).join(', ')

// For a drawing from their photo, which is brought to what they measured. Null when there is nothing to go by.
export const measured = ({ height, shoulders, chest, waist, hips, back, inseam }) =>
  height && (shoulders || chest || waist || hips || back || inseam) ? { height, shoulders, chest, waist, hips, back, inseam } : null
