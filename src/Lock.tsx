import { useEffect, useRef, useState } from 'react'

import * as db from './db'
import { PBKDF2_ROUNDS, b64, newDataKey, pinKek, rand, secretKek, unb64, unwrap, wrap } from './crypto'

/*
 * App lock with real encryption: notes are stored encrypted, and only the PIN (or the
 * fingerprint, where the phone supports it) can unlock the key. See crypto.ts.
 */

export interface LockConfig {
  v: 2
  pinLen: number
  salt: string
  rounds: number
  wrapPin: string
  credId: string | null
  bioSalt: string | null
  wrapBio: string | null
  after: number // seconds in background before locking again
  fails: number
  lockUntil: number
}

/** Version 1 (before encryption): only a PIN hash. Upgraded on the next unlock. */
interface LegacyLock { pinHash: string; salt: string; credId: string | null; after: number }

const KEY = 'notes.lock'

export function readLock(): LockConfig | LegacyLock | null {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? 'null')
    return v && (v.v === 2 || v.pinHash) ? v : null
  } catch {
    return null
  }
}

export function writeLock(c: LockConfig | null) {
  if (c) localStorage.setItem(KEY, JSON.stringify(c))
  else localStorage.removeItem(KEY)
}

const isLegacy = (c: LockConfig | LegacyLock): c is LegacyLock => !('v' in c)

/** Turns the lock on: new data key, wrapped by the PIN, and every note re-written encrypted. */
export async function enableLock(pin: string, after = 0): Promise<{ cfg: LockConfig; key: CryptoKey }> {
  const key = await newDataKey()
  const salt = rand(16)
  const cfg: LockConfig = { v: 2, pinLen: pin.length, salt: b64(salt), rounds: PBKDF2_ROUNDS, wrapPin: await wrap(key, await pinKek(pin, salt)), credId: null, bioSalt: null, wrapBio: null, after, fails: 0, lockUntil: 0 }
  await db.rewriteAll(db.getDataKey(), key)
  writeLock(cfg)
  return { cfg, key }
}

export async function changePin(cfg: LockConfig, key: CryptoKey, pin: string): Promise<LockConfig> {
  const salt = rand(16)
  const next = { ...cfg, pinLen: pin.length, salt: b64(salt), rounds: PBKDF2_ROUNDS, wrapPin: await wrap(key, await pinKek(pin, salt)) }
  writeLock(next)
  return next
}

/** Turns the lock off: decrypts every note back to plain storage. */
export async function disableLock(key: CryptoKey) {
  await db.rewriteAll(key, null)
  writeLock(null)
}

async function unlockWithPin(cfg: LockConfig, pin: string) {
  return unwrap(cfg.wrapPin, await pinKek(pin, unb64(cfg.salt), cfg.rounds))
}

async function legacyHash(pin: string, salt: string) {
  return b64(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(salt + ':' + pin)))
}

/* ---------- fingerprint (WebAuthn with the PRF extension) ---------- */

export async function biometricsAvailable() {
  try {
    return !!window.PublicKeyCredential && (await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable())
  } catch {
    return false
  }
}

type PrfResults = { prf?: { enabled?: boolean; results?: { first?: ArrayBuffer } } }

async function prfSecret(credId: string, salt: Uint8Array<ArrayBuffer>) {
  const res = (await navigator.credentials.get({
    publicKey: {
      challenge: rand(32),
      allowCredentials: [{ type: 'public-key', id: unb64(credId), transports: ['internal', 'hybrid'] }],
      userVerification: 'required',
      timeout: 60000,
      extensions: { prf: { eval: { first: salt } } } as AuthenticationExtensionsClientInputs,
    },
  })) as PublicKeyCredential | null
  const first = (res?.getClientExtensionResults() as PrfResults)?.prf?.results?.first
  if (!first) throw new Error('no-prf')
  return first
}

/** Adds fingerprint unlock. Throws 'no-prf' when this phone can't derive a key from the fingerprint. */
export async function enrollBiometric(cfg: LockConfig, key: CryptoKey): Promise<LockConfig> {
  const cred = (await navigator.credentials.create({
    publicKey: {
      challenge: rand(32),
      rp: { name: 'Notes' },
      user: { id: rand(16), name: 'notes', displayName: 'Notes' },
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
      authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'preferred' },
      timeout: 60000,
      extensions: { prf: {} } as AuthenticationExtensionsClientInputs,
    },
  })) as PublicKeyCredential | null
  if (!cred) throw new Error('cancelled')
  if (!(cred.getClientExtensionResults() as PrfResults)?.prf?.enabled) throw new Error('no-prf')
  const credId = b64(cred.rawId)
  const salt = rand(32)
  const secret = await prfSecret(credId, salt)
  const next = { ...cfg, credId, bioSalt: b64(salt), wrapBio: await wrap(key, await secretKek(secret, salt)) }
  writeLock(next)
  return next
}

async function unlockWithBio(cfg: LockConfig) {
  if (!cfg.credId || !cfg.bioSalt || !cfg.wrapBio) throw new Error('no-bio')
  const salt = unb64(cfg.bioSalt)
  return unwrap(cfg.wrapBio, await secretKek(await prfSecret(cfg.credId, salt), salt))
}

/* ---------- PIN pad ---------- */

export function PinPad({ length = 6, onDone, error, disabled }: { length?: number; onDone: (pin: string) => void; error?: number; disabled?: boolean }) {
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
    if (disabled || pin.length >= length) return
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
    <div className={'pinpad' + (disabled ? ' disabled' : '')}>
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

const waitFor = (fails: number) => (fails < 5 ? 0 : Math.min(600, 30 * 2 ** (fails - 5)))

export function LockScreen({ config, onUnlock, onErase }: { config: LockConfig | LegacyLock; onUnlock: (key: CryptoKey | null, cfg: LockConfig) => void; onErase: () => void }) {
  const [err, setErr] = useState(0)
  const [busy, setBusy] = useState(false)
  const [forgot, setForgot] = useState(false)
  const [now, setNow] = useState(Date.now())
  const cfgRef = useRef(config)
  const tried = useRef(false)
  const legacy = isLegacy(config)
  const hasBio = !legacy && !!config.wrapBio
  const until = legacy ? 0 : (cfgRef.current as LockConfig).lockUntil
  const waiting = until > now

  useEffect(() => {
    if (!waiting) return
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [waiting])

  const bio = async () => {
    if (legacy || !hasBio) return
    try {
      const key = await unlockWithBio(config)
      onUnlock(key, config)
    } catch {
      /* cancelled; PIN still works */
    }
  }

  useEffect(() => {
    if (!tried.current && hasBio) {
      tried.current = true
      bio()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const tryPin = async (pin: string) => {
    if (waiting || busy) return
    setBusy(true)
    try {
      const c = cfgRef.current
      if (isLegacy(c)) {
        if ((await legacyHash(pin, c.salt)) !== c.pinHash) throw new Error('wrong')
        const up = await enableLock(pin, c.after) // upgrade: encrypt everything now
        onUnlock(up.key, up.cfg)
        return
      }
      const key = await unlockWithPin(c, pin)
      const ok = { ...c, fails: 0, lockUntil: 0 }
      writeLock(ok)
      onUnlock(key, ok)
    } catch {
      const c = cfgRef.current
      if (!isLegacy(c)) {
        const fails = c.fails + 1
        const next = { ...c, fails, lockUntil: Date.now() + waitFor(fails) * 1000 }
        cfgRef.current = next
        writeLock(next)
        setNow(Date.now())
      }
      setErr((e) => e + 1)
    } finally {
      setBusy(false)
    }
  }

  const pinLen = legacy ? 4 : config.pinLen
  const secs = Math.ceil((until - now) / 1000)

  return (
    <div className="lock">
      <div className="lock-top">
        <div className="lock-logo"><svg viewBox="0 0 24 24" width="30" height="30" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><rect x="5" y="11" width="14" height="10" rx="2.5" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></svg></div>
        <h2>Notes is locked</h2>
        <p>{waiting ? `Too many tries. Try again in ${secs >= 60 ? Math.ceil(secs / 60) + ' min' : secs + ' s'}` : busy ? 'Unlocking…' : `Enter your ${pinLen}-digit PIN${hasBio ? ' or use your fingerprint' : ''}`}</p>
      </div>
      <PinPad length={pinLen} onDone={tryPin} error={err} disabled={waiting || busy} />
      <div className="lock-foot">
        {hasBio && <button className="lock-link strong" onClick={bio}>Use fingerprint</button>}
        <button className="lock-link" onClick={() => setForgot(true)}>Forgot PIN?</button>
      </div>
      {forgot && (
        <div className="sheet-wrap" onClick={() => setForgot(false)}>
          <div className="sheet" onClick={(e) => e.stopPropagation()}>
            <div className="grabber" />
            <div className="sheet-title">Forgot your PIN?</div>
            <p className="sheet-info">Your notes are encrypted with your PIN, so nobody (including me) can open them without it. The only way back in is to erase every note on this phone and start fresh. If you exported a backup, you can import it afterwards.</p>
            <button className="btn danger block" onClick={onErase}>Erase all notes</button>
            <button className="btn ghost block" onClick={() => setForgot(false)}>Keep trying</button>
          </div>
        </div>
      )}
    </div>
  )
}
