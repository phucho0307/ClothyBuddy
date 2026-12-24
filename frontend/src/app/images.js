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

export const toStored = async (blob) => ({ buf: await blob.arrayBuffer(), mime: blob.type })
export const toBlob = ({ buf, mime }) => new Blob([buf], { type: mime })
