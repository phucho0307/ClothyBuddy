import { useEffect, useRef } from 'react'
import { toBlob } from './images.js'

// Shows an image kept in IndexedDB, and frees its object URL afterwards.
export default function Photo({ image, alt, className }) {
  const ref = useRef(null)
  useEffect(() => {
    const url = URL.createObjectURL(toBlob(image))
    ref.current.src = url
    return () => URL.revokeObjectURL(url)
  }, [image])
  return <img ref={ref} alt={alt} className={className} loading="lazy" decoding="async" />
}
