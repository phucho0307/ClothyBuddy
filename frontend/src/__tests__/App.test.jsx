import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import App from '../App'

const BASE64_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

function makeFetchSuccess() {
  // URL-aware: /api/auth/me returns 401 (stay in guest flow); generate succeeds.
  return vi.fn((url) => {
    if (typeof url === 'string' && url.includes('/api/auth/me')) {
      return Promise.resolve({ ok: false, status: 401, json: () => Promise.resolve({}) })
    }
    return Promise.resolve({
      ok: true,
      json: () =>
        Promise.resolve({
          outfits: [1, 2, 3].map(i => ({
            index: i,
            name: `Outfit ${i}`,
            items_used: ['Item 1'],
            styling_notes: 'tip',
            image_data: BASE64_PNG,
            image_mime: 'image/png',
            has_image: true,
            caption: `Outfit ${i}`,
            error: null,
          })),
          count: 3,
        }),
    })
  })
}

function makeImageFile(name = 'photo.jpg') {
  return new File(['data'], name, { type: 'image/jpeg' })
}

// Helper: get the step heading (h2), not stepper label
const stepHeading = (name) => screen.getByRole('heading', { name, level: 2 })

// Helper: enter the flow by clicking the landing CTA
async function enterFlow() {
  await userEvent.click(screen.getByRole('button', { name: /try it now/i }))
}

describe('App — step navigation', () => {
  it('renders on step 1 initially', async () => {
    render(<App />)
    await enterFlow()
    expect(stepHeading('Your Photo')).toBeInTheDocument()
  })

  it('cannot advance past step 1 without an image', async () => {
    render(<App />)
    await enterFlow()
    const nextBtn = screen.getByRole('button', { name: /next/i })
    expect(nextBtn).toBeDisabled()
  })

  it('advances to step 2 after uploading person photo', async () => {
    render(<App />)
    await enterFlow()
    const input = document.querySelector('input[type="file"]')
    await userEvent.upload(input, makeImageFile())
    await userEvent.click(screen.getByRole('button', { name: /next/i }))
    expect(stepHeading('Your Closet')).toBeInTheDocument()
  })

  it('goes back from step 2 to step 1', async () => {
    render(<App />)
    await enterFlow()
    const input = document.querySelector('input[type="file"]')
    await userEvent.upload(input, makeImageFile())
    await userEvent.click(screen.getByRole('button', { name: /next/i }))

    await userEvent.click(screen.getByRole('button', { name: /back/i }))
    expect(stepHeading('Your Photo')).toBeInTheDocument()
  })

  it('advances to step 3 from step 2', async () => {
    render(<App />)
    await enterFlow()

    // Step 1
    const input1 = document.querySelector('input[type="file"]')
    await userEvent.upload(input1, makeImageFile())
    await userEvent.click(screen.getByRole('button', { name: /next/i }))

    // Step 2 — add clothing
    const inputs = document.querySelectorAll('input[type="file"]')
    const fileInput = Array.from(inputs).find(i => !i.hasAttribute('webkitdirectory'))
    await userEvent.upload(fileInput, makeImageFile('shirt.jpg'))
    await userEvent.click(screen.getByRole('button', { name: /next/i }))

    expect(stepHeading('Style Settings')).toBeInTheDocument()
  })
})

describe('App — generate flow', () => {
  let originalFetch

  beforeEach(() => {
    originalFetch = global.fetch
    sessionStorage.clear()
    localStorage.clear()
  })

  afterEach(() => {
    global.fetch = originalFetch
  })

  async function navigateToStep3() {
    render(<App />)
    await enterFlow()

    const input1 = document.querySelector('input[type="file"]')
    await userEvent.upload(input1, makeImageFile())
    await userEvent.click(screen.getByRole('button', { name: /next/i }))

    const inputs = document.querySelectorAll('input[type="file"]')
    const fileInput = Array.from(inputs).find(i => !i.hasAttribute('webkitdirectory'))
    await userEvent.upload(fileInput, makeImageFile('shirt.jpg'))
    await userEvent.click(screen.getByRole('button', { name: /next/i }))
  }

  it('reaches step 4 on successful API response', async () => {
    global.fetch = makeFetchSuccess()
    await navigateToStep3()

    await userEvent.click(screen.getByRole('button', { name: /generate outfits/i }))

    await waitFor(() => {
      expect(screen.getByText(/your 3 outfit ideas/i)).toBeInTheDocument()
    })
  })

  it('shows error banner when API returns non-ok', async () => {
    global.fetch = vi.fn(() =>
      Promise.resolve({
        ok: false,
        status: 500,
        json: () => Promise.resolve({ detail: 'Internal server error' }),
      })
    )
    await navigateToStep3()

    await userEvent.click(screen.getByRole('button', { name: /generate outfits/i }))

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/internal server error/i)
    })
  })

  it('shows error banner on network failure', async () => {
    global.fetch = vi.fn(() => Promise.reject(new Error('Network down')))
    await navigateToStep3()

    await userEvent.click(screen.getByRole('button', { name: /generate outfits/i }))

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/network down/i)
    })
  })

  it('Start Over returns to step 1', async () => {
    global.fetch = makeFetchSuccess()
    await navigateToStep3()

    await userEvent.click(screen.getByRole('button', { name: /generate outfits/i }))
    await waitFor(() => screen.getByText(/your 3 outfit ideas/i))

    await userEvent.click(screen.getByRole('button', { name: /start over/i }))

    expect(screen.getByRole('heading', { name: 'Your Photo', level: 2 })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /next/i })).toBeDisabled()
  })
})

describe('App — layout', () => {
  it('renders site header with brand name', () => {
    render(<App />)
    expect(screen.getByText('Clothy')).toBeInTheDocument()
    expect(screen.getByText(/^Buddy$/)).toBeInTheDocument()
  })

  it('stepper shows 4 steps', async () => {
    render(<App />)
    await enterFlow()
    const nav = screen.getByRole('navigation', { name: /progress/i })
    expect(nav).toBeInTheDocument()
    // Stepper labels are inside the nav
    expect(nav.textContent).toContain('Your Photo')
    expect(nav.textContent).toContain('Your Closet')
    expect(nav.textContent).toContain('Style Settings')
    expect(nav.textContent).toContain('Outfits')
  })
})
