import { openDB, type IDBPDatabase } from 'idb'
import type { Note } from './types'
import { open, seal, rand, type Sealed } from './crypto'

const TRASH_DAYS = 30
let dbp: Promise<IDBPDatabase> | null = null

function db() {
  if (!dbp) {
    dbp = openDB('notes-app', 2, {
      upgrade(d) {
        if (!d.objectStoreNames.contains('notes')) d.createObjectStore('notes', { keyPath: 'id' })
        // Photos, drawings and voice recordings, kept apart from the note text.
        if (!d.objectStoreNames.contains('files')) d.createObjectStore('files', { keyPath: 'id' })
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
  const d = await db()
  const row = await d.get('notes', id)
  let ids: string[] = []
  if (row) {
    try {
      const n = isSealed(row) ? (dataKey ? await open<Note>(row, dataKey) : null) : (row as Note)
      ids = n?.attachments?.map((a) => a.id) ?? []
    } catch { /* ignore */ }
  }
  await d.delete('notes', id)
  for (const f of ids) await d.delete('files', f)
}

/* ---------- attachment files (encrypted like notes when the lock is on) ---------- */

interface FileRow { id: string; mime: string; data?: ArrayBuffer; iv?: Uint8Array; enc?: ArrayBuffer }

async function fileRow(id: string, blob: Blob, key: CryptoKey | null): Promise<FileRow> {
  const buf = await blob.arrayBuffer()
  if (!key) return { id, mime: blob.type, data: buf }
  const iv = rand(12)
  const enc = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(id) }, key, buf)
  return { id, mime: blob.type, iv, enc }
}

async function rowBlob(r: FileRow, key: CryptoKey | null): Promise<Blob> {
  if (r.data) return new Blob([r.data], { type: r.mime })
  if (!key) throw new Error('Notes are locked')
  const buf = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: r.iv! as Uint8Array<ArrayBuffer>, additionalData: new TextEncoder().encode(r.id) }, key, r.enc!)
  return new Blob([buf], { type: r.mime })
}

export async function putFile(id: string, blob: Blob) {
  const row = await fileRow(id, blob, dataKey)
  await (await db()).put('files', row)
}

export async function getFile(id: string): Promise<Blob | null> {
  const r = (await (await db()).get('files', id)) as FileRow | undefined
  return r ? rowBlob(r, dataKey) : null
}

export async function removeFile(id: string) {
  await (await db()).delete('files', id)
}

export async function allFileIds(): Promise<string[]> {
  return (await (await db()).getAllKeys('files')) as string[]
}

/** Deletes stored files that no note points to any more. */
export async function cleanOrphanFiles(notes: Note[]) {
  const used = new Set(notes.flatMap((n) => n.attachments?.map((a) => a.id) ?? []))
  for (const id of await allFileIds()) if (!used.has(id)) await removeFile(id)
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
    const d = await db()
    for (const id of (await d.getAllKeys('files')) as string[]) {
      const r = (await d.get('files', id)) as FileRow
      await d.put('files', await fileRow(id, await rowBlob(r, from), to))
    }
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
      archived: !!n.archived,
      folder: typeof n.folder === 'string' && n.folder ? n.folder : null,
      attachments: Array.isArray(n.attachments) ? n.attachments.filter((a: any) => a && typeof a.id === 'string') : [],
      color: typeof n.color === 'string' ? n.color : 'none',
      remindAt: Number(n.remindAt) || null,
      reminded: !!n.reminded,
      createdAt: Number(n.createdAt) || Date.now(),
      updatedAt: Number(n.updatedAt) || Date.now(),
      deletedAt: n.deletedAt ? Number(n.deletedAt) : null,
    }))
}
