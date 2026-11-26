export interface Note {
  id: string
  title: string
  body: string
  tags: string[]
  pinned: boolean
  createdAt: number
  updatedAt: number
  deletedAt: number | null
}

export type SortKey = 'updated' | 'created' | 'title'
export type Theme = 'system' | 'light' | 'dark'
