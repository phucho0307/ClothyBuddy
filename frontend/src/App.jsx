import { useEffect, useRef, useState } from 'react'
import Step1Person from './components/Step1Person.jsx'
import Step2Closet from './components/Step2Closet.jsx'
import Step3Constraints from './components/Step3Constraints.jsx'
import Step4Results from './components/Step4Results.jsx'
import Stepper from './components/Stepper.jsx'
import LandingHero from './components/LandingHero.jsx'
import AuthModal from './components/AuthModal.jsx'
import { useAuth } from './hooks/useAuth.js'
import { useWardrobe } from './hooks/useWardrobe.js'
import { useProfiles } from './hooks/useProfiles.js'
import { apiFetch, apiUrl } from './api.js'
import './App.css'

const STEPS = ['Your Photo', 'Your Closet', 'Style Settings', 'Outfits']
const MAX_ANONYMOUS_GENERATIONS = 2

const DEFAULT_CONSTRAINTS = {
  style: 'casual',
  weather: 'mild',
  time_of_day: 'afternoon',
  occasion: 'everyday',
  notes: '',
}

export default function App() {
  const { user, loading: authLoading, login, signup, logout } = useAuth()
  const wardrobe = useWardrobe(user?.username)
  const profiles = useProfiles(user?.username)

  const [authOpen, setAuthOpen] = useState(false)
  const [userMenuOpen, setUserMenuOpen] = useState(false)
  const [started, setStarted] = useState(false)
  const [step, setStep] = useState(0)
  const [personImage, setPersonImage] = useState(null)
  const [clothingItems, setClothingItems] = useState([])   // [{ id, file, preview, wardrobeId?, usageCount? }]
  const [catalogItems, setCatalogItems] = useState([])
  const [constraints, setConstraints] = useState(DEFAULT_CONSTRAINTS)
  const [outfits, setOutfits] = useState([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(null)
  const [anonGenerationCount, setAnonGenerationCount] = useState(
    () => parseInt(sessionStorage.getItem('anonGenCount') || '0', 10)
  )

  const clothingItemsRef = useRef(clothingItems)
  clothingItemsRef.current = clothingItems
  const wardrobeRef = useRef(wardrobe)
  wardrobeRef.current = wardrobe
  const guestMigrating = useRef(false)

  useEffect(() => {
    if (!user?.username) {
      guestMigrating.current = false
      return
    }
    if (guestMigrating.current) return

    const guests = clothingItemsRef.current.filter(i => !i.wardrobeId && i.file)
    if (!guests.length) return

    guestMigrating.current = true
    ;(async () => {
      try {
        const w = wardrobeRef.current
        const saved = await w.addFiles(guests.map(g => g.file), 'clothes')
        if (!saved.length) return

        const prepared = saved.map(item => ({
          id: `wardrobe-${item.id}`,
          wardrobeId: item.id,
          name: item.name,
          preview: item.image_url,
          usageCount: item.usageCount,
          category: item.category || 'clothes',
        }))

        const guestIds = new Set(guests.map(g => g.id))
        setClothingItems(prev => {
          const next = prev.filter(i => !guestIds.has(i.id))
          for (const g of guests) {
            if (g.preview?.startsWith('blob:')) URL.revokeObjectURL(g.preview)
          }
          return [...next, ...prepared]
        })
      } catch {
        // Wardrobe save failed (e.g. storage quota); keep guest items so nothing disappears silently.
      } finally {
        guestMigrating.current = false
      }
    })()
  }, [user?.username])

  const goNext = () => setStep(s => Math.min(s + 1, STEPS.length - 1))
  const goBack = () => setStep(s => Math.max(s - 1, 0))

  const handleGenerate = async () => {
    // Check if user can generate (authenticated or has free generations left).
    if (!user && anonGenerationCount >= MAX_ANONYMOUS_GENERATIONS) {
      setError('Sign up for unlimited generations!')
      setAuthOpen(true)
      return
    }

    setLoading(true)
    setError(null)

    try {
      const form = new FormData()
      form.append('person_image', personImage.file)

      // Guest uploads carry a `file`; saved wardrobe items are sent by id and
      // resolved server-side from object storage.
      const uploadedItems = clothingItems.filter(i => i.file)
      const wardrobeIds = clothingItems.map(i => i.wardrobeId).filter(Boolean)

      uploadedItems.forEach(item => form.append('clothing_images', item.file))
      const categories = uploadedItems.map(i => i.category || 'clothes').join(',')
      if (categories) form.append('clothing_categories', categories)
      if (wardrobeIds.length > 0) {
        form.append('wardrobe_item_ids', wardrobeIds.join(','))
      }
      if (catalogItems.length > 0) {
        form.append('catalog_item_ids', catalogItems.map(i => i.product_id).join(','))
      }
      Object.entries(constraints).forEach(([k, v]) => form.append(k, v))

      const res = await apiFetch(apiUrl('/api/outfits/generate'), { method: 'POST', body: form })

      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        throw new Error(data.detail || `Server error ${res.status}`)
      }

      const data = await res.json()
      setOutfits(data.outfits || [])

      // Track anonymous generation.
      if (!user) {
        const newCount = anonGenerationCount + 1
        setAnonGenerationCount(newCount)
        sessionStorage.setItem('anonGenCount', newCount.toString())
      }

      // Bump usage count on wardrobe items that were sent to the generator.
      if (user) {
        const usedWardrobeIds = clothingItems
          .map(i => i.wardrobeId)
          .filter(Boolean)
        wardrobe.recordUsage(usedWardrobeIds)
      }

      setStep(3)
    } catch (err) {
      setError(err.message || 'Something went wrong. Please try again.')
    } finally {
      setLoading(false)
    }
  }

  const clearFlowState = () => {
    setStep(0)
    setPersonImage(null)
    setClothingItems([])
    setCatalogItems([])
    setConstraints(DEFAULT_CONSTRAINTS)
    setOutfits([])
    setError(null)
  }

  const handleStartOver = () => {
    clearFlowState()
  }

  const handleGoHome = () => {
    clearFlowState()
    setStarted(false)
  }

  const handleLogout = () => {
    logout()
    setUserMenuOpen(false)
    handleGoHome()
  }

  return (
    <div className="app">
      <header className="app-header">
        <div className="header-inner">
          <button
            type="button"
            className="logo"
            onClick={handleGoHome}
            aria-label="Go to home"
          >
            <span className="logo-accent">Clothy</span>&nbsp;Buddy
          </button>

          <div className="header-auth">
            {user ? (
              <div className="user-menu">
                <button
                  type="button"
                  className="user-chip"
                  onClick={() => setUserMenuOpen(o => !o)}
                  aria-haspopup="menu"
                  aria-expanded={userMenuOpen}
                >
                  <span className="user-avatar" aria-hidden="true">
                    {user.username.charAt(0).toUpperCase()}
                  </span>
                  <span className="user-name">{user.username}</span>
                </button>
                {userMenuOpen && (
                  <div className="user-dropdown" role="menu">
                    <button type="button" role="menuitem" onClick={handleLogout}>
                      Log out
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <button
                type="button"
                className="btn btn-primary auth-trigger"
                onClick={() => setAuthOpen(true)}
              >
                Log in / Sign up
              </button>
            )}
          </div>
        </div>
      </header>

      <main className="app-main">
        {!started ? (
          <LandingHero onStart={() => setStarted(true)} />
        ) : (
          <div className="flow-wrap">
            <Stepper
              steps={STEPS}
              current={step}
              onStepClick={(i) => { if (i < step) setStep(i) }}
            />

            {(() => {
              const cabinetStep = step === 1 || step === 2
              const stepBody = (
                <>
                  {step === 0 && (
                    <Step1Person
                      personImage={personImage}
                      setPersonImage={setPersonImage}
                      user={user}
                      profiles={profiles}
                      onNext={goNext}
                    />
                  )}
                  {step === 1 && (
                    <Step2Closet
                      clothingItems={clothingItems}
                      setClothingItems={setClothingItems}
                      catalogItems={catalogItems}
                      setCatalogItems={setCatalogItems}
                      user={user}
                      wardrobe={wardrobe}
                      onBack={goBack}
                      onNext={goNext}
                    />
                  )}
                  {step === 2 && (
                    <Step3Constraints
                      constraints={constraints}
                      setConstraints={setConstraints}
                      onBack={goBack}
                      onGenerate={handleGenerate}
                      loading={loading}
                      error={error}
                    />
                  )}
                  {step === 3 && (
                    <Step4Results
                      outfits={outfits}
                      onReset={handleStartOver}
                    />
                  )}
                </>
              )

              if (!cabinetStep) {
                return <div className="step-card">{stepBody}</div>
              }

              return (
                <div className="step-card step-card--cabinet">
                  <span className="cabinet-knob cabinet-knob--left" aria-hidden="true" />
                  <span className="cabinet-knob cabinet-knob--right" aria-hidden="true" />
                  <div className="cabinet-inner">{stepBody}</div>
                </div>
              )
            })()}
          </div>
        )}
      </main>

      {authOpen && (
        <AuthModal
          onClose={() => setAuthOpen(false)}
          onLogin={login}
          onSignup={signup}
        />
      )}
    </div>
  )
}
