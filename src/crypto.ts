/*
 * Note encryption. A random 256-bit data key encrypts every note with AES-GCM.
 * The data key is never stored as-is: it is wrapped (AES-KW) by a key derived from the PIN
 * (PBKDF2-SHA256, 600k rounds) and, optionally, by a key from the phone's fingerprint
 * (WebAuthn PRF). A wrong PIN fails to unwrap, so no PIN hash is stored anywhere.
 */
export const b64 = (buf: ArrayBuffer | Uint8Array) => {
  const u = buf instanceof Uint8Array ? buf : new Uint8Array(buf)
  let s = ''
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000))
  return btoa(s)
}
export const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))
export const rand = (n: number) => crypto.getRandomValues(new Uint8Array(n))

export const PBKDF2_ROUNDS = 600_000

export async function pinKek(pin: string, salt: Uint8Array<ArrayBuffer>, rounds = PBKDF2_ROUNDS) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveKey'])
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: rounds }, base, { name: 'AES-KW', length: 256 }, false, ['wrapKey', 'unwrapKey'])
}

export async function secretKek(secret: ArrayBuffer | Uint8Array<ArrayBuffer>, salt: Uint8Array<ArrayBuffer>) {
  const base = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveKey'])
  return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt, info: new TextEncoder().encode('notes-bio') }, base, { name: 'AES-KW', length: 256 }, false, ['wrapKey', 'unwrapKey'])
}

export function newDataKey() {
  return crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt'])
}

export async function wrap(dk: CryptoKey, kek: CryptoKey) {
  return b64(await crypto.subtle.wrapKey('raw', dk, kek, 'AES-KW'))
}

/** Throws if the key-encryption key is wrong (AES-KW has a built-in integrity check). */
export function unwrap(wrapped: string, kek: CryptoKey) {
  return crypto.subtle.unwrapKey('raw', unb64(wrapped), kek, 'AES-KW', { name: 'AES-GCM' }, true, ['encrypt', 'decrypt'])
}

export interface Sealed { id: string; iv: string; ct: string }

export async function seal(id: string, value: unknown, dk: CryptoKey): Promise<Sealed> {
  const iv = rand(12)
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(id) }, dk, new TextEncoder().encode(JSON.stringify(value)))
  return { id, iv: b64(iv), ct: b64(ct) }
}

export async function open<T>(s: Sealed, dk: CryptoKey): Promise<T> {
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(s.iv), additionalData: new TextEncoder().encode(s.id) }, dk, unb64(s.ct))
  return JSON.parse(new TextDecoder().decode(pt))
}
