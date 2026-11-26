import { openDB, type IDBPDatabase } from 'idb'
import type { Note } from './types'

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

export async function getAll(): Promise<Note[]> {
  return (await db()).getAll('notes')
}

export async function put(note: Note) {
  await (await db()).put('notes', note)
}

export async function remove(id: string) {
  await (await db()).delete('notes', id)
}

export async function putMany(notes: Note[]) {
  const tx = (await db()).transaction('notes', 'readwrite')
  await Promise.all([...notes.map((n) => tx.store.put(n)), tx.done])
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
