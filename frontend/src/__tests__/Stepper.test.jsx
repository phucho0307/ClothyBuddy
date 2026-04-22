import { render, screen } from '@testing-library/react'
import { describe, it, expect } from 'vitest'
import Stepper from '../components/Stepper'

const STEPS = ['Your Photo', 'Your Closet', 'Style Settings', 'Outfits']

describe('Stepper', () => {
  it('renders all step labels', () => {
    render(<Stepper steps={STEPS} current={0} />)
    STEPS.forEach(label => expect(screen.getByText(label)).toBeInTheDocument())
  })

  it('shows padded step numbers for future steps', () => {
    render(<Stepper steps={STEPS} current={0} />)
    expect(screen.getByText('02')).toBeInTheDocument()
    expect(screen.getByText('03')).toBeInTheDocument()
    expect(screen.getByText('04')).toBeInTheDocument()
  })

  it('marks current step with aria-current="step"', () => {
    render(<Stepper steps={STEPS} current={1} />)
    const current = screen.getByRole('navigation').querySelector('[aria-current="step"]')
    expect(current).toBeInTheDocument()
    expect(current).toHaveTextContent('02')
  })

  it('shows checkmark badge for completed steps', () => {
    render(<Stepper steps={STEPS} current={2} />)
    const badges = screen
      .getByRole('navigation')
      .querySelectorAll('.step-badge.done')
    expect(badges).toHaveLength(2)
    badges.forEach(b => expect(b.querySelector('svg')).toBeInTheDocument())
  })

  it('has no done badges on first step', () => {
    render(<Stepper steps={STEPS} current={0} />)
    const doneBadges = screen
      .getByRole('navigation')
      .querySelectorAll('.step-badge.done')
    expect(doneBadges).toHaveLength(0)
  })

  it('all prior steps show done badge on last step', () => {
    render(<Stepper steps={STEPS} current={STEPS.length - 1} />)
    const doneBadges = screen
      .getByRole('navigation')
      .querySelectorAll('.step-badge.done')
    expect(doneBadges).toHaveLength(STEPS.length - 1)
  })

  it('has accessible nav landmark', () => {
    render(<Stepper steps={STEPS} current={0} />)
    expect(screen.getByRole('navigation')).toBeInTheDocument()
  })
})
