import { useRef, useState } from 'react'
import { dataUrlToFile } from '../hooks/useWardrobe.js'

export default function Step1Person({ personImage, setPersonImage, user, profiles, onNext }) {
  const inputRef = useRef(null)
  const [dragging, setDragging] = useState(false)
  const [activeProfileId, setActiveProfileId] = useState(null)

  const isLoggedIn = Boolean(user)

  const handleFile = async (file) => {
    if (!file || !file.type.startsWith('image/')) return
    const preview = URL.createObjectURL(file)
    setPersonImage({ file, preview })
    setActiveProfileId(null)

    if (isLoggedIn) {
      const saved = await profiles.addFile(file)
      if (saved) setActiveProfileId(saved.id)
    }
  }

  const handleChange = (e) => {
    if (e.target.files?.[0]) handleFile(e.target.files[0])
  }

  const handleDrop = (e) => {
    e.preventDefault()
    setDragging(false)
    handleFile(e.dataTransfer.files?.[0])
  }

  const handleRemove = () => {
    if (personImage && personImage.preview?.startsWith('blob:')) {
      URL.revokeObjectURL(personImage.preview)
    }
    setPersonImage(null)
    setActiveProfileId(null)
    if (inputRef.current) inputRef.current.value = ''
  }

  const pickProfile = async (profile) => {
    if (personImage && personImage.preview?.startsWith('blob:')) {
      URL.revokeObjectURL(personImage.preview)
    }
    const file = await dataUrlToFile(profile.image_url, profile.label, 'image/jpeg')
    setPersonImage({ file, preview: profile.image_url })
    setActiveProfileId(profile.id)
  }

  const deleteProfile = (id) => {
    profiles.removeItem(id)
    if (activeProfileId === id) handleRemove()
  }

  const hasSavedProfiles = isLoggedIn && profiles?.items?.length > 0

  return (
    <div>
      <h2 className="step-title">Your Photo</h2>
      <p className="step-desc">
        {isLoggedIn
          ? 'Pick one of your saved profile photos, or add a new one. Choose whichever fits today\'s vibe.'
          : 'Upload a full-body photo of yourself. This helps the AI understand your proportions and personal style.'}
      </p>

      {hasSavedProfiles && (
        <div className="profile-gallery">
          <p className="wardrobe-heading">
            Your profiles ({profiles.items.length})
            <span className="wardrobe-hint">Click one to use it for today</span>
          </p>
          <div className="profile-grid">
            {profiles.items.map((profile) => {
              const isActive = profile.id === activeProfileId
              return (
                <div
                  key={profile.id}
                  className={`profile-card ${isActive ? 'active' : ''}`}
                >
                  <button
                    type="button"
                    className="profile-card-click"
                    onClick={() => pickProfile(profile)}
                    aria-pressed={isActive}
                    aria-label={`Use profile: ${profile.label}`}
                  >
                    <img src={profile.image_url} alt={profile.label} />
                  </button>
                  <span className="profile-label">{profile.label}</span>
                  {isActive && <span className="profile-check" aria-hidden="true">✓</span>}
                  <button
                    className="preview-remove"
                    onClick={() => deleteProfile(profile.id)}
                    aria-label={`Delete profile ${profile.label}`}
                    title="Delete profile"
                  >
                    ✕
                  </button>
                </div>
              )
            })}
          </div>
        </div>
      )}

      {!personImage ? (
        <div
          className={`upload-zone ${dragging ? 'drag-over' : ''}`}
          style={hasSavedProfiles ? { marginTop: '1.25rem' } : undefined}
          onDragOver={(e) => { e.preventDefault(); setDragging(true) }}
          onDragLeave={() => setDragging(false)}
          onDrop={handleDrop}
          role="button"
          tabIndex={0}
          aria-label="Upload your photo. Click or drag an image here."
          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') inputRef.current?.click() }}
        >
          <input
            ref={inputRef}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            onChange={handleChange}
            aria-hidden="true"
          />
          <div className="upload-icon" aria-hidden="true">🧍</div>
          <p className="upload-label">
            {hasSavedProfiles ? 'Or add a new profile photo' : 'Click or drag your photo here'}
          </p>
          <p className="upload-hint">JPEG, PNG, or WebP · Max 10 MB · Full-body preferred</p>
        </div>
      ) : (
        <div>
          <div className="person-preview">
            <img src={personImage.preview} alt="Your selected photo" />
          </div>
          <div style={{ display: 'flex', justifyContent: 'center', gap: '.5rem', marginTop: '1rem' }}>
            <button className="btn btn-ghost" onClick={handleRemove} aria-label="Clear selection">
              ✕ Clear selection
            </button>
            {isLoggedIn && (
              <button className="btn btn-secondary" onClick={() => inputRef.current?.click()}>
                + Add another profile
              </button>
            )}
          </div>
          <input
            ref={inputRef}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            onChange={handleChange}
            className="sr-only"
            aria-hidden="true"
          />
        </div>
      )}

      <div className="banner banner-info" role="note">
        <span aria-hidden="true">🔒</span>
        {isLoggedIn
          ? 'Your profile photos are saved to your account so they\'re here next time you log in.'
          : 'Your photo is never stored — it\'s processed in-memory only and discarded after your outfits are generated.'}
      </div>

      <div className="nav-row">
        <button
          className="btn btn-primary btn-lg"
          onClick={onNext}
          disabled={!personImage}
          aria-disabled={!personImage}
        >
          Next: Add Clothes →
        </button>
      </div>
    </div>
  )
}
