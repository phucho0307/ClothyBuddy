import { useEffect, useState } from 'react'
import { toBlob } from './images.js'

// Shows an image kept in IndexedDB, and frees its object URL afterwards.
export default function Photo({ image, alt, className }) {
  const [url, setUrl] = useState(null)
  useEffect(() => {
    const next = URL.createObjectURL(toBlob(image))
    setUrl(next)
    return () => URL.revokeObjectURL(next)
  }, [image])
  return url && <img src={url} alt={alt} className={className} />
}
