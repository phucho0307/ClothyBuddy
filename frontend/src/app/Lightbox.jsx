import { useEffect, useRef } from 'react'
import Photo from './Photo.jsx'

// Full-screen view of one picture. Esc, the × or a click outside the picture closes it.
export default function Lightbox({ image, alt, onClose }) {
  const ref = useRef(null)
  useEffect(() => { ref.current.showModal() }, [])
  const close = () => ref.current.close()
  return (
    <dialog ref={ref} className="lightbox" aria-label={alt} onClose={onClose}
            onClick={e => { if (e.target.tagName !== 'IMG') close() }}>
      <button className="close" aria-label="Close" onClick={close}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>
      </button>
      <Photo image={image} alt={alt} />
    </dialog>
  )
}
