// Re-encoding through a canvas also strips EXIF, so GPS data never leaves the device.
export async function shrink(source, maxSide) {
  const unreadable = new Error('That photo can’t be read. Try a JPEG or PNG.')
  let bitmap
  try {
    bitmap = await createImageBitmap(source, { imageOrientation: 'from-image' })
  } catch {
    throw unreadable
  }
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(bitmap.width * scale))
  canvas.height = Math.max(1, Math.round(bitmap.height * scale))
  canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  bitmap.close()
  const blob = await new Promise(done => canvas.toBlob(done, 'image/jpeg', 0.85))
  if (!blob) throw unreadable
  return blob
}

// `at` tells a new picture from the one it replaces.
export const toStored = async (blob) => ({ buf: await blob.arrayBuffer(), mime: blob.type, at: Date.now() })
export const toBlob = ({ buf, mime }) => new Blob([buf], { type: mime })

// Every photo of a piece, the main one first: outfits are drawn from that. The others are kept in its `more`, each with
// an id and a label of its own, so that any can become a piece by itself.
export const MAX_SIDES = 4
export const sidesOf = (g) => [g, ...(g.more || [])]

export function download(blob, name) {
  const url = URL.createObjectURL(blob)
  Object.assign(document.createElement('a'), { href: url, download: name }).click()
  setTimeout(() => URL.revokeObjectURL(url), 10000)
}

// The share sheet on a phone, a download anywhere else.
export async function share(blob, name) {
  const file = new File([blob], `${name}.${blob.type.split('/')[1]}`, { type: blob.type })
  if (!matchMedia('(pointer: coarse)').matches || !navigator.canShare?.({ files: [file] })) return download(file, file.name)
  await navigator.share({ files: [file] }).catch(() => {})   // closing the share sheet is not an error
}
