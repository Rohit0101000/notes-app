import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import * as db from './db'
import { ACCENTS, NOTE_COLORS, type Accent, type Note, type NoteColor, type SortKey, type Theme, type View } from './types'
import { Rendered, checklistProgress, continueList, preview, toggleLine } from './markdown'
import {
  IconBack, IconCheck, IconCopy, IconGrid, IconPalette, IconRows, IconChecklist, IconDownload, IconList, IconMore, IconNotes, IconNumbered, IconPin,
  IconPlus, IconRestore, IconSearch, IconSettings, IconSort, IconTag, IconTrash, IconUpload, IconX,
} from './icons'

/* ---------- small helpers ---------- */

type Route = { name: 'home' } | { name: 'note'; id: string } | { name: 'trash' } | { name: 'settings' }

function parseHash(): Route {
  const h = location.hash.replace(/^#\/?/, '')
  if (h.startsWith('note/')) return { name: 'note', id: decodeURIComponent(h.slice(5)) }
  if (h === 'trash') return { name: 'trash' }
  if (h === 'settings') return { name: 'settings' }
  return { name: 'home' }
}

let pushed = 0
function go(path: string, replace = false) {
  if (replace) history.replaceState(null, '', '#/' + path)
  else {
    history.pushState(null, '', '#/' + path)
    pushed++
  }
  window.dispatchEvent(new HashChangeEvent('hashchange'))
}

function useRoute() {
  const [route, setRoute] = useState<Route>(parseHash)
  useEffect(() => {
    const on = () => setRoute(parseHash())
    const onPop = () => {
      pushed = Math.max(0, pushed - 1)
      on()
    }
    window.addEventListener('hashchange', on)
    window.addEventListener('popstate', onPop)
    return () => {
      window.removeEventListener('hashchange', on)
      window.removeEventListener('popstate', onPop)
    }
  }, [])
  return route
}

function useLocal<T>(key: string, initial: T) {
  const [v, setV] = useState<T>(() => {
    try {
      const s = localStorage.getItem(key)
      return s ? (JSON.parse(s) as T) : initial
    } catch {
      return initial
    }
  })
  useEffect(() => localStorage.setItem(key, JSON.stringify(v)), [key, v])
  return [v, setV] as const
}

function when(ts: number) {
  const d = new Date(ts)
  const now = new Date()
  const diff = (now.getTime() - ts) / 1000
  if (diff < 60) return 'Just now'
  if (diff < 3600) return `${Math.floor(diff / 60)} min ago`
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  const y = new Date(now)
  y.setDate(now.getDate() - 1)
  if (d.toDateString() === y.toDateString()) return 'Yesterday'
  return d.toLocaleDateString([], { day: 'numeric', month: 'short', year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric' })
}

const TAG_HUES = [250, 160, 20, 330, 200, 45, 290, 120]
function tagHue(tag: string) {
  let h = 0
  for (const c of tag) h = (h * 31 + c.charCodeAt(0)) >>> 0
  return TAG_HUES[h % TAG_HUES.length]
}

function Tag({ name, onRemove }: { name: string; onRemove?: () => void }) {
  return (
    <span className="tag" style={{ '--h': tagHue(name) } as React.CSSProperties}>
      #{name}
      {onRemove && (
        <button className="tag-x" onClick={onRemove} aria-label={`Remove ${name}`}>
          <IconX size={12} />
        </button>
      )}
    </span>
  )
}

/** Keeps a CSS variable with the on-screen keyboard height (iOS doesn't resize the layout). */
function useKeyboardInset() {
  useEffect(() => {
    const vv = window.visualViewport
    if (!vv) return
    const on = () => {
      const kb = Math.max(0, window.innerHeight - vv.height - vv.offsetTop)
      document.documentElement.style.setProperty('--kb', kb + 'px')
    }
    vv.addEventListener('resize', on)
    vv.addEventListener('scroll', on)
    on()
    return () => {
      vv.removeEventListener('resize', on)
      vv.removeEventListener('scroll', on)
    }
  }, [])
}

/* ---------- App ---------- */

type Toast = { msg: string; action?: { label: string; run: () => void } } | null

export default function App() {
  const route = useRoute()
  const [notes, setNotes] = useState<Note[] | null>(null)
  const [theme, setTheme] = useLocal<Theme>('notes.theme.v2', 'dark')
  const [sort, setSort] = useLocal<SortKey>('notes.sort', 'updated')
  const [accent, setAccent] = useLocal<Accent>('notes.accent', 'sunflower')
  const [view, setView] = useLocal<View>('notes.view', 'grid')
  const [toast, setToast] = useState<Toast>(null)
  const toastTimer = useRef<number>(undefined)
  useKeyboardInset()

  useEffect(() => {
    db.purgeOldTrash()
      .then(db.getAll)
      .then((all) => {
        setNotes(all)
        // Text shared from another app (Android share sheet) or the "New note" icon shortcut.
        const q = new URLSearchParams(location.search)
        const shared = [q.get('text'), q.get('url')].filter(Boolean).join('\n')
        if (['new', 'text', 'title', 'url'].some((k) => q.has(k))) {
          history.replaceState(null, '', location.pathname + '#/')
          const now = Date.now()
          const n: Note = { id: db.newId(), title: q.get('title') ?? '', body: shared, tags: [], pinned: false, color: 'none', createdAt: now, updatedAt: now, deletedAt: null }
          setNotes([...all, n])
          db.put(n)
          go('note/' + n.id + '?new')
        }
      })
  }, [])

  useEffect(() => {
    document.documentElement.style.setProperty('--accent', ACCENTS[accent] ?? ACCENTS.sunflower)
  }, [accent])

  useEffect(() => {
    const dark = theme === 'dark' || (theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches)
    document.documentElement.dataset.theme = dark ? 'dark' : 'light'
    document.querySelectorAll('meta[name=theme-color]').forEach((m) => m.setAttribute('content', dark ? '#0e0e10' : '#f7f5f0'))
  }, [theme])

  const showToast = useCallback((t: Toast) => {
    setToast(t)
    clearTimeout(toastTimer.current)
    toastTimer.current = window.setTimeout(() => setToast(null), 4000)
  }, [])

  const save = useCallback((n: Note) => {
    setNotes((prev) => {
      const list = prev ?? []
      const i = list.findIndex((x) => x.id === n.id)
      if (i === -1) return [...list, n]
      const copy = list.slice()
      copy[i] = n
      return copy
    })
    db.put(n)
  }, [])

  const destroy = useCallback((id: string) => {
    setNotes((prev) => (prev ?? []).filter((n) => n.id !== id))
    db.remove(id)
  }, [])

  const trash = useCallback(
    (n: Note) => {
      save({ ...n, deletedAt: Date.now(), pinned: false })
      showToast({ msg: 'Moved to trash', action: { label: 'Undo', run: () => save({ ...n }) } })
    },
    [save, showToast],
  )

  const create = () => {
    const now = Date.now()
    const n: Note = { id: db.newId(), title: '', body: '', tags: [], pinned: false, color: 'none', createdAt: now, updatedAt: now, deletedAt: null }
    save(n)
    go('note/' + n.id + '?new')
  }

  if (!notes) return <div className="app"><div className="loading" /></div>

  const active = notes.filter((n) => !n.deletedAt)
  const trashed = notes.filter((n) => n.deletedAt)
  const noteRouteId = route.name === 'note' ? route.id.split('?')[0] : null
  const current = noteRouteId ? notes.find((n) => n.id === noteRouteId) : undefined

  return (
    <div className="app">
      {route.name === 'note' && current ? (
        <Editor key={current.id} note={current} isNew={route.id.endsWith('?new')} save={save} destroy={destroy} trash={trash} allTags={allTags(active)} />
      ) : (
        <>
          <main className="screen">
            {route.name === 'trash' ? (
              <TrashScreen notes={trashed} save={save} destroy={destroy} showToast={showToast} />
            ) : route.name === 'settings' ? (
              <SettingsScreen accent={accent} setAccent={setAccent} theme={theme} setTheme={setTheme} sort={sort} setSort={setSort} notes={notes} setNotes={setNotes} showToast={showToast} />
            ) : (
              <Home notes={active} sort={sort} setSort={setSort} view={view} setView={setView} save={save} trash={trash} />
            )}
          </main>
          <div className="dock">
            <nav className="tabbar">
              <TabBtn active={route.name === 'home' || route.name === 'note'} onClick={() => go('', true)} icon={<IconNotes />} label="Notes" />
              <TabBtn active={route.name === 'trash'} onClick={() => go('trash', true)} icon={<IconTrash />} label="Trash" badge={trashed.length || undefined} />
              <TabBtn active={route.name === 'settings'} onClick={() => go('settings', true)} icon={<IconSettings />} label="Settings" />
            </nav>
            <button className="fab" onClick={create} aria-label="New note">
              <IconPlus size={28} />
            </button>
          </div>
        </>
      )}
      {toast && (
        <div className="toast" role="status">
          <span>{toast.msg}</span>
          {toast.action && (
            <button onClick={() => { toast.action!.run(); setToast(null) }}>{toast.action.label}</button>
          )}
        </div>
      )}
    </div>
  )
}

function allTags(notes: Note[]) {
  const m = new Map<string, number>()
  for (const n of notes) for (const t of n.tags) m.set(t, (m.get(t) ?? 0) + 1)
  return [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([t]) => t)
}

function TabBtn(p: { active: boolean; onClick: () => void; icon: React.ReactNode; label: string; badge?: number }) {
  return (
    <button className={'tab' + (p.active ? ' active' : '')} onClick={p.onClick} aria-label={p.label}>
      <span className="tab-icon">
        {p.icon}
        {p.badge ? <span className="badge">{p.badge > 99 ? '99+' : p.badge}</span> : null}
      </span>
      <span className="tab-label">{p.label}</span>
    </button>
  )
}

/* ---------- Home ---------- */

const SORT_LABEL: Record<SortKey, string> = { updated: 'Last edited', created: 'Date created', title: 'Title A–Z' }

const COLOR_LABEL: Record<NoteColor, string> = { none: 'Default', sand: 'Sand', peach: 'Peach', rose: 'Rose', lilac: 'Lilac', sky: 'Sky', mint: 'Mint', lemon: 'Lemon' }

function greeting() {
  const h = new Date().getHours()
  return h < 5 ? 'Up late' : h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'
}

function ColorPicker({ value, onPick }: { value: NoteColor; onPick: (c: NoteColor) => void }) {
  return (
    <div className="swatches" role="radiogroup" aria-label="Note colour">
      {NOTE_COLORS.map((c) => (
        <button key={c} role="radio" aria-checked={value === c} aria-label={COLOR_LABEL[c]} className={'swatch' + (value === c ? ' on' : '')} data-color={c} onClick={() => onPick(c)}>
          {value === c && <IconCheck size={16} />}
        </button>
      ))}
    </div>
  )
}

function Home({ notes, sort, setSort, view, setView, save, trash }: { notes: Note[]; sort: SortKey; setSort: (s: SortKey) => void; view: View; setView: (v: View) => void; save: (n: Note) => void; trash: (n: Note) => void }) {
  const [quick, setQuick] = useState<Note | null>(null)
  const [q, setQ] = useState('')
  const [tag, setTag] = useState<string | null>(null)
  const [sortOpen, setSortOpen] = useState(false)
  const tags = useMemo(() => allTags(notes), [notes])

  const filtered = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean)
    const list = notes.filter((n) => {
      if (tag && !n.tags.includes(tag)) return false
      if (!words.length) return true
      const hay = (n.title + '\n' + n.body + '\n' + n.tags.join(' ')).toLowerCase()
      return words.every((w) => hay.includes(w.replace(/^#/, '')))
    })
    const cmp: Record<SortKey, (a: Note, b: Note) => number> = {
      updated: (a, b) => b.updatedAt - a.updatedAt,
      created: (a, b) => b.createdAt - a.createdAt,
      title: (a, b) => (a.title || '￿').localeCompare(b.title || '￿'),
    }
    return list.sort(cmp[sort])
  }, [notes, q, tag, sort])

  const pinned = filtered.filter((n) => n.pinned)
  const others = filtered.filter((n) => !n.pinned)

  return (
    <>
      <header className="home-head">
        <div className="kicker">{greeting()} · {new Date().toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'short' })}</div>
        <div className="title-row">
          <h1>Notes<span className="count">{notes.length}</span></h1>
          <div className="head-actions">
            <button className="icon-btn soft" onClick={() => setView(view === 'grid' ? 'list' : 'grid')} aria-label={view === 'grid' ? 'Show as list' : 'Show as grid'}>
              {view === 'grid' ? <IconRows size={20} /> : <IconGrid size={20} />}
            </button>
            <button className="icon-btn soft" onClick={() => setSortOpen(true)} aria-label="Sort">
              <IconSort size={20} />
            </button>
          </div>
        </div>
        <label className="search">
          <IconSearch size={20} />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search notes" type="search" enterKeyHint="search" />
          {q && (
            <button className="clear" onClick={() => setQ('')} aria-label="Clear search">
              <IconX size={16} />
            </button>
          )}
        </label>
        {tags.length > 0 && (
          <div className="chips">
            <button className={'chip' + (!tag ? ' on' : '')} onClick={() => setTag(null)}>All</button>
            {tags.map((t) => (
              <button key={t} className={'chip' + (tag === t ? ' on' : '')} onClick={() => setTag(tag === t ? null : t)}>
                #{t}
              </button>
            ))}
          </div>
        )}
      </header>

      {notes.length === 0 ? (
        <Empty icon={<IconNotes size={40} />} title="No notes yet" text="Tap the + button to write your first note." />
      ) : filtered.length === 0 ? (
        <Empty icon={<IconSearch size={40} />} title="Nothing found" text="Try a different word or tag." />
      ) : (
        <>
          {pinned.length > 0 && (
            <>
              <div className="section-label"><IconPin size={14} /> Pinned</div>
              <div className={view === 'grid' ? 'grid' : 'list'}>{pinned.map((n) => <NoteCard key={n.id} note={n} q={q} onLongPress={setQuick} />)}</div>
            </>
          )}
          {others.length > 0 && (
            <>
              {pinned.length > 0 && <div className="section-label">Others</div>}
              <div className={view === 'grid' ? 'grid' : 'list'}>{others.map((n) => <NoteCard key={n.id} note={n} q={q} onLongPress={setQuick} />)}</div>
            </>
          )}
        </>
      )}

      {quick && (
        <Sheet title={quick.title || 'Untitled'} onClose={() => setQuick(null)}>
          <ColorPicker value={quick.color ?? 'none'} onPick={(c) => { const n = { ...quick, color: c }; save(n); setQuick(n) }} />
          <button className="sheet-row" onClick={() => { save({ ...quick, pinned: !quick.pinned }); setQuick(null) }}>
            <span>{quick.pinned ? 'Unpin' : 'Pin to top'}</span><IconPin size={20} />
          </button>
          <button className="sheet-row" onClick={() => {
            const now = Date.now()
            save({ ...quick, id: db.newId(), title: quick.title ? quick.title + ' (copy)' : '', pinned: false, createdAt: now, updatedAt: now })
            setQuick(null)
          }}>
            <span>Make a copy</span><IconCopy size={20} />
          </button>
          <button className="sheet-row" onClick={() => { shareNote(quick); setQuick(null) }}>
            <span>Share</span><IconUpload size={20} />
          </button>
          <button className="sheet-row danger" onClick={() => { trash(quick); setQuick(null) }}>
            <span>Move to trash</span><IconTrash size={20} />
          </button>
        </Sheet>
      )}

      {sortOpen && (
        <Sheet title="Sort notes by" onClose={() => setSortOpen(false)}>
          {(Object.keys(SORT_LABEL) as SortKey[]).map((k) => (
            <button key={k} className="sheet-row" onClick={() => { setSort(k); setSortOpen(false) }}>
              <span>{SORT_LABEL[k]}</span>
              {sort === k && <IconCheck size={20} />}
            </button>
          ))}
        </Sheet>
      )}
    </>
  )
}

function highlight(text: string, q: string) {
  const words = q.trim().split(/\s+/).filter(Boolean).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  if (!words.length) return text
  const parts = text.split(new RegExp(`(${words.join('|')})`, 'gi'))
  return parts.map((p, i) => (i % 2 ? <mark key={i}>{p}</mark> : p))
}

function NoteCard({ note, q, onLongPress }: { note: Note; q: string; onLongPress: (n: Note) => void }) {
  const prog = checklistProgress(note.body)
  const text = preview(note.body)
  const timer = useRef<number>(undefined)
  const fired = useRef(false)
  const start = useRef<[number, number]>([0, 0])
  const cancel = () => clearTimeout(timer.current)
  return (
    <button
      className="card"
      data-color={note.color ?? 'none'}
      onClick={() => { if (!fired.current) go('note/' + note.id) }}
      onPointerDown={(e) => {
        fired.current = false
        start.current = [e.clientX, e.clientY]
        timer.current = window.setTimeout(() => { fired.current = true; navigator.vibrate?.(10); onLongPress(note) }, 450)
      }}
      onPointerMove={(e) => { if (Math.hypot(e.clientX - start.current[0], e.clientY - start.current[1]) > 8) cancel() }}
      onPointerUp={cancel}
      onPointerCancel={cancel}
      onContextMenu={(e) => { e.preventDefault(); if (!fired.current) { cancel(); fired.current = true; onLongPress(note) } }}
    >
      <div className="card-top">
        <div className="card-title">{note.title ? highlight(note.title, q) : <span className="muted">Untitled</span>}</div>
        {note.pinned && <span className="pin-dot"><IconPin size={14} /></span>}
      </div>
      {text && <div className="card-body">{highlight(text.slice(0, 300), q)}</div>}
      {prog && (
        <div className="progress">
          <div className="bar"><div style={{ width: `${(prog.done / prog.total) * 100}%` }} /></div>
          <span>{prog.done}/{prog.total}</span>
        </div>
      )}
      <div className="card-foot">
        <div className="card-tags">{note.tags.slice(0, 3).map((t) => <Tag key={t} name={t} />)}</div>
        <span className="date">{when(note.updatedAt)}</span>
      </div>
    </button>
  )
}

function Empty({ icon, title, text }: { icon: React.ReactNode; title: string; text: string }) {
  return (
    <div className="empty">
      <div className="empty-icon">{icon}</div>
      <h3>{title}</h3>
      <p>{text}</p>
    </div>
  )
}

function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <div className="sheet-wrap" onClick={onClose}>
      <div className="sheet" onClick={(e) => e.stopPropagation()} role="dialog" aria-label={title}>
        <div className="grabber" />
        <div className="sheet-title">{title}</div>
        {children}
      </div>
    </div>
  )
}

/* ---------- Editor ---------- */

function Editor(p: { note: Note; isNew: boolean; save: (n: Note) => void; destroy: (id: string) => void; trash: (n: Note) => void; allTags: string[] }) {
  const [draft, setDraft] = useState(p.note)
  const [editing, setEditing] = useState(p.isNew || !p.note.body)
  const [menu, setMenu] = useState(false)
  const [palette, setPalette] = useState(false)
  const [tagInput, setTagInput] = useState<string | null>(null)
  const ta = useRef<HTMLTextAreaElement>(null)
  const titleRef = useRef<HTMLTextAreaElement>(null)
  const latest = useRef(draft)
  latest.current = draft
  const saveTimer = useRef<number>(undefined)
  const dirty = useRef(false)
  const pendingSel = useRef<[number, number] | null>(null)

  // Restore the cursor right after React writes a programmatic body change.
  useLayoutEffect(() => {
    const sel = pendingSel.current
    if (sel && ta.current) {
      ta.current.focus()
      ta.current.setSelectionRange(sel[0], sel[1])
      pendingSel.current = null
    }
  })

  const flush = useCallback(() => {
    clearTimeout(saveTimer.current)
    if (dirty.current) {
      p.save(latest.current)
      dirty.current = false
    }
  }, [p])

  const update = (patch: Partial<Note>) => {
    const next = { ...latest.current, ...patch, updatedAt: Date.now() }
    setDraft(next)
    latest.current = next
    dirty.current = true
    clearTimeout(saveTimer.current)
    saveTimer.current = window.setTimeout(flush, 400)
  }

  // Save on leave; drop a brand-new note that stayed empty.
  useEffect(() => {
    const onHide = () => flush()
    document.addEventListener('visibilitychange', onHide)
    window.addEventListener('pagehide', onHide)
    return () => {
      document.removeEventListener('visibilitychange', onHide)
      window.removeEventListener('pagehide', onHide)
      const n = latest.current
      if (!n.title.trim() && !n.body.trim() && !n.deletedAt && n.tags.length === 0) p.destroy(n.id)
      else flush()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (p.isNew) titleRef.current?.focus()
  }, [p.isNew])

  // Auto-grow textareas
  useEffect(() => {
    for (const el of [ta.current, titleRef.current]) {
      if (!el) continue
      el.style.height = 'auto'
      el.style.height = el.scrollHeight + 'px'
    }
  }, [draft.body, draft.title, editing])

  const back = () => {
    flush()
    if (pushed > 0) history.back()
    else go('', true)
  }

  const insert = (kind: 'h' | 'b' | 'i' | 'ul' | 'ol' | 'todo') => {
    const el = ta.current
    if (!el) return
    const v = draft.body
    const s = el.selectionStart
    const e = el.selectionEnd
    let next = v
    let ns = s
    let ne = e
    if (kind === 'b' || kind === 'i') {
      const mark = kind === 'b' ? '**' : '*'
      const sel = v.slice(s, e) || (kind === 'b' ? 'bold' : 'italic')
      next = v.slice(0, s) + mark + sel + mark + v.slice(e)
      ns = s + mark.length
      ne = ns + sel.length
    } else {
      const ls = v.lastIndexOf('\n', s - 1) + 1
      const line = v.slice(ls, v.indexOf('\n', s) === -1 ? v.length : v.indexOf('\n', s))
      const prefix = { h: '## ', ul: '- ', ol: '1. ', todo: '- [ ] ' }[kind]
      const existing = line.match(/^(#{1,3} |- \[[ xX]\] |[-*] |\d+[.)] )/)
      let stripped = line
      let delta = 0
      if (existing) {
        stripped = line.slice(existing[0].length)
        delta -= existing[0].length
      }
      const same = existing && existing[0].replace(/\d+/, '1').replace(/\[[xX]\]/, '[ ]').replace(/^#+ /, '## ') === prefix
      const newLine = same ? stripped : prefix + stripped
      if (!same) delta += prefix.length
      next = v.slice(0, ls) + newLine + v.slice(ls + line.length)
      ns = Math.max(ls, s + delta)
      ne = Math.max(ls, e + delta)
    }
    pendingSel.current = [ns, ne]
    update({ body: next })
  }

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== 'Enter' || e.shiftKey) return
    const el = e.currentTarget
    if (el.selectionStart !== el.selectionEnd) return
    const r = continueList(el.value, el.selectionStart)
    if (!r) return
    e.preventDefault()
    pendingSel.current = [r.pos, r.pos]
    update({ body: r.value })
  }

  // Android keyboards often skip keydown for Enter; handle list continuation via beforeinput too.
  const onBeforeInput = (e: React.FormEvent<HTMLTextAreaElement>) => {
    const ne = e.nativeEvent as InputEvent
    if (ne.inputType !== 'insertLineBreak' && !(ne.inputType === 'insertText' && ne.data === '\n')) return
    const el = e.currentTarget
    if (el.selectionStart !== el.selectionEnd) return
    const r = continueList(el.value, el.selectionStart)
    if (!r) return
    e.preventDefault()
    pendingSel.current = [r.pos, r.pos]
    update({ body: r.value })
  }

  const addTag = (raw: string) => {
    const t = raw.trim().replace(/^#/, '').replace(/\s+/g, '-').toLowerCase()
    if (t && !draft.tags.includes(t)) update({ tags: [...draft.tags, t] })
    setTagInput(null)
  }

  const suggestions = p.allTags.filter((t) => !draft.tags.includes(t) && (!tagInput || t.includes(tagInput.toLowerCase().replace(/^#/, '')))).slice(0, 6)

  return (
    <div className="editor" data-color={draft.color ?? 'none'}>
      <header className="ed-bar">
        <button className="icon-btn" onClick={back} aria-label="Back"><IconBack size={26} /></button>
        <div className="spacer" />
        <button className={'icon-btn' + (draft.pinned ? ' accent' : '')} onClick={() => update({ pinned: !draft.pinned })} aria-label={draft.pinned ? 'Unpin' : 'Pin'} aria-pressed={draft.pinned}>
          <IconPin />
        </button>
        <button className="icon-btn" onClick={() => setPalette(true)} aria-label="Note colour"><IconPalette /></button>
        <button className="icon-btn" onClick={() => setMenu(true)} aria-label="More"><IconMore /></button>
        {editing && (
          <button className="done-btn" onClick={() => { flush(); setEditing(false); (document.activeElement as HTMLElement)?.blur() }}>Done</button>
        )}
      </header>

      <div className="ed-scroll">
        <textarea
          ref={titleRef}
          className="ed-title"
          rows={1}
          placeholder="Title"
          value={draft.title}
          onChange={(e) => update({ title: e.target.value.replace(/\n/g, '') })}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              if (ta.current) ta.current.focus()
              else {
                setEditing(true)
                requestAnimationFrame(() => ta.current?.focus())
              }
            }
          }}
          onFocus={() => setEditing(true)}
        />
        <div className="ed-meta">Edited {when(draft.updatedAt)}</div>

        <div className="ed-tags">
          {draft.tags.map((t) => <Tag key={t} name={t} onRemove={() => update({ tags: draft.tags.filter((x) => x !== t) })} />)}
          {tagInput === null ? (
            <button className="add-tag" onClick={() => setTagInput('')}><IconTag size={14} /> Add tag</button>
          ) : (
            <input
              className="tag-input"
              autoFocus
              value={tagInput}
              placeholder="tag name"
              enterKeyHint="done"
              onChange={(e) => setTagInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); addTag(tagInput) }
                if (e.key === 'Escape') setTagInput(null)
              }}
              onBlur={() => setTimeout(() => setTagInput((v) => { if (v !== null && v.trim()) addTag(v); return null }), 150)}
            />
          )}
        </div>
        {tagInput !== null && suggestions.length > 0 && (
          <div className="tag-suggest">
            {suggestions.map((t) => (
              <button key={t} onMouseDown={(e) => e.preventDefault()} onClick={() => addTag(t)}>#{t}</button>
            ))}
          </div>
        )}

        {editing ? (
          <textarea
            ref={ta}
            className="ed-body"
            placeholder="Start writing…"
            value={draft.body}
            onChange={(e) => update({ body: e.target.value })}
            onKeyDown={onKeyDown}
            onBeforeInput={onBeforeInput}
            autoFocus={!p.isNew}
          />
        ) : (
          <div className="ed-view" onClick={() => setEditing(true)}>
            {draft.body ? <Rendered body={draft.body} onToggle={(i) => update({ body: toggleLine(draft.body, i) })} /> : <p className="muted">Tap to write…</p>}
          </div>
        )}
      </div>

      {editing && (
        <div className="fmt-bar" onMouseDown={(e) => e.preventDefault()}>
          <button onClick={() => insert('h')} aria-label="Heading"><b>H</b></button>
          <button onClick={() => insert('b')} aria-label="Bold"><b>B</b></button>
          <button onClick={() => insert('i')} aria-label="Italic"><i style={{ fontFamily: 'Georgia, serif' }}>I</i></button>
          <button onClick={() => insert('ul')} aria-label="Bullet list"><IconList /></button>
          <button onClick={() => insert('ol')} aria-label="Numbered list"><IconNumbered /></button>
          <button onClick={() => insert('todo')} aria-label="Checklist" className="accent"><IconChecklist /></button>
        </div>
      )}

      {palette && (
        <Sheet title="Note colour" onClose={() => setPalette(false)}>
          <ColorPicker value={draft.color ?? 'none'} onPick={(c) => { update({ color: c }); setPalette(false) }} />
        </Sheet>
      )}

      {menu && (
        <Sheet title="Note" onClose={() => setMenu(false)}>
          <button className="sheet-row" onClick={() => { update({ pinned: !draft.pinned }); setMenu(false) }}>
            <span>{draft.pinned ? 'Unpin from top' : 'Pin to top'}</span><IconPin size={20} />
          </button>
          <button className="sheet-row" onClick={() => { setMenu(false); setTagInput('') }}>
            <span>Add tag</span><IconTag size={20} />
          </button>
          <button className="sheet-row" onClick={() => { shareNote(draft); setMenu(false) }}>
            <span>Share or copy text</span><IconUpload size={20} />
          </button>
          <div className="sheet-info">
            Created {new Date(draft.createdAt).toLocaleString()}<br />
            {draft.body.trim() ? draft.body.trim().split(/\s+/).length : 0} words
          </div>
          <button className="sheet-row danger" onClick={() => { flush(); setMenu(false); p.trash(latest.current); go('', true) }}>
            <span>Move to trash</span><IconTrash size={20} />
          </button>
        </Sheet>
      )}
    </div>
  )
}

async function shareNote(n: Note) {
  const text = (n.title ? n.title + '\n\n' : '') + n.body
  try {
    if (navigator.share) await navigator.share({ title: n.title || 'Note', text })
    else await navigator.clipboard.writeText(text)
  } catch {
    /* user cancelled */
  }
}

/* ---------- Trash ---------- */

function TrashScreen({ notes, save, destroy, showToast }: { notes: Note[]; save: (n: Note) => void; destroy: (id: string) => void; showToast: (t: Toast) => void }) {
  const [confirm, setConfirm] = useState<null | 'all' | Note>(null)
  const sorted = [...notes].sort((a, b) => (b.deletedAt ?? 0) - (a.deletedAt ?? 0))
  return (
    <>
      <header className="home-head">
        <div className="title-row">
          <h1>Trash</h1>
          {notes.length > 0 && <button className="text-btn danger" onClick={() => setConfirm('all')}>Empty</button>}
        </div>
        <p className="sub">Notes here are deleted for good after 30 days.</p>
      </header>
      {notes.length === 0 ? (
        <Empty icon={<IconTrash size={40} />} title="Trash is empty" text="Deleted notes show up here." />
      ) : (
        <div className="list">
          {sorted.map((n) => (
            <div className="card trash-card" key={n.id}>
              <div className="card-title">{n.title || <span className="muted">Untitled</span>}</div>
              {n.body && <div className="card-body">{preview(n.body).slice(0, 160)}</div>}
              <div className="card-foot">
                <span className="date">{db.daysLeft(n)} days left</span>
                <div className="row-actions">
                  <button className="pill" onClick={() => { save({ ...n, deletedAt: null }); showToast({ msg: 'Note restored' }) }}>
                    <IconRestore size={16} /> Restore
                  </button>
                  <button className="pill danger" onClick={() => setConfirm(n)} aria-label="Delete forever"><IconX size={16} /></button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
      {confirm && (
        <Sheet title={confirm === 'all' ? 'Empty trash?' : 'Delete forever?'} onClose={() => setConfirm(null)}>
          <p className="sheet-info">{confirm === 'all' ? `All ${notes.length} notes in the trash will be deleted. This can't be undone.` : "This note will be deleted. This can't be undone."}</p>
          <button className="btn danger block" onClick={() => {
            if (confirm === 'all') notes.forEach((n) => destroy(n.id))
            else destroy(confirm.id)
            setConfirm(null)
          }}>Delete</button>
          <button className="btn ghost block" onClick={() => setConfirm(null)}>Cancel</button>
        </Sheet>
      )}
    </>
  )
}

/* ---------- Settings ---------- */

function SettingsScreen(p: { accent: Accent; setAccent: (a: Accent) => void; theme: Theme; setTheme: (t: Theme) => void; sort: SortKey; setSort: (s: SortKey) => void; notes: Note[]; setNotes: (n: Note[]) => void; showToast: (t: Toast) => void }) {
  const file = useRef<HTMLInputElement>(null)

  const exportAll = () => {
    const data = JSON.stringify({ app: 'notes', version: 1, exportedAt: new Date().toISOString(), notes: p.notes }, null, 2)
    const blob = new Blob([data], { type: 'application/json' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = `notes-backup-${new Date().toISOString().slice(0, 10)}.json`
    document.body.appendChild(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(a.href), 1000)
    p.showToast({ msg: `Exported ${p.notes.length} notes` })
  }

  const importFile = async (f: File) => {
    try {
      const incoming = db.parseBackup(await f.text())
      const byId = new Map(p.notes.map((n) => [n.id, n]))
      const toWrite = incoming.filter((n) => !byId.has(n.id) || byId.get(n.id)!.updatedAt < n.updatedAt)
      await db.putMany(toWrite)
      p.setNotes(await db.getAll())
      p.showToast({ msg: toWrite.length ? `Imported ${toWrite.length} notes` : 'Everything was already up to date' })
    } catch (e) {
      p.showToast({ msg: e instanceof Error ? e.message : 'Could not read that file' })
    }
  }

  const active = p.notes.filter((n) => !n.deletedAt).length

  return (
    <>
      <header className="home-head"><div className="title-row"><h1>Settings</h1></div></header>

      <div className="group-label">Appearance</div>
      <div className="group">
        <div className="seg">
          {(['system', 'light', 'dark'] as Theme[]).map((t) => (
            <button key={t} className={p.theme === t ? 'on' : ''} onClick={() => p.setTheme(t)}>
              {t === 'system' ? 'Auto' : t[0].toUpperCase() + t.slice(1)}
            </button>
          ))}
        </div>
        <div className="accent-row">
          <span>Accent</span>
          <div className="accents">
            {(Object.keys(ACCENTS) as Accent[]).map((a) => (
              <button key={a} className={'accent-dot' + (p.accent === a ? ' on' : '')} style={{ background: ACCENTS[a] }} onClick={() => p.setAccent(a)} aria-label={a} aria-pressed={p.accent === a} />
            ))}
          </div>
        </div>
      </div>

      <div className="group-label">Sort notes by</div>
      <div className="group">
        {(Object.keys(SORT_LABEL) as SortKey[]).map((k) => (
          <button key={k} className="group-row" onClick={() => p.setSort(k)}>
            <span>{SORT_LABEL[k]}</span>{p.sort === k && <IconCheck size={20} />}
          </button>
        ))}
      </div>

      <div className="group-label">Backup</div>
      <div className="group">
        <button className="group-row" onClick={exportAll}>
          <span className="row-ic"><IconDownload size={20} /></span><span className="grow">Export all notes</span>
        </button>
        <button className="group-row" onClick={() => file.current?.click()}>
          <span className="row-ic"><IconUpload size={20} /></span><span className="grow">Import from backup</span>
        </button>
        <input ref={file} type="file" accept="application/json,.json" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) importFile(f); e.target.value = '' }} />
      </div>
      <p className="foot-note">Your notes are stored only on this phone. Export a backup now and then so you don't lose them if you clear your browser data.</p>

      <div className="group-label">About</div>
      <div className="group">
        <div className="group-row static"><span>Notes</span><span className="muted">{active}</span></div>
        <div className="group-row static"><span>In trash</span><span className="muted">{p.notes.length - active}</span></div>
      </div>
    </>
  )
}
