import { openDB, type IDBPDatabase } from 'idb'
import type { Note } from './types'
import { open, seal, type Sealed } from './crypto'

const TRASH_DAYS = 30
let dbp: Promise<IDBPDatabase> | null = null

function db() {
  if (!dbp) {
    dbp = openDB('notes-app', 1, {
      upgrade(d) {
        d.createObjectStore('notes', { keyPath: 'id' })
      },
    })
  }
  return dbp
}

let dataKey: CryptoKey | null = null

/** Set while the app is unlocked with encryption on; null otherwise. */
export function setDataKey(k: CryptoKey | null) {
  dataKey = k
}
export function getDataKey() {
  return dataKey
}

const isSealed = (r: unknown): r is Sealed => !!r && typeof (r as Sealed).ct === 'string'

export async function getAll(): Promise<Note[]> {
  const rows = await (await db()).getAll('notes')
  const key = dataKey
  const out: Note[] = []
  for (const r of rows) {
    if (!isSealed(r)) out.push(r as Note)
    else if (key) out.push(await open<Note>(r, key))
    else throw new Error('Notes are locked')
  }
  return out
}

async function toRow(n: Note, key: CryptoKey | null) {
  return key ? seal(n.id, n, key) : n
}

export async function put(note: Note) {
  const key = dataKey // captured now, so a save that finishes after locking still encrypts
  const row = await toRow(note, key)
  await (await db()).put('notes', row)
}

export async function remove(id: string) {
  await (await db()).delete('notes', id)
}

export async function putMany(notes: Note[], key: CryptoKey | null = dataKey) {
  const rows = await Promise.all(notes.map((n) => toRow(n, key)))
  const tx = (await db()).transaction('notes', 'readwrite')
  await Promise.all([...rows.map((r) => tx.store.put(r)), tx.done])
}

/** Rewrites every stored note with the given key (null = store as plain text). */
export async function rewriteAll(from: CryptoKey | null, to: CryptoKey | null) {
  const prev = dataKey
  dataKey = from
  try {
    const all = await getAll()
    await putMany(all, to)
  } finally {
    dataKey = prev
  }
}

export async function eraseAll() {
  ;(await db()).close()
  dbp = null
  await new Promise((r) => { const q = indexedDB.deleteDatabase('notes-app'); q.onsuccess = q.onerror = q.onblocked = r })
}

/** Permanently removes notes that have been in the trash longer than 30 days. */
export async function purgeOldTrash() {
  const cutoff = Date.now() - TRASH_DAYS * 86400000
  const all = await getAll()
  const old = all.filter((n) => n.deletedAt && n.deletedAt < cutoff)
  for (const n of old) await remove(n.id)
  return old.length
}

export function newId() {
  return crypto.randomUUID?.() ?? Date.now().toString(36) + Math.random().toString(36).slice(2)
}

export function daysLeft(n: Note) {
  if (!n.deletedAt) return TRASH_DAYS
  return Math.max(0, Math.ceil(TRASH_DAYS - (Date.now() - n.deletedAt) / 86400000))
}

/** Validates and normalises notes from an imported backup file. */
export function parseBackup(text: string): Note[] {
  const data = JSON.parse(text)
  const list = Array.isArray(data) ? data : data?.notes
  if (!Array.isArray(list)) throw new Error('This file is not a notes backup.')
  return list
    .filter((n: any) => n && typeof n.id === 'string')
    .map((n: any) => ({
      id: n.id,
      title: String(n.title ?? ''),
      body: String(n.body ?? ''),
      tags: Array.isArray(n.tags) ? n.tags.map(String) : [],
      pinned: !!n.pinned,
      color: typeof n.color === 'string' ? n.color : 'none',
      remindAt: Number(n.remindAt) || null,
      reminded: !!n.reminded,
      createdAt: Number(n.createdAt) || Date.now(),
      updatedAt: Number(n.updatedAt) || Date.now(),
      deletedAt: n.deletedAt ? Number(n.deletedAt) : null,
    }))
}
