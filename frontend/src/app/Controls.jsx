// A button that opens the photo or file picker.
export function FileButton({ children, className = '', disabled, onFiles, ...input }) {
  const pick = (e) => {
    const files = [...e.target.files]
    e.target.value = ''   // so the same file can be picked again
    if (files.length) onFiles(files)
  }
  return (
    <label className={`file ${className} ${disabled ? 'busy' : ''}`}>
      {children}
      <input type="file" disabled={disabled} onChange={pick} {...input} />
    </label>
  )
}

// A text box as tall as what is typed in it. Enter sends the form, except the Enter that
// finishes a word in an input method such as Telex.
export function Grow({ value, onChange, placeholder, ...rest }) {
  const enter = (e) => {
    if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing || e.keyCode === 229) return
    e.preventDefault()
    e.target.form.requestSubmit()
  }
  return (
    <span className="grow" data-text={value || placeholder}>
      <textarea rows={1} spellCheck value={value} placeholder={placeholder} onKeyDown={enter}
                onChange={e => onChange(e.target.value.replace(/\s*\n\s*/g, ' '))} {...rest} />
    </span>
  )
}

export function Working({ children, onStop }) {
  return (
    <div className="working">
      <p>{children}</p>
      <button type="button" onClick={onStop}>Stop</button>
    </div>
  )
}
