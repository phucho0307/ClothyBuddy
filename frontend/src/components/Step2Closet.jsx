import { useRef, useState } from 'react'
import CatalogBrowser from './CatalogBrowser'

const MAX_ITEMS = 15

const CATEGORIES = [
  { id: 'clothes',     label: 'CLOTHES' },
  { id: 'shoes',       label: 'SHOES' },
  { id: 'accessories', label: 'ACCESSORIES' },
]

export default function Step2Closet({
  clothingItems,
  setClothingItems,
  catalogItems,
  setCatalogItems,
  user,
  wardrobe,
  onBack,
  onNext,
}) {
  const fileInputRef   = useRef(null)
  const folderInputRef = useRef(null)
  const [dragging, setDragging] = useState(false)
  const [warning, setWarning]   = useState('')
  const [tab, setTab]           = useState(0)
  const [activeCategory, setActiveCategory] = useState('clothes')

  const isLoggedIn = Boolean(user)
  const TABS = [isLoggedIn ? 'Wardrobe & uploads' : 'My Uploads', 'Browse Catalog']

  const totalCount   = clothingItems.length + catalogItems.length
  const maxRemaining = MAX_ITEMS - totalCount

  const selectedWardrobeIds = new Set(
    clothingItems.map(i => i.wardrobeId).filter(Boolean)
  )

  // ── Upload helpers ────────────────────────────────────────────────────
  const addGuestFiles = (fileList) => {
    const accepted = Array.from(fileList)
      .filter(f => f.type.startsWith('image/'))
      .slice(0, maxRemaining)

    if (accepted.length < fileList.length) {
      setWarning('Only image files are accepted. Some files were skipped.')
    } else {
      setWarning('')
    }

    const newItems = accepted.map(file => ({
      id: `${file.name}-${file.lastModified}-${Math.random()}`,
      file,
      preview: URL.createObjectURL(file),
      name: file.name,
    }))
    setClothingItems(prev => [...prev, ...newItems])
  }

  const addUserFiles = async (fileList) => {
    const accepted = Array.from(fileList)
      .filter(f => f.type.startsWith('image/'))
      .slice(0, maxRemaining)

    if (accepted.length < fileList.length) {
      setWarning('Only image files are accepted. Some files were skipped.')
    } else {
      setWarning('')
    }

    try {
      const saved = await wardrobe.addFiles(accepted, activeCategory)
      if (!saved.length) return

      const prepared = saved.map(item => ({
        id: `wardrobe-${item.id}`,
        wardrobeId: item.id,
        name: item.name,
        preview: item.image_url,
        usageCount: item.usageCount,
        category: item.category || 'clothes',
      }))
      setClothingItems(prev => [...prev, ...prepared])
    } catch (err) {
      setWarning(err?.message || 'Could not save to your wardrobe.')
    }
  }

  const addFiles = (fileList) => {
    if (maxRemaining <= 0) {
      setWarning(`Maximum ${MAX_ITEMS} clothing items reached.`)
      return
    }
    if (isLoggedIn) addUserFiles(fileList)
    else addGuestFiles(fileList)
  }

  const handleChange = (e) => { if (e.target.files?.length) addFiles(e.target.files); e.target.value = '' }
  const handleDrop   = (e) => { e.preventDefault(); setDragging(false); if (e.dataTransfer.files?.length) addFiles(e.dataTransfer.files) }

  const removeFromSelection = (id) => {
    setClothingItems(prev => {
      const item = prev.find(i => i.id === id)
      if (item && !item.wardrobeId && item.preview?.startsWith('blob:')) {
        URL.revokeObjectURL(item.preview)
      }
      return prev.filter(i => i.id !== id)
    })
    setWarning('')
  }

  const toggleWardrobeItem = async (wardrobeItem) => {
    const existing = clothingItems.find(i => i.wardrobeId === wardrobeItem.id)
    if (existing) {
      removeFromSelection(existing.id)
      return
    }
    const maxReuses = wardrobe?.maxReuses ?? Infinity
    if ((wardrobeItem.usageCount || 0) >= maxReuses) {
      setWarning(`"${wardrobeItem.name}" is maxed out. Hit Reset usage to wear it again.`)
      return
    }
    if (maxRemaining <= 0) {
      setWarning(`Maximum ${MAX_ITEMS} clothing items reached.`)
      return
    }
    setClothingItems(prev => [
      ...prev,
      {
        id: `wardrobe-${wardrobeItem.id}`,
        wardrobeId: wardrobeItem.id,
        name: wardrobeItem.name,
        preview: wardrobeItem.image_url,
        usageCount: wardrobeItem.usageCount,
        category: wardrobeItem.category || 'clothes',
      },
    ])
    setWarning('')
  }

  const deleteWardrobeItem = (wardrobeId) => {
    // Also remove it from the current selection if present.
    const selected = clothingItems.find(i => i.wardrobeId === wardrobeId)
    if (selected) removeFromSelection(selected.id)
    wardrobe.removeItem(wardrobeId)
  }

  const selectAllWardrobe = async () => {
    const maxReuses = wardrobe?.maxReuses ?? Infinity
    const available = wardrobe.items.filter(item =>
      (item.category || 'clothes') === activeCategory &&
      !selectedWardrobeIds.has(item.id) &&
      (item.usageCount || 0) < maxReuses
    )
    const slots = Math.max(0, maxRemaining)
    const toAdd = available.slice(0, slots)

    if (toAdd.length === 0) {
      if (slots === 0) setWarning(`Maximum ${MAX_ITEMS} items reached.`)
      else             setWarning('Nothing available to select — every item is already chosen or maxed out.')
      return
    }

    const prepared = toAdd.map(item => ({
      id: `wardrobe-${item.id}`,
      wardrobeId: item.id,
      name: item.name,
      preview: item.image_url,
      usageCount: item.usageCount,
      category: item.category || 'clothes',
    }))
    setClothingItems(prev => [...prev, ...prepared])

    if (available.length > toAdd.length) {
      setWarning(`Added ${toAdd.length} item${toAdd.length === 1 ? '' : 's'} — hit the ${MAX_ITEMS}-item cap.`)
    } else {
      setWarning('')
    }
  }

  // ── Catalog helpers ───────────────────────────────────────────────────
  const selectedCatalogIds = new Set(catalogItems.map(i => i.product_id))

  const toggleCatalogItem = (item) => {
    setCatalogItems(prev => {
      if (prev.some(i => i.product_id === item.product_id)) {
        return prev.filter(i => i.product_id !== item.product_id)
      }
      return [...prev, item]
    })
    setWarning('')
  }

  const removeCatalogItem = (productId) =>
    setCatalogItems(prev => prev.filter(i => i.product_id !== productId))

  const clearAll = () => {
    clothingItems.forEach(i => {
      if (!i.wardrobeId && i.preview?.startsWith('blob:')) URL.revokeObjectURL(i.preview)
    })
    setClothingItems([])
    setCatalogItems([])
    setWarning('')
  }

  const canProceed = totalCount > 0

  const guestSessionItems = clothingItems.filter(i => !i.wardrobeId)

  return (
    <div>
      <h2 className="step-title">Your Closet</h2>
      <p className="step-desc">
        {isLoggedIn
          ? 'Pick items from your saved wardrobe or add new ones — they\'ll be waiting for you next time.'
          : 'Upload your own clothing photos, or pick items from our built-in catalog.'}
        {' '}Up to {MAX_ITEMS} items per outfit.
      </p>

      {/* Tab switcher */}
      <div className="tab-row" role="tablist">
        {TABS.map((label, i) => (
          <button
            key={i}
            role="tab"
            aria-selected={tab === i}
            className={`tab-btn ${tab === i ? 'active' : ''}`}
            onClick={() => setTab(i)}
          >
            {label}
            {i === 0 && clothingItems.length > 0 && (
              <span className="tab-badge">{clothingItems.length}</span>
            )}
            {i === 1 && catalogItems.length > 0 && (
              <span className="tab-badge">{catalogItems.length}</span>
            )}
          </button>
        ))}

        {totalCount > 0 && (
          <button className="btn btn-ghost" onClick={clearAll} style={{ marginLeft: 'auto', fontSize: '.8rem', padding: '.3rem .75rem' }}>
            Clear selection
          </button>
        )}
      </div>

      {/* ── Tab 0: wardrobe / uploads ─── */}
      {tab === 0 && (
        <div role="tabpanel">
          <div style={{ display: 'flex', gap: '.75rem', margin: '1rem 0', flexWrap: 'wrap' }}>
            <button className="btn btn-secondary" onClick={() => fileInputRef.current?.click()}>+ Add Images</button>
            <button className="btn btn-ghost" onClick={() => folderInputRef.current?.click()} title="Add an entire folder">Add Folder</button>
          </div>

          <input ref={fileInputRef}   type="file" accept="image/*" multiple                onChange={handleChange} className="sr-only" aria-hidden="true" />
          <input ref={folderInputRef} type="file" accept="image/*" multiple webkitdirectory="" onChange={handleChange} className="sr-only" aria-hidden="true" />

          <div
            className={`upload-zone ${dragging ? 'drag-over' : ''}`}
            style={{ padding: '1.5rem', cursor: 'pointer' }}
            onDragOver={e => { e.preventDefault(); setDragging(true) }}
            onDragLeave={() => setDragging(false)}
            onDrop={handleDrop}
            onClick={() => fileInputRef.current?.click()}
            onKeyDown={e => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault()
                fileInputRef.current?.click()
              }
            }}
            role="button"
            tabIndex={0}
            aria-label={isLoggedIn
              ? 'Add new items to your wardrobe — click or drop images'
              : 'Upload clothing images — click or drop images'}
          >
            <div className="upload-icon" aria-hidden="true">👕</div>
            <p className="upload-label">
              {isLoggedIn ? 'Add new items to your wardrobe' : 'Drag & drop clothing images here'}
            </p>
            <p className="upload-hint">{totalCount} / {MAX_ITEMS} selected for this outfit</p>
          </div>

          {/* Saved wardrobe (logged in) — always show so thumbnails are not mistaken for "missing UI" */}
          {isLoggedIn && wardrobe && (
            <div className="wardrobe-cabinet" style={{ marginTop: '1.25rem' }}>
              {wardrobe.storageError && (
                <div className="banner banner-error" role="alert" style={{ marginBottom: '0.75rem' }}>
                  <span>{wardrobe.storageError}</span>
                  {wardrobe.clearStorageError && (
                    <button
                      type="button"
                      className="btn btn-ghost"
                      style={{ marginLeft: '0.5rem', fontSize: '0.85rem' }}
                      onClick={() => wardrobe.clearStorageError()}
                    >
                      Dismiss
                    </button>
                  )}
                </div>
              )}
              <div className="wardrobe-cabinet-header">
                <div className="wardrobe-cabinet-title">
                  <span className="wardrobe-cabinet-emblem" aria-hidden="true">🪴</span>
                  <span>
                    Your Wardrobe
                    <span className="wardrobe-cabinet-count">({wardrobe.items.length})</span>
                  </span>
                </div>

                <div className="category-pills" role="tablist" aria-label="Wardrobe category">
                  {CATEGORIES.map(c => {
                    const count = wardrobe.items.filter(i => (i.category || 'clothes') === c.id).length
                    return (
                      <button
                        key={c.id}
                        type="button"
                        role="tab"
                        aria-selected={activeCategory === c.id}
                        className={`category-pill ${activeCategory === c.id ? 'active' : ''}`}
                        onClick={() => setActiveCategory(c.id)}
                      >
                        {c.label}
                        {count > 0 && <span className="category-pill-count">{count}</span>}
                      </button>
                    )
                  })}
                </div>

                <div className="wardrobe-cabinet-controls">
                  <label className="max-reuses-label" htmlFor="max-reuses">
                    Max reuses
                    <select
                      id="max-reuses"
                      className="max-reuses-select"
                      value={wardrobe.maxReuses}
                      onChange={(e) => wardrobe.setMaxReuses(e.target.value)}
                    >
                      {[1, 2, 3, 4, 5, 6, 7, 8, 10].map(n => (
                        <option key={n} value={n}>{n}</option>
                      ))}
                    </select>
                  </label>
                  <button
                    type="button"
                    className="refresh-btn"
                    onClick={selectAllWardrobe}
                    disabled={wardrobe.items.length === 0}
                    title="Add every available wardrobe item to today's outfit"
                  >
                    <span aria-hidden="true" className="refresh-icon">✓</span>
                    Select all
                  </button>
                  <button
                    type="button"
                    className="refresh-btn"
                    onClick={() => { wardrobe.resetUsage(); setWarning('') }}
                    disabled={wardrobe.items.length === 0}
                    title="Reset every item's usage count to zero"
                  >
                    <span aria-hidden="true" className="refresh-icon">↻</span>
                    Reset usage
                  </button>
                </div>
              </div>

              <div className="wardrobe-cabinet-body">
                {(() => {
                  const visibleItems = wardrobe.items.filter(
                    i => (i.category || 'clothes') === activeCategory
                  )
                  const activeLabel = CATEGORIES.find(c => c.id === activeCategory)?.label || ''
                  if (visibleItems.length === 0) {
                    return (
                      <p className="wardrobe-empty">
                        No {activeLabel.toLowerCase()} yet — add some above and they'll save here for next time.
                      </p>
                    )
                  }
                  return (
                  <>
                    <p className="wardrobe-cabinet-hint">
                      Tap an item to add or remove it from {"today's"} outfit.
                      {' '}Once something hits {wardrobe.maxReuses} use{wardrobe.maxReuses === 1 ? '' : 's'}, it locks until you reset.
                    </p>
                    <div className="preview-grid wardrobe-grid" aria-label={`${visibleItems.length} ${activeLabel} items`}>
                      {visibleItems.map(item => {
                        const usage = item.usageCount || 0
                        const isLocked = usage >= wardrobe.maxReuses
                        const isSelected = selectedWardrobeIds.has(item.id)
                        const classes = ['preview-thumb', 'wardrobe-thumb']
                        if (isSelected) classes.push('selected')
                        if (isLocked)   classes.push('locked')

                        return (
                          <div key={item.id} className={classes.join(' ')}>
                            <button
                              type="button"
                              className="wardrobe-thumb-click"
                              onClick={() => toggleWardrobeItem(item)}
                              aria-pressed={isSelected}
                              aria-disabled={isLocked}
                              disabled={isLocked && !isSelected}
                              aria-label={
                                isLocked
                                  ? `${item.name} is maxed out`
                                  : `${isSelected ? 'Remove from' : 'Add to'} outfit: ${item.name}`
                              }
                            >
                              <img src={item.image_url} alt={item.name} title={item.name} />
                              {isLocked && (
                                <span className="lock-overlay" aria-hidden="true">
                                  <span className="lock-icon">🔒</span>
                                  <span className="lock-label">Maxed out</span>
                                </span>
                              )}
                            </button>
                            <span className={`usage-badge ${isLocked ? 'maxed' : ''}`}>
                              {usage} / {wardrobe.maxReuses}
                              {isLocked ? ' · maxed' : ''}
                            </span>
                            {isSelected && <span className="selected-check" aria-hidden="true">✓</span>}
                            <button
                              className="preview-remove"
                              onClick={() => deleteWardrobeItem(item.id)}
                              aria-label={`Delete ${item.name} from wardrobe`}
                              title="Delete from wardrobe"
                            >
                              ✕
                            </button>
                          </div>
                        )
                      })}
                    </div>
                  </>
                  )
                })()}
              </div>
            </div>
          )}

          {/* Guest session uploads */}
          {!isLoggedIn && guestSessionItems.length > 0 && (
            <div className="preview-grid" aria-label={`${guestSessionItems.length} uploaded items`} style={{ marginTop: '1rem' }}>
              {guestSessionItems.map(item => (
                <div key={item.id} className="preview-thumb">
                  <img src={item.preview} alt={item.name} title={item.name} />
                  <button className="preview-remove" onClick={() => removeFromSelection(item.id)} aria-label={`Remove ${item.name}`}>✕</button>
                </div>
              ))}
            </div>
          )}

        </div>
      )}

      {/* ── Tab 1: catalog ─── */}
      {tab === 1 && (
        <div role="tabpanel" style={{ marginTop: '1rem' }}>
          <CatalogBrowser
            selectedIds={selectedCatalogIds}
            onToggle={toggleCatalogItem}
            maxRemaining={maxRemaining}
          />
        </div>
      )}

      {/* Selected catalog items strip (visible in wardrobe tab) */}
      {catalogItems.length > 0 && tab === 0 && (
        <div style={{ marginTop: '1rem' }}>
          <p style={{ fontSize: '.82rem', fontWeight: 600, color: 'var(--text-2)', marginBottom: '.5rem' }}>
            From catalog ({catalogItems.length}):
          </p>
          <div className="preview-grid">
            {catalogItems.map(item => (
              <div key={item.product_id} className="preview-thumb">
                <img src={`/api/catalog/items/${item.product_id}/image`} alt={item.name} />
                <button className="preview-remove" onClick={() => removeCatalogItem(item.product_id)} aria-label={`Remove ${item.name}`}>✕</button>
              </div>
            ))}
          </div>
        </div>
      )}

      {warning && <div className="banner banner-error" role="alert">{warning}</div>}

      <div className="nav-row">
        <button className="btn btn-ghost" onClick={onBack}>← Back</button>
        <button className="btn btn-primary btn-lg" onClick={onNext} disabled={!canProceed} aria-disabled={!canProceed}>
          Next: Style Settings →
        </button>
      </div>
    </div>
  )
}
