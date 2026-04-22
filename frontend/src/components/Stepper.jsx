const STEP_META = {
  'Your Photo': {
    description: 'Upload a photo of yourself for personalized fitting',
    icon: (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
        <path d="M4 8h3l2-2h6l2 2h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z" />
        <circle cx="12" cy="13" r="3.5" />
      </svg>
    ),
  },
  'Your Closet': {
    description: 'Pick from your saved wardrobe or add new pieces',
    icon: (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
        <path d="M12 3v3" />
        <path d="M9.5 5.5a2.5 2.5 0 1 1 2.5 2.5v1.5" />
        <path d="M3 18l9-9 9 9" />
        <path d="M3 18h18" />
      </svg>
    ),
  },
  'Style Settings': {
    description: 'Set your style, weather, occasion, and mood',
    icon: (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
        <line x1="4" y1="7" x2="20" y2="7" />
        <line x1="4" y1="12" x2="20" y2="12" />
        <line x1="4" y1="17" x2="20" y2="17" />
        <circle cx="9"  cy="7"  r="2" fill="currentColor" stroke="none" />
        <circle cx="15" cy="12" r="2" fill="currentColor" stroke="none" />
        <circle cx="7"  cy="17" r="2" fill="currentColor" stroke="none" />
      </svg>
    ),
  },
  'Outfits': {
    description: 'Get complete outfit suggestions instantly',
    icon: (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
        <path d="M12 3l1.6 4.4L18 9l-4.4 1.6L12 15l-1.6-4.4L6 9l4.4-1.6z" />
        <path d="M18 15l.9 2.1L21 18l-2.1.9L18 21l-.9-2.1L15 18l2.1-.9z" />
      </svg>
    ),
  },
}

const CheckIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <polyline points="5 12 10 17 19 7" />
  </svg>
)

export default function Stepper({ steps, current, onStepClick }) {
  return (
    <nav className="stepper-cards" aria-label="Progress">
      {steps.map((label, i) => {
        const isDone   = i < current
        const isActive = i === current
        const state    = isDone ? 'done' : isActive ? 'active' : 'upcoming'
        const canNavigate = typeof onStepClick === 'function' && isDone
        const meta = STEP_META[label] || { description: '', icon: null }

        const content = (
          <>
            <span className={`step-badge ${state}`} aria-hidden="true">
              {isDone ? <CheckIcon /> : String(i + 1).padStart(2, '0')}
            </span>
            <span className="step-icon-wrap" aria-hidden="true">{meta.icon}</span>
            <h3 className="step-card-title">{label}</h3>
            <p className="step-card-desc">{meta.description}</p>
          </>
        )

        const commonProps = {
          className: `step-card-item ${state} ${canNavigate ? 'clickable' : ''}`.trim(),
          style: { '--stagger-delay': `${i * 0.12}s` },
          'aria-current': isActive ? 'step' : undefined,
        }

        return canNavigate ? (
          <button
            key={i}
            type="button"
            onClick={() => onStepClick(i)}
            aria-label={`Revisit step ${i + 1}: ${label}`}
            {...commonProps}
          >
            {content}
          </button>
        ) : (
          <div key={i} {...commonProps}>{content}</div>
        )
      })}
    </nav>
  )
}
