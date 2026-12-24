// One red top, three outfits: the whole idea without reading a word.
const TEE = 'M30 20 42 26H58L70 20 90 42 80 56 71 48V96H29V48L20 56 10 42Z'
const TROUSERS = 'M31 98H69L74 186H56L50 122 44 186H26Z'
const SKIRT = 'M32 98H68L88 158H12Z'
const SHOES = 'M27 189H43V206H20V201L27 198ZM57 189H73V198L80 201V206H57Z'
const BOOTS = 'M32 161H46V206H24V200L32 196ZM54 161H68V196L76 200V206H54Z'
const COAT = 'M29 16 43 25 37 152H17L20 66 16 104 3 102 9 40ZM71 16 57 25 63 152H83L80 66 84 104 97 102 91 40Z'

export function Pieces() {
  return (
    <div className="art small" aria-hidden="true">
      <svg viewBox="0 14 100 88"><path d={TEE} className="same" /></svg>
      <svg viewBox="0 94 100 96"><path d={TROUSERS} /></svg>
      <svg viewBox="0 150 100 62"><path d={BOOTS} /></svg>
    </div>
  )
}

export default function Banner() {
  return (
    <div className="banner">
      <h1>
        <span>Same wardrobe.</span> <span>Different styles.</span> <span className="red">Your own fashion.</span>
      </h1>
      <div className="art" aria-hidden="true">
        <svg viewBox="0 10 100 200"><path d={TEE} className="same" /><path d={TROUSERS} /><path d={SHOES} className="mid" /></svg>
        <svg viewBox="0 10 100 200"><path d={TEE} className="same" /><path d={SKIRT} className="mid" /><path d={BOOTS} /></svg>
        <svg viewBox="0 10 100 200"><path d={TEE} className="same" /><path d={TROUSERS} className="mid" /><path d={COAT} /><path d={SHOES} /></svg>
      </div>
    </div>
  )
}
