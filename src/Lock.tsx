import { useEffect, useRef, useState } from 'react'

/*
 * App lock. The PIN is stored only as a salted SHA-256 hash. Fingerprint uses the phone's
 * screen-lock biometrics through WebAuthn. This keeps other people out of the app; it does
 * not encrypt the notes stored on the phone.
 */

export interface LockConfig {
  pinHash: string
  salt: string
  credId: string | null
  after: number // seconds in background before locking again
}

const KEY = 'notes.lock'

export function readLock(): LockConfig | null {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? 'null')
    return v && v.pinHash ? v : null
  } catch {
    return null
  }
}

export function writeLock(c: LockConfig | null) {
  if (c) localStorage.setItem(KEY, JSON.stringify(c))
  else localStorage.removeItem(KEY)
}

const b64 = (buf: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(buf instanceof Uint8Array ? buf : new Uint8Array(buf))))
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))
const rand = (n: number) => crypto.getRandomValues(new Uint8Array(n))

export async function hashPin(pin: string, salt: string) {
  return b64(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(salt + ':' + pin)))
}

export async function makeLock(pin: string, prev?: LockConfig | null): Promise<LockConfig> {
  const salt = b64(rand(16))
  return { pinHash: await hashPin(pin, salt), salt, credId: prev?.credId ?? null, after: prev?.after ?? 0 }
}

export async function biometricsAvailable() {
  try {
    return !!window.PublicKeyCredential && (await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable())
  } catch {
    return false
  }
}

export async function enrollBiometric(): Promise<string> {
  const cred = (await navigator.credentials.create({
    publicKey: {
      challenge: rand(32),
      rp: { name: 'Notes' },
      user: { id: rand(16), name: 'notes', displayName: 'Notes' },
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
      authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'discouraged' },
      timeout: 60000,
    },
  })) as PublicKeyCredential | null
  if (!cred) throw new Error('Fingerprint setup was cancelled')
  return b64(cred.rawId)
}

export async function verifyBiometric(credId: string) {
  const res = await navigator.credentials.get({
    publicKey: {
      challenge: rand(32),
      allowCredentials: [{ type: 'public-key', id: unb64(credId), transports: ['internal'] }],
      userVerification: 'required',
      timeout: 60000,
    },
  })
  return !!res
}

/* ---------- PIN pad ---------- */

export function PinPad({ length = 4, onDone, error }: { length?: number; onDone: (pin: string) => void; error?: number }) {
  const [pin, setPin] = useState('')
  const [shake, setShake] = useState(false)
  useEffect(() => {
    if (!error) return
    setShake(true)
    setPin('')
    navigator.vibrate?.([30, 40, 30])
    const t = setTimeout(() => setShake(false), 400)
    return () => clearTimeout(t)
  }, [error])

  const press = (d: string) => {
    if (pin.length >= length) return
    const next = pin + d
    setPin(next)
    if (next.length === length) setTimeout(() => { onDone(next); setPin('') }, 120)
  }

  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (/^\d$/.test(e.key)) press(e.key)
      else if (e.key === 'Backspace') setPin((p) => p.slice(0, -1))
    }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  })

  return (
    <div className="pinpad">
      <div className={'pin-dots' + (shake ? ' shake' : '')} aria-label={`${pin.length} of ${length} digits entered`}>
        {Array.from({ length }, (_, i) => <span key={i} className={i < pin.length ? 'on' : ''} />)}
      </div>
      <div className="keys">
        {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => (
          <button key={d} onClick={() => press(d)}>{d}</button>
        ))}
        <span />
        <button onClick={() => press('0')}>0</button>
        <button className="key-del" onClick={() => setPin((p) => p.slice(0, -1))} aria-label="Delete digit">⌫</button>
      </div>
    </div>
  )
}

/* ---------- Lock screen ---------- */

export function LockScreen({ config, onUnlock, onErase }: { config: LockConfig; onUnlock: () => void; onErase: () => void }) {
  const [err, setErr] = useState(0)
  const [forgot, setForgot] = useState(false)
  const tried = useRef(false)

  const bio = async () => {
    if (!config.credId) return
    try {
      if (await verifyBiometric(config.credId)) onUnlock()
    } catch {
      /* cancelled; PIN still works */
    }
  }

  useEffect(() => {
    if (!tried.current && config.credId) {
      tried.current = true
      bio()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return (
    <div className="lock">
      <div className="lock-top">
        <div className="lock-logo"><svg viewBox="0 0 24 24" width="30" height="30" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><rect x="5" y="11" width="14" height="10" rx="2.5" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></svg></div>
        <h2>Notes is locked</h2>
        <p>Enter your PIN{config.credId ? ' or use your fingerprint' : ''}</p>
      </div>
      <PinPad onDone={async (pin) => { if ((await hashPin(pin, config.salt)) === config.pinHash) onUnlock(); else setErr((e) => e + 1) }} error={err} />
      <div className="lock-foot">
        {config.credId && <button className="lock-link strong" onClick={bio}>Use fingerprint</button>}
        <button className="lock-link" onClick={() => setForgot(true)}>Forgot PIN?</button>
      </div>
      {forgot && (
        <div className="sheet-wrap" onClick={() => setForgot(false)}>
          <div className="sheet" onClick={(e) => e.stopPropagation()}>
            <div className="grabber" />
            <div className="sheet-title">Forgot your PIN?</div>
            <p className="sheet-info">Without the PIN, the only way back in is to erase every note on this phone and start fresh. If you exported a backup, you can import it afterwards.</p>
            <button className="btn danger block" onClick={onErase}>Erase all notes</button>
            <button className="btn ghost block" onClick={() => setForgot(false)}>Keep trying</button>
          </div>
        </div>
      )}
    </div>
  )
}
