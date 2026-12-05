export const NOTE_COLORS = ['none', 'sand', 'peach', 'rose', 'lilac', 'sky', 'mint', 'lemon'] as const
export type NoteColor = (typeof NOTE_COLORS)[number]

export const ACCENTS = {
  sunflower: '#ffc83d',
  coral: '#ff7a59',
  mint: '#36d399',
  sky: '#4db5ff',
  lilac: '#a98bff',
  rose: '#ff6b9a',
} as const
export type Accent = keyof typeof ACCENTS

export type AttachmentKind = 'image' | 'drawing' | 'audio' | 'file'

export interface Attachment {
  id: string
  kind: AttachmentKind
  name: string
  mime: string
  size: number
  createdAt: number
  /** Seconds, for voice recordings. */
  duration?: number
}

export interface Note {
  id: string
  title: string
  body: string
  tags: string[]
  pinned: boolean
  archived?: boolean
  folder?: string | null
  attachments?: Attachment[]
  color?: NoteColor
  remindAt?: number | null
  reminded?: boolean
  createdAt: number
  updatedAt: number
  deletedAt: number | null
}

export type SortKey = 'updated' | 'created' | 'title'
export type Theme = 'system' | 'light' | 'dark'
export type View = 'grid' | 'list'
