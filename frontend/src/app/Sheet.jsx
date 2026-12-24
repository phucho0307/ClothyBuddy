import { useLayoutEffect, useRef } from 'react'

// A window over the page: in the middle on a computer, rising from the bottom on a phone.
// Esc, the × or a press outside closes it. A drag that only ends outside does not, nor does a
// press outside once its form is in use: a slip would lose what was filled in.
export default function Sheet({ title, className = '', onClose, children }) {
  const ref = useRef(null)
  const began = useRef(false)   // whether the press began outside
  const inUse = useRef(false)
  const use = (e) => { if (e.target.closest('form')) inUse.current = true }
  useLayoutEffect(() => {
    const dialog = ref.current
    dialog.showModal()
    // The browser would pick the first field, and on a phone that can open the keyboard.
    const first = dialog.querySelector('[data-focus]') || dialog
    first.focus()
    return () => dialog.close()   // gives the focus back to what opened it
  }, [])
  const close = () => ref.current.close()
  const outside = (e) => {
    const box = ref.current.getBoundingClientRect()
    return e.target === ref.current &&
      (e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom)
  }
  return (
    // React passes the close of a window inside this one up to here as well.
    <dialog ref={ref} tabIndex={-1} className={`sheet ${className}`} aria-label={title}
            onClose={e => { if (e.target === ref.current && !e.target.open) onClose() }}
            onPointerDown={e => { began.current = outside(e) }}
            onClick={e => { if (began.current && !inUse.current && outside(e)) close() }}>
      <header>
        <h2>{title}</h2>
        <button type="button" className="close" aria-label="Close" onClick={close}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
        </button>
      </header>
      <div className="sheet-body" onInput={use} onClick={use}>{children}</div>
    </dialog>
  )
}
