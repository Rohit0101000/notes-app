import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import * as db from './db'
import { ACCENTS, NOTE_COLORS, type Accent, type Attachment, type Note, type NoteColor, type SortKey, type Theme, type View } from './types'
import { checklistProgress, preview } from './markdown'
import { LineEditor, parseLines, serialize, type Line, type LineEditorHandle } from './LineEditor'
import { exitApp, isNative, onAppLink, onBackButton, onNotificationTap, setStatusBar, shareText, syncNativeReminders, updateWidget } from './native'
import { Attachments, SketchPad, Viewer, VoiceSheet, compressImage, forgetUrl, openFile, saveAttachment, shareBlob, useFileUrl } from './attach'
import { b64, unb64 } from './crypto'
import { askNotify, calendarLink, notify, quickPicks, reminderLabel, toLocalInput } from './reminders'
import { LockScreen, PinPad, biometricsAvailable, changePin, disableLock, enableLock, enrollBiometric, readLock, writeLock, type LockConfig } from './Lock'
import {
  IconBack, IconBell, IconCalendar, IconLock, IconCheck, IconCopy, IconGrid, IconPalette, IconRows, IconChecklist, IconDownload, IconList, IconMore, IconNotes, IconNumbered, IconPin,
  IconPlus, IconRestore, IconSearch, IconSettings, IconSort, IconTag, IconTrash, IconUpload, IconX,
  IconArchive, IconBrush, IconCamera, IconClip, IconEdit, IconFile, IconFolder, IconImage, IconMic, IconPdf, IconShare,
} from './icons'

/* ---------- small helpers ---------- */

type Route = { name: 'home' } | { name: 'note'; id: string } | { name: 'trash' } | { name: 'settings' } | { name: 'archive' }

function parseHash(): Route {
  const h = location.hash.replace(/^#\/?/, '')
  if (h.startsWith('note/')) return { name: 'note', id: decodeURIComponent(h.slice(5)) }
  if (h === 'trash') return { name: 'trash' }
  if (h === 'settings') return { name: 'settings' }
  if (h === 'archive') return { name: 'archive' }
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
  const [folders, setFolders] = useLocal<string[]>('notes.folders', [])
  const [toast, setToast] = useState<Toast>(null)
  const [lockCfg, setLockCfg] = useState(readLock)
  const [locked, setLocked] = useState(() => !!readLock())
  const toastTimer = useRef<number>(undefined)
  const pendingLink = useRef<string | null>(null)
  const handleLink = useRef<(path: string) => void>(() => {})
  const showToastRef = useRef<(t: Toast) => void>(() => {})
  useKeyboardInset()

  // Notes load only once unlocked: with the lock on they are encrypted until then.
  const loadNotes = useCallback(() => {
    db.purgeOldTrash()
      .then(db.getAll)
      .then((all) => {
        setNotes(all)
        db.cleanOrphanFiles(all).catch(() => {})
        const link = pendingLink.current
        pendingLink.current = null
        if (link) setTimeout(() => handleLink.current(link), 0)
        backupNudge(all, showToastRef.current)
        // Text shared from another app (Android share sheet) or the "New note" icon shortcut.
        const q = new URLSearchParams(location.search)
        const shared = [q.get('text'), q.get('url')].filter(Boolean).join('\n')
        if (['new', 'text', 'title', 'url', 'voice', 'draw'].some((k) => q.has(k))) {
          history.replaceState(null, '', location.pathname + '#/')
          const now = Date.now()
          const n: Note = { id: db.newId(), title: q.get('title') ?? '', body: shared, tags: [], pinned: false, color: 'none', createdAt: now, updatedAt: now, deletedAt: null }
          setNotes([...all, n])
          db.put(n)
          go('note/' + n.id + (q.has('voice') ? '?voice' : q.has('draw') ? '?draw' : '?new'))
        }
      })
      .catch(() => setNotes([]))
  }, [])

  useEffect(() => {
    if (!readLock()) loadNotes()
  }, [loadNotes])

  // Locking: forget the key and the decrypted notes. Runs after the editor has saved and closed.
  useEffect(() => {
    if (locked) {
      db.setDataKey(null)
      setNotes(null)
    }
  }, [locked])

  useEffect(() => {
    document.documentElement.style.setProperty('--accent', ACCENTS[accent] ?? ACCENTS.sunflower)
  }, [accent])

  useEffect(() => {
    const dark = theme === 'dark' || (theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches)
    document.documentElement.dataset.theme = dark ? 'dark' : 'light'
    if (isNative) setStatusBar(dark)
    document.querySelectorAll('meta[name=theme-color]').forEach((m) => m.setAttribute('content', dark ? '#0e0e10' : '#f7f5f0'))
  }, [theme])

  const showToast = useCallback((t: Toast) => {
    setToast(t)
    clearTimeout(toastTimer.current)
    toastTimer.current = window.setTimeout(() => setToast(null), 4000)
  }, [])
  showToastRef.current = showToast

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
    setNotes((prev) => {
      prev?.find((n) => n.id === id)?.attachments?.forEach((a) => forgetUrl(a.id))
      return (prev ?? []).filter((n) => n.id !== id)
    })
    db.remove(id)
  }, [])

  const archive = useCallback(
    (n: Note, on = true) => {
      save({ ...n, archived: on, pinned: on ? false : n.pinned })
      showToast({ msg: on ? 'Archived' : 'Moved back to notes', action: { label: 'Undo', run: () => save({ ...n }) } })
    },
    [save, showToast],
  )

  const trash = useCallback(
    (n: Note) => {
      save({ ...n, deletedAt: Date.now(), pinned: false })
      showToast({ msg: 'Moved to trash', action: { label: 'Undo', run: () => save({ ...n }) } })
    },
    [save, showToast],
  )

  // New notes go into the folder you're looking at.
  const [folder, setFolder] = useState<string | null>(null)
  const create = (open = 'new') => {
    const now = Date.now()
    const n: Note = { id: db.newId(), title: '', body: '', tags: [], pinned: false, color: 'none', folder, createdAt: now, updatedAt: now, deletedAt: null }
    save(n)
    go('note/' + n.id + '?' + open)
  }

  // Links from the Android home screen widget.
  handleLink.current = (path: string) => {
    if (!notes) { pendingLink.current = path; return }
    if (path.startsWith('new')) create()
    else if (path.startsWith('voice')) create('voice')
    else if (path.startsWith('draw')) create('draw')
    else if (path.startsWith('note/')) go('note/' + path.slice(5))
  }
  useEffect(() => {
    if (isNative) onAppLink((p) => handleLink.current(p))
  }, [])

  useEffect(() => {
    if (!isNative) return
    if (locked || !notes) { if (lockCfg) updateWidget([], true); return }
    const t = setTimeout(() => updateWidget(notes, !!lockCfg), 600)
    return () => clearTimeout(t)
  }, [notes, locked, lockCfg])

  // ----- reminders: fire due ones while the app is open (and on open, for missed ones)
  const fired = useRef(new Set<string>())
  useEffect(() => {
    if (!notes) return
    const check = () => {
      const now = Date.now()
      for (const n of notes) {
        if (!n.remindAt || n.reminded || n.deletedAt || n.remindAt > now || fired.current.has(n.id)) continue
        fired.current.add(n.id)
        notify(n)
        save({ ...n, reminded: true })
        showToast({ msg: `Reminder: ${n.title || 'Untitled'}`, action: { label: 'Open', run: () => go('note/' + n.id) } })
      }
    }
    check()
    const t = setInterval(check, 15000)
    return () => clearInterval(t)
  }, [notes, save, showToast])

  useEffect(() => {
    if (isNative && notes) syncNativeReminders(notes).catch(() => {})
  }, [notes])

  // Android: hardware back button and taps on reminder notifications
  useEffect(() => {
    if (!isNative) return
    onBackButton(() => {
      if (document.querySelector('.sheet-wrap')) (document.querySelector('.sheet-wrap') as HTMLElement).click()
      else if (pushed > 0) history.back()
      else if (parseHash().name !== 'home') go('', true)
      else exitApp()
    })
    onNotificationTap((id) => go('note/' + id))
  }, [])

  // ----- app lock
  const hiddenAt = useRef(0)
  useEffect(() => {
    const on = () => {
      if (document.hidden) hiddenAt.current = Date.now()
      else {
        const c = readLock()
        if (c && hiddenAt.current && Date.now() - hiddenAt.current >= c.after * 1000) setLocked(true)
      }
    }
    document.addEventListener('visibilitychange', on)
    return () => document.removeEventListener('visibilitychange', on)
  }, [])

  if (locked && lockCfg)
    return (
      <div className="app">
        <LockScreen
          config={lockCfg}
          onUnlock={(key, cfg) => {
            db.setDataKey(key)
            setLockCfg(cfg)
            setLocked(false)
            loadNotes()
          }}
          onErase={async () => {
            writeLock(null)
            await db.eraseAll()
            location.replace(location.pathname)
          }}
        />
      </div>
    )

  if (!notes) return <div className="app"><div className="loading" /></div>

  const active = notes.filter((n) => !n.deletedAt)
  const trashed = notes.filter((n) => n.deletedAt)
  const allFolders = folderList(folders, active)
  const noteRouteId = route.name === 'note' ? route.id.split('?')[0] : null
  const current = noteRouteId ? notes.find((n) => n.id === noteRouteId) : undefined

  return (
    <div className="app">
      {route.name === 'note' && current ? (
        <Editor key={current.id} note={current} open={route.id.split('?')[1] ?? ''} save={save} destroy={destroy} trash={trash} archive={archive} allTags={allTags(active)} folders={allFolders} addFolder={(f) => setFolders((l) => (l.includes(f) ? l : [...l, f]))} showToast={showToast} />
      ) : (
        <>
          <main className="screen">
            {route.name === 'trash' ? (
              <TrashScreen notes={trashed} save={save} destroy={destroy} showToast={showToast} />
            ) : route.name === 'settings' ? (
              <SettingsScreen lock={lockCfg && 'v' in lockCfg ? lockCfg : null} setLock={setLockCfg} accent={accent} setAccent={setAccent} theme={theme} setTheme={setTheme} sort={sort} setSort={setSort} notes={notes} setNotes={setNotes} showToast={showToast} folders={folders} setFolders={setFolders} save={save} />
            ) : route.name === 'archive' ? (
              <ArchiveScreen notes={active.filter((n) => n.archived)} view={view} save={save} trash={trash} archive={archive} folders={allFolders} />
            ) : (
              <Home notes={active} sort={sort} setSort={setSort} view={view} setView={setView} save={save} trash={trash} archive={archive} folders={allFolders} setFolders={setFolders} folder={folder} setFolder={setFolder} />
            )}
          </main>
          <div className="dock">
            <nav className="tabbar">
              <TabBtn active={route.name === 'home' || route.name === 'note' || route.name === 'archive'} onClick={() => go('', true)} icon={<IconNotes />} label="Notes" />
              <TabBtn active={route.name === 'trash'} onClick={() => go('trash', true)} icon={<IconTrash />} label="Trash" badge={trashed.length || undefined} />
              <TabBtn active={route.name === 'settings'} onClick={() => go('settings', true)} icon={<IconSettings />} label="Settings" />
            </nav>
            <button className="fab" onClick={() => create()} aria-label="New note">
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

function folderList(saved: string[], notes: Note[]) {
  const set = new Set(saved)
  for (const n of notes) if (n.folder) set.add(n.folder)
  return [...set].sort((a, b) => a.localeCompare(b))
}

const BACKUP_KEY = 'notes.lastBackup'
function backupNudge(all: Note[], showToast: (t: Toast) => void) {
  const last = Number(localStorage.getItem(BACKUP_KEY)) || 0
  const nudged = Number(localStorage.getItem('notes.backupNudge')) || 0
  const live = all.filter((n) => !n.deletedAt).length
  if (live < 5 || Date.now() - last < 14 * 86400000 || Date.now() - nudged < 3 * 86400000) return
  localStorage.setItem('notes.backupNudge', String(Date.now()))
  setTimeout(() => showToast({ msg: last ? "It's been a while since your last backup" : 'Back up your notes so you never lose them', action: { label: 'Back up', run: () => go('settings', true) } }), 1500)
}

const sorters: Record<SortKey, (a: Note, b: Note) => number> = {
  updated: (a, b) => b.updatedAt - a.updatedAt,
  created: (a, b) => b.createdAt - a.createdAt,
  title: (a, b) => (a.title || '￿').localeCompare(b.title || '￿'),
}

function searchWords(q: string) {
  return q.toLowerCase().split(/\s+/).filter(Boolean).map((w) => w.replace(/^#/, ''))
}

function matches(n: Note, words: string[]) {
  if (!words.length) return true
  const hay = [n.title, n.body, n.tags.join(' '), n.folder ?? '', ...(n.attachments ?? []).map((a) => a.name)].join('\n').toLowerCase()
  return words.every((w) => hay.includes(w))
}

type HomeProps = {
  notes: Note[]; sort: SortKey; setSort: (s: SortKey) => void; view: View; setView: (v: View) => void
  save: (n: Note) => void; trash: (n: Note) => void; archive: (n: Note, on?: boolean) => void
  folders: string[]; setFolders: (f: string[] | ((l: string[]) => string[])) => void; folder: string | null; setFolder: (f: string | null) => void
}

function Home({ notes, sort, setSort, view, setView, save, trash, archive, folders, setFolders, folder, setFolder }: HomeProps) {
  const [quick, setQuick] = useState<Note | null>(null)
  const [q, setQ] = useState('')
  const [tag, setTag] = useState<string | null>(null)
  const [sortOpen, setSortOpen] = useState(false)
  const [newFolder, setNewFolder] = useState(false)
  const live = useMemo(() => notes.filter((n) => !n.archived), [notes])
  const inFolder = useMemo(() => (folder ? live.filter((n) => n.folder === folder) : live), [live, folder])
  const tags = useMemo(() => allTags(inFolder), [inFolder])
  const archivedCount = notes.length - live.length
  useEffect(() => { if (folder && !folders.includes(folder)) setFolder(null) }, [folder, folders, setFolder])

  const words = searchWords(q)
  const filtered = useMemo(
    () => inFolder.filter((n) => (!tag || n.tags.includes(tag)) && matches(n, words)).sort(sorters[sort]),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [inFolder, q, tag, sort],
  )
  // While searching, also look in the archive.
  const fromArchive = useMemo(
    () => (words.length ? notes.filter((n) => n.archived && (!folder || n.folder === folder) && (!tag || n.tags.includes(tag)) && matches(n, words)).sort(sorters[sort]) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [notes, q, tag, sort, folder],
  )

  const pinned = filtered.filter((n) => n.pinned)
  const others = filtered.filter((n) => !n.pinned)
  const cls = view === 'grid' ? 'grid' : 'list'

  return (
    <>
      <header className="home-head">
        <div className="kicker">{greeting()} · {new Date().toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'short' })}</div>
        <div className="title-row">
          <h1>{folder ?? 'Notes'}<span className="count">{inFolder.length}</span></h1>
          <div className="head-actions">
            <button className="icon-btn soft" onClick={() => go('archive')} aria-label={`Archive (${archivedCount})`}>
              <IconArchive size={20} />
            </button>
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
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={folder ? `Search in ${folder}` : 'Search notes, tags, files'} type="search" enterKeyHint="search" />
          {q && (
            <button className="clear" onClick={() => setQ('')} aria-label="Clear search">
              <IconX size={16} />
            </button>
          )}
        </label>
        <div className="chips">
          <button className={'chip' + (!folder ? ' on' : '')} onClick={() => setFolder(null)}>All notes</button>
          {folders.map((f) => (
            <button key={f} className={'chip folder' + (folder === f ? ' on' : '')} onClick={() => setFolder(folder === f ? null : f)}>
              <IconFolder size={15} /> {f}
            </button>
          ))}
          <button className="chip add" onClick={() => setNewFolder(true)}><IconPlus size={15} /> Folder</button>
        </div>
        {tags.length > 0 && (
          <div className="chips tags">
            {tags.map((t) => (
              <button key={t} className={'chip small' + (tag === t ? ' on' : '')} onClick={() => setTag(tag === t ? null : t)}>
                #{t}
              </button>
            ))}
          </div>
        )}
      </header>

      {live.length === 0 && !folder ? (
        <Empty icon={<IconNotes size={40} />} title="No notes yet" text="Tap the + button to write your first note." />
      ) : filtered.length === 0 && fromArchive.length === 0 ? (
        words.length || tag ? (
          <Empty icon={<IconSearch size={40} />} title="Nothing found" text="Try a different word or tag." />
        ) : (
          <Empty icon={<IconFolder size={40} />} title={`${folder} is empty`} text="Tap + to write a note in this folder." />
        )
      ) : (
        <>
          {pinned.length > 0 && (
            <>
              <div className="section-label"><IconPin size={14} /> Pinned</div>
              <div className={cls}>{pinned.map((n) => <NoteCard key={n.id} note={n} q={q} onLongPress={setQuick} />)}</div>
            </>
          )}
          {others.length > 0 && (
            <>
              {pinned.length > 0 && <div className="section-label">Others</div>}
              <div className={cls}>{others.map((n) => <NoteCard key={n.id} note={n} q={q} onLongPress={setQuick} />)}</div>
            </>
          )}
          {fromArchive.length > 0 && (
            <>
              <div className="section-label"><IconArchive size={14} /> In the archive</div>
              <div className={cls}>{fromArchive.map((n) => <NoteCard key={n.id} note={n} q={q} onLongPress={setQuick} />)}</div>
            </>
          )}
          {words.length > 0 && <p className="result-count">{filtered.length + fromArchive.length} {filtered.length + fromArchive.length === 1 ? 'note' : 'notes'} found</p>}
        </>
      )}

      {quick && <QuickSheet note={quick} setNote={setQuick} save={save} trash={trash} archive={archive} folders={folders} />}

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

      {newFolder && (
        <NameSheet title="New folder" placeholder="Folder name" onClose={() => setNewFolder(false)} onSave={(name) => {
          setFolders((l) => (l.includes(name) ? l : [...l, name]))
          setFolder(name)
          setNewFolder(false)
        }} />
      )}
    </>
  )
}

/** Long-press menu for a note card. */
function QuickSheet({ note, setNote, save, trash, archive, folders }: { note: Note; setNote: (n: Note | null) => void; save: (n: Note) => void; trash: (n: Note) => void; archive: (n: Note, on?: boolean) => void; folders: string[] }) {
  const [pickFolder, setPickFolder] = useState(false)
  const close = () => setNote(null)
  if (pickFolder)
    return <FolderSheet value={note.folder ?? null} folders={folders} onClose={close} onPick={(f) => { save({ ...note, folder: f }); close() }} />
  return (
    <Sheet title={note.title || 'Untitled'} onClose={close}>
      <ColorPicker value={note.color ?? 'none'} onPick={(c) => { const n = { ...note, color: c }; save(n); setNote(n) }} />
      {!note.archived && (
        <button className="sheet-row" onClick={() => { save({ ...note, pinned: !note.pinned }); close() }}>
          <span>{note.pinned ? 'Unpin' : 'Pin to top'}</span><IconPin size={20} />
        </button>
      )}
      <button className="sheet-row" onClick={() => setPickFolder(true)}>
        <span>Move to folder<small>{note.folder ?? 'No folder'}</small></span><IconFolder size={20} />
      </button>
      <button className="sheet-row" onClick={() => { archive(note, !note.archived); close() }}>
        <span>{note.archived ? 'Unarchive' : 'Archive'}</span><IconArchive size={20} />
      </button>
      <button className="sheet-row" onClick={() => {
        const now = Date.now()
        save({ ...note, id: db.newId(), title: note.title ? note.title + ' (copy)' : '', pinned: false, attachments: [], createdAt: now, updatedAt: now })
        close()
      }}>
        <span>Make a copy<small>Text only</small></span><IconCopy size={20} />
      </button>
      <button className="sheet-row" onClick={() => { shareNote(note); close() }}>
        <span>Share as text</span><IconShare size={20} />
      </button>
      <button className="sheet-row" onClick={() => { sharePdf(note); close() }}>
        <span>Share as PDF</span><IconPdf size={20} />
      </button>
      <button className="sheet-row danger" onClick={() => { trash(note); close() }}>
        <span>Move to trash</span><IconTrash size={20} />
      </button>
    </Sheet>
  )
}

function FolderSheet({ value, folders, onPick, onClose, onNew }: { value: string | null; folders: string[]; onPick: (f: string | null) => void; onClose: () => void; onNew?: (f: string) => void }) {
  const [adding, setAdding] = useState(false)
  if (adding)
    return <NameSheet title="New folder" placeholder="Folder name" onClose={onClose} onSave={(f) => { onNew?.(f); onPick(f) }} />
  return (
    <Sheet title="Move to folder" onClose={onClose}>
      <button className="sheet-row" onClick={() => onPick(null)}>
        <span>No folder</span>{!value && <IconCheck size={20} />}
      </button>
      {folders.map((f) => (
        <button key={f} className="sheet-row" onClick={() => onPick(f)}>
          <span className="row-with-ic"><IconFolder size={20} /> {f}</span>{value === f && <IconCheck size={20} />}
        </button>
      ))}
      <button className="sheet-row accent-text" onClick={() => setAdding(true)}>
        <span className="row-with-ic"><IconPlus size={20} /> New folder</span>
      </button>
    </Sheet>
  )
}

function NameSheet({ title, placeholder, initial = '', onSave, onClose, cleanup }: { title: string; placeholder: string; initial?: string; onSave: (v: string) => void; onClose: () => void; cleanup?: (v: string) => string }) {
  const [v, setV] = useState(initial)
  const clean = (cleanup ?? ((x: string) => x.trim().replace(/\s+/g, ' ').slice(0, 40)))(v)
  return (
    <Sheet title={title} onClose={onClose}>
      <form className="name-form" onSubmit={(e) => { e.preventDefault(); if (clean) onSave(clean) }}>
        <input autoFocus value={v} onChange={(e) => setV(e.target.value)} placeholder={placeholder} enterKeyHint="done" maxLength={40} />
        <button className="btn primary" disabled={!clean}>Save</button>
      </form>
    </Sheet>
  )
}

function ArchiveScreen({ notes, view, save, trash, archive, folders }: { notes: Note[]; view: View; save: (n: Note) => void; trash: (n: Note) => void; archive: (n: Note, on?: boolean) => void; folders: string[] }) {
  const [quick, setQuick] = useState<Note | null>(null)
  const sorted = [...notes].sort(sorters.updated)
  return (
    <>
      <header className="home-head">
        <div className="title-row start">
          <button className="icon-btn soft back" onClick={() => (pushed > 0 ? history.back() : go('', true))} aria-label="Back"><IconBack size={22} /></button>
          <h1>Archive<span className="count">{notes.length}</span></h1>
        </div>
        <p className="sub">Notes you're done with but want to keep. Long-press a note to bring it back.</p>
      </header>
      {notes.length === 0 ? (
        <Empty icon={<IconArchive size={40} />} title="Nothing archived" text="Long-press a note and pick Archive to tuck it away here." />
      ) : (
        <div className={view === 'grid' ? 'grid' : 'list'}>{sorted.map((n) => <NoteCard key={n.id} note={n} q="" onLongPress={setQuick} />)}</div>
      )}
      {quick && <QuickSheet note={quick} setNote={setQuick} save={save} trash={trash} archive={archive} folders={folders} />}
    </>
  )
}

function highlight(text: string, q: string) {
  const words = q.trim().split(/\s+/).filter(Boolean).map((w) => w.replace(/^#/, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).filter(Boolean)
  if (!words.length) return text
  const parts = text.split(new RegExp(`(${words.join('|')})`, 'gi'))
  return parts.map((p, i) => (i % 2 ? <mark key={i}>{p}</mark> : p))
}

/** The part of the text around the first search match, so you can see why a note matched. */
function snippet(text: string, q: string, len = 300) {
  const words = searchWords(q)
  if (!words.length) return text.slice(0, len)
  const lower = text.toLowerCase()
  const at = Math.min(...words.map((w) => lower.indexOf(w)).filter((i) => i >= 0), Infinity)
  if (at === Infinity || at < 60) return text.slice(0, len)
  const start = text.lastIndexOf(' ', at - 40) + 1 || at - 40
  return '…' + text.slice(start, start + len)
}

function NoteCard({ note, q, onLongPress }: { note: Note; q: string; onLongPress: (n: Note) => void }) {
  const prog = checklistProgress(note.body)
  const text = preview(note.body)
  const timer = useRef<number>(undefined)
  const fired = useRef(false)
  const start = useRef<[number, number]>([0, 0])
  const cancel = () => clearTimeout(timer.current)
  const atts = note.attachments ?? []
  const pic = atts.find((a) => a.kind === 'image' || a.kind === 'drawing')
  const voice = atts.filter((a) => a.kind === 'audio').length
  const files = atts.filter((a) => a.kind === 'file').length
  const pics = atts.filter((a) => a.kind === 'image' || a.kind === 'drawing').length
  const fileHit = searchWords(q).length ? atts.find((a) => searchWords(q).some((w) => a.name.toLowerCase().includes(w))) : undefined
  return (
    <button
      className={'card' + (pic ? ' has-pic' : '')}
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
      {pic && <CardPic id={pic.id} more={pics - 1} drawing={pic.kind === 'drawing'} />}
      <div className="card-top">
        <div className="card-title">{note.title ? highlight(note.title, q) : <span className="muted">Untitled</span>}</div>
        {note.pinned && <span className="pin-dot"><IconPin size={14} /></span>}
      </div>
      {text && <div className="card-body">{highlight(snippet(text, q), q)}</div>}
      {fileHit && <div className="card-hit"><IconFile size={13} /> {highlight(fileHit.name, q)}</div>}
      {prog && (
        <div className="progress">
          <div className="bar"><div style={{ width: `${(prog.done / prog.total) * 100}%` }} /></div>
          <span>{prog.done}/{prog.total}</span>
        </div>
      )}
      {(voice > 0 || files > 0 || note.folder) && (
        <div className="card-meta">
          {note.folder && <span><IconFolder size={13} /> {note.folder}</span>}
          {voice > 0 && <span><IconMic size={13} /> {voice}</span>}
          {files > 0 && <span><IconClip size={13} /> {files}</span>}
        </div>
      )}
      <div className="card-foot">
        <div className="card-tags">{note.tags.slice(0, 3).map((t) => <Tag key={t} name={t} />)}</div>
        {note.remindAt && !note.reminded ? (
          <span className="remind-chip small"><IconBell size={12} /> {reminderLabel(note.remindAt)}</span>
        ) : (
          <span className="date">{when(note.updatedAt)}</span>
        )}
      </div>
    </button>
  )
}

function CardPic({ id, more, drawing }: { id: string; more: number; drawing: boolean }) {
  const url = useFileUrl(id)
  return (
    <div className={'card-pic' + (drawing ? ' drawing' : '')}>
      {url && <img src={url} alt="" draggable={false} loading="lazy" />}
      {more > 0 && <span className="more">+{more}</span>}
    </div>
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

type EditorProps = {
  note: Note; open: string; save: (n: Note) => void; destroy: (id: string) => void; trash: (n: Note) => void; archive: (n: Note, on?: boolean) => void
  allTags: string[]; folders: string[]; addFolder: (f: string) => void; showToast: (t: Toast) => void
}

function Editor(p: EditorProps) {
  const [draft, setDraft] = useState(p.note)
  const [lines, setLines] = useState<Line[]>(() => parseLines(p.note.body))
  const [typing, setTyping] = useState(false)
  const [menu, setMenu] = useState(false)
  const [palette, setPalette] = useState(false)
  const [remind, setRemind] = useState(false)
  const [tagInput, setTagInput] = useState<string | null>(null)
  const [attachMenu, setAttachMenu] = useState(false)
  const [voice, setVoice] = useState(p.open === 'voice')
  const [sketch, setSketch] = useState<{ base?: Attachment } | null>(p.open === 'draw' ? {} : null)
  const [viewing, setViewing] = useState<Attachment | null>(null)
  const [folderPick, setFolderPick] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const photoIn = useRef<HTMLInputElement>(null)
  const cameraIn = useRef<HTMLInputElement>(null)
  const fileIn = useRef<HTMLInputElement>(null)
  const body = useRef<LineEditorHandle>(null)
  const titleRef = useRef<HTMLTextAreaElement>(null)
  const latest = useRef(draft)
  latest.current = draft
  const saveTimer = useRef<number>(undefined)
  const dirty = useRef(false)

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

  const changeLines = (ls: Line[]) => {
    setLines(ls)
    update({ body: serialize(ls) })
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
      if (!n.title.trim() && !n.body.trim() && !n.deletedAt && n.tags.length === 0 && !n.attachments?.length) p.destroy(n.id)
      else flush()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Focus once when a new note opens. (This used to re-run after every autosave, which
  // jumped the cursor to the start while typing and made text come out backwards.)
  useEffect(() => {
    if (p.open === 'new') {
      if (p.note.body) body.current?.focusStart()
      else titleRef.current?.focus()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useLayoutEffect(() => {
    const el = titleRef.current
    if (el) { el.style.height = 'auto'; el.style.height = el.scrollHeight + 'px' }
  }, [draft.title])

  const back = () => {
    flush()
    if (pushed > 0) history.back()
    else go('', true)
  }

  const addTag = (raw: string) => {
    const t = raw.trim().replace(/^#/, '').replace(/\s+/g, '-').toLowerCase()
    if (t && !draft.tags.includes(t)) update({ tags: [...draft.tags, t] })
    setTagInput(null)
  }

  const setReminder = (at: number | null) => {
    update({ remindAt: at, reminded: false })
    if (at) askNotify()
  }

  const atts = draft.attachments ?? []
  const addAtts = (list: Attachment[]) => {
    if (!list.length) return
    update({ attachments: [...(latest.current.attachments ?? []), ...list] })
    flush()
  }
  const removeAtt = (a: Attachment) => {
    update({ attachments: (latest.current.attachments ?? []).filter((x) => x.id !== a.id) })
    flush()
    p.showToast({
      msg: a.kind === 'audio' ? 'Voice note removed' : a.kind === 'file' ? 'File removed' : a.kind === 'drawing' ? 'Drawing removed' : 'Photo removed',
      action: { label: 'Undo', run: () => addAtts([a]) },
    })
  }
  const addFiles = async (files: FileList | null, asFile = false) => {
    if (!files?.length) return
    setBusy('Adding…')
    try {
      const out: Attachment[] = []
      for (const f of Array.from(files)) {
        if (f.size > 50 * 1024 * 1024) { p.showToast({ msg: `${f.name} is too big (50 MB max)` }); continue }
        const isImg = !asFile && f.type.startsWith('image/')
        const blob = isImg ? await compressImage(f) : f
        out.push(await saveAttachment(blob, isImg ? 'image' : 'file', f.name || (isImg ? 'Photo.jpg' : 'File')))
      }
      addAtts(out)
    } catch {
      p.showToast({ msg: "Couldn't add that file. Your phone may be out of space." })
    } finally {
      setBusy(null)
    }
  }
  const addText = (t: string) => {
    const ls = lines.length === 1 && !lines[0].text ? [] : lines
    changeLines([...ls, { kind: 'p', checked: false, indent: 0, text: t.charAt(0).toUpperCase() + t.slice(1) }])
    flush()
  }

  const suggestions = p.allTags.filter((t) => !draft.tags.includes(t) && (!tagInput || t.includes(tagInput.toLowerCase().replace(/^#/, '')))).slice(0, 6)
  const words = draft.body.trim() ? draft.body.replace(/^\s*([-*] (\[[ xX]\] )?|#+ |\d+[.)] )/gm, '').trim().split(/\s+/).length : 0
  const overdue = !!draft.remindAt && draft.remindAt < Date.now()

  return (
    <div className="editor" data-color={draft.color ?? 'none'}>
      <header className="ed-bar">
        <button className="icon-btn" onClick={back} aria-label="Back"><IconBack size={26} /></button>
        <div className="spacer" />
        <button className={'icon-btn' + (draft.pinned ? ' accent' : '')} onClick={() => update({ pinned: !draft.pinned })} aria-label={draft.pinned ? 'Unpin' : 'Pin'} aria-pressed={draft.pinned}>
          <IconPin />
        </button>
        <button className={'icon-btn' + (draft.remindAt ? ' accent' : '')} onClick={() => setRemind(true)} aria-label="Reminder"><IconBell /></button>
        <button className="icon-btn" onClick={() => setAttachMenu(true)} aria-label="Add photo, drawing, voice or file"><IconClip /></button>
        <button className="icon-btn" onClick={() => setPalette(true)} aria-label="Note colour"><IconPalette /></button>
        <button className="icon-btn" onClick={() => setMenu(true)} aria-label="More"><IconMore /></button>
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
              body.current?.focusStart()
            }
          }}
          onFocus={() => setTyping(true)}
          onBlur={() => setTyping(false)}
        />
        <div className="ed-meta">
          <span>Edited {when(draft.updatedAt)}</span>
          <button className="folder-chip" onClick={() => setFolderPick(true)}>
            <IconFolder size={14} /> {draft.folder ?? 'No folder'}
          </button>
          {draft.archived && <span className="folder-chip static"><IconArchive size={14} /> Archived</span>}
          {draft.remindAt && (
            <button className={'remind-chip' + (overdue ? ' due' : '')} onClick={() => setRemind(true)}>
              <IconBell size={14} /> {reminderLabel(draft.remindAt)}
            </button>
          )}
        </div>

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
              onBlur={(e) => { const v = e.currentTarget.value; setTimeout(() => { if (v.trim()) addTag(v); else setTagInput(null) }, 150) }}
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

        <Attachments items={atts} onRemove={removeAtt} onOpen={(a) => (a.kind === 'file' ? openFile(a) : setViewing(a))} />

        <LineEditor ref={body} lines={lines} onChange={changeLines} onFocusChange={setTyping} placeholder="Start writing…" />
      </div>
      <input ref={photoIn} type="file" accept="image/*" multiple hidden onChange={(e) => { addFiles(e.target.files); e.target.value = '' }} />
      <input ref={cameraIn} type="file" accept="image/*" capture="environment" hidden onChange={(e) => { addFiles(e.target.files); e.target.value = '' }} />
      <input ref={fileIn} type="file" multiple hidden onChange={(e) => { addFiles(e.target.files, true); e.target.value = '' }} />

      {typing && (
        <div className="fmt-bar" onPointerDown={(e) => e.preventDefault()} onMouseDown={(e) => e.preventDefault()}>
          <button onClick={() => body.current?.setKind('todo')} aria-label="Checklist" className="accent"><IconChecklist /></button>
          <button onClick={() => body.current?.setKind('ul')} aria-label="Bullet list"><IconList /></button>
          <button onClick={() => body.current?.setKind('ol')} aria-label="Numbered list"><IconNumbered /></button>
          <button onClick={() => body.current?.setKind('h')} aria-label="Heading"><b>H</b></button>
          <button onClick={() => body.current?.wrap('**', 'bold')} aria-label="Bold"><b>B</b></button>
          <button onClick={() => body.current?.wrap('*', 'italic')} aria-label="Italic"><i style={{ fontFamily: 'Georgia, serif' }}>I</i></button>
          <button onClick={() => { flush(); setVoice(true) }} aria-label="Voice"><IconMic /></button>
          <button className="fmt-done" onClick={() => { flush(); (document.activeElement as HTMLElement)?.blur(); setTyping(false) }} aria-label="Done"><IconCheck /></button>
        </div>
      )}

      {attachMenu && (
        <Sheet title="Add to note" onClose={() => setAttachMenu(false)}>
          <div className="add-grid">
            <button onClick={() => { setAttachMenu(false); cameraIn.current?.click() }}><IconCamera size={26} /><span>Camera</span></button>
            <button onClick={() => { setAttachMenu(false); photoIn.current?.click() }}><IconImage size={26} /><span>Photos</span></button>
            <button onClick={() => { setAttachMenu(false); setSketch({}) }}><IconBrush size={26} /><span>Drawing</span></button>
            <button onClick={() => { setAttachMenu(false); setVoice(true) }}><IconMic size={26} /><span>Voice</span></button>
            <button onClick={() => { setAttachMenu(false); fileIn.current?.click() }}><IconFile size={26} /><span>File</span></button>
          </div>
        </Sheet>
      )}

      {voice && <VoiceSheet onClose={() => setVoice(false)} onAudio={(a) => addAtts([a])} onText={addText} />}

      {sketch && (
        <SketchPad
          base={sketch.base}
          onClose={() => setSketch(null)}
          onSave={async (blob) => {
            const old = sketch.base
            const a = await saveAttachment(blob, 'drawing', `Drawing ${new Date().toLocaleDateString()}.png`)
            const list = latest.current.attachments ?? []
            update({ attachments: old ? list.map((x) => (x.id === old.id ? a : x)) : [...list, a] })
            flush()
            if (old) { db.removeFile(old.id); forgetUrl(old.id) }
            setSketch(null)
          }}
        />
      )}

      {viewing && (
        <Viewer
          a={viewing}
          onClose={() => setViewing(null)}
          onDelete={() => { removeAtt(viewing); setViewing(null) }}
          onEdit={viewing.kind === 'drawing' ? () => { setSketch({ base: viewing }); setViewing(null) } : undefined}
        />
      )}

      {folderPick && (
        <FolderSheet value={draft.folder ?? null} folders={p.folders} onClose={() => setFolderPick(false)} onNew={p.addFolder}
          onPick={(f) => { update({ folder: f }); setFolderPick(false) }} />
      )}

      {busy && <div className="busy" role="status"><div className="spinner" />{busy}</div>}

      {remind && <ReminderSheet note={draft} onSet={setReminder} onClose={() => setRemind(false)} />}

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
          <button className="sheet-row" onClick={() => { setMenu(false); setRemind(true) }}>
            <span>{draft.remindAt ? 'Change reminder' : 'Remind me'}</span><IconBell size={20} />
          </button>
          <button className="sheet-row" onClick={() => { setMenu(false); setTagInput('') }}>
            <span>Add tag</span><IconTag size={20} />
          </button>
          <button className="sheet-row" onClick={() => { setMenu(false); setFolderPick(true) }}>
            <span>Move to folder<small>{draft.folder ?? 'No folder'}</small></span><IconFolder size={20} />
          </button>
          <button className="sheet-row" onClick={() => { shareNote(draft); setMenu(false) }}>
            <span>Share as text</span><IconShare size={20} />
          </button>
          <button className="sheet-row" onClick={async () => { flush(); setMenu(false); setBusy('Making PDF…'); try { await sharePdf(latest.current) } finally { setBusy(null) } }}>
            <span>Share as PDF</span><IconPdf size={20} />
          </button>
          <button className="sheet-row" onClick={() => { flush(); setMenu(false); const n = latest.current; p.archive(n, !n.archived); if (!n.archived) back(); else setDraft({ ...n, archived: false }) }}>
            <span>{draft.archived ? 'Unarchive' : 'Archive'}</span><IconArchive size={20} />
          </button>
          <div className="sheet-info">
            Created {new Date(draft.createdAt).toLocaleString()}<br />
            {words} words{atts.length ? ` · ${atts.length} attachment${atts.length === 1 ? '' : 's'}` : ''}
          </div>
          <button className="sheet-row danger" onClick={() => { flush(); setMenu(false); p.trash(latest.current); go('', true) }}>
            <span>Move to trash</span><IconTrash size={20} />
          </button>
        </Sheet>
      )}
    </div>
  )
}

function ReminderSheet({ note, onSet, onClose }: { note: Note; onSet: (at: number | null) => void; onClose: () => void }) {
  const [custom, setCustom] = useState(() => toLocalInput(note.remindAt ?? Date.now() + 3600000))
  const at = note.remindAt
  return (
    <Sheet title={at ? 'Reminder' : 'Remind me'} onClose={onClose}>
      {at ? (
        <>
          <div className="remind-now"><IconBell size={20} /><span>{reminderLabel(at)}</span></div>
          <a className="sheet-row" href={calendarLink(note, at)} target="_blank" rel="noopener">
            <span>Add to Google Calendar<small>For an alarm even when Notes is closed</small></span><IconCalendar size={20} />
          </a>
          <button className="sheet-row danger" onClick={() => onSet(null)}>
            <span>Remove reminder</span><IconX size={20} />
          </button>
          <div className="group-label tight">Change to</div>
        </>
      ) : null}
      <div className="picks">
        {quickPicks().map((q) => (
          <button key={q.label} className="pick" onClick={() => onSet(q.at)}>
            <b>{q.label}</b><span>{reminderLabel(q.at)}</span>
          </button>
        ))}
      </div>
      <div className="custom-time">
        <input type="datetime-local" value={custom} onChange={(e) => setCustom(e.target.value)} aria-label="Pick a date and time" />
        <button className="btn primary" onClick={() => { const t = new Date(custom).getTime(); if (t) onSet(t) }}>Set</button>
      </div>
    </Sheet>
  )
}

function LockSettings({ lock, setLock, showToast }: { lock: LockConfig | null; setLock: (c: LockConfig | null) => void; showToast: (t: Toast) => void }) {
  const [setup, setSetup] = useState<null | { step: 1 | 2; first?: string; err: number }>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [confirmOff, setConfirmOff] = useState(false)
  const [bioOk, setBioOk] = useState(false)
  useEffect(() => { if (!isNative) biometricsAvailable().then(setBioOk) }, [])

  const run = async (label: string, fn: () => Promise<void>) => {
    setBusy(label)
    try { await fn() } finally { setBusy(null) }
  }

  const toggleBio = () => run('Setting up fingerprint…', async () => {
    const key = db.getDataKey()
    if (!lock || !key) return
    if (lock.wrapBio) {
      const next = { ...lock, credId: null, bioSalt: null, wrapBio: null }
      writeLock(next); setLock(next)
      return
    }
    try {
      setLock(await enrollBiometric(lock, key))
      showToast({ msg: 'Fingerprint unlock is on' })
    } catch (e) {
      showToast({ msg: e instanceof Error && e.message === 'no-prf' ? "This phone can't unlock encrypted notes with a fingerprint. Use your PIN." : 'Fingerprint setup was cancelled' })
    }
  })

  const AFTER: [number, string][] = [[0, 'Right away'], [60, '1 min'], [300, '5 min']]

  return (
    <>
      <div className="group-label">Security</div>
      <div className="group">
        {!lock ? (
          <button className="group-row" onClick={() => setSetup({ step: 1, err: 0 })}>
            <span className="row-ic"><IconLock size={20} /></span><span className="grow">Lock and encrypt with a PIN</span>
          </button>
        ) : (
          <>
            <div className="group-row static"><span className="row-ic"><IconLock size={20} /></span><span className="grow">Locked and encrypted</span></div>
            {bioOk && (
              <button className="group-row" onClick={toggleBio} role="switch" aria-checked={!!lock.wrapBio}>
                <span>Unlock with fingerprint</span><span className={'switch' + (lock.wrapBio ? ' on' : '')} />
              </button>
            )}
            <div className="group-row static col">
              <span>Lock again after leaving the app</span>
              <div className="seg mini">
                {AFTER.map(([v, l]) => (
                  <button key={v} className={lock.after === v ? 'on' : ''} onClick={() => { const n = { ...lock, after: v }; writeLock(n); setLock(n) }}>{l}</button>
                ))}
              </div>
            </div>
            <button className="group-row" onClick={() => setSetup({ step: 1, err: 0 })}><span>Change PIN</span></button>
            <button className="group-row danger-text" onClick={() => setConfirmOff(true)}><span>Turn off lock and encryption</span></button>
          </>
        )}
      </div>
      <p className="foot-note">
        {lock
          ? 'Your notes are stored encrypted on this phone. Without your PIN nobody can read them, and that includes you: a forgotten PIN means erasing your notes. Backups you export are not encrypted, so keep them somewhere private.'
          : 'Turn this on to lock the app and store your notes encrypted with your PIN.'}
      </p>

      {setup && (
        <Sheet title={setup.step === 1 ? 'Choose a 6-digit PIN' : 'Enter it again'} onClose={() => setSetup(null)}>
          {setup.err > 0 && setup.step === 1 && <p className="sheet-info center">The PINs didn't match. Try again.</p>}
          <PinPad
            key={setup.step}
            length={6}
            error={setup.step === 1 ? 0 : setup.err}
            onDone={(pin) => {
              if (setup.step === 1) setSetup({ step: 2, first: pin, err: setup.err })
              else if (pin !== setup.first) setSetup({ step: 1, err: setup.err + 1 })
              else {
                setSetup(null)
                run(lock ? 'Changing PIN…' : 'Encrypting your notes…', async () => {
                  if (lock) {
                    setLock(await changePin(lock, db.getDataKey()!, pin))
                    showToast({ msg: 'PIN changed' })
                  } else {
                    const { cfg, key } = await enableLock(pin)
                    db.setDataKey(key)
                    setLock(cfg)
                    showToast({ msg: 'Lock is on. Your notes are encrypted.' })
                  }
                })
              }
            }}
          />
        </Sheet>
      )}

      {confirmOff && lock && (
        <Sheet title="Turn off the lock?" onClose={() => setConfirmOff(false)}>
          <p className="sheet-info">Anyone with your phone will be able to open Notes, and your notes will be stored without encryption.</p>
          <button className="btn danger block" onClick={() => {
            setConfirmOff(false)
            run('Decrypting your notes…', async () => {
              await disableLock(db.getDataKey()!)
              db.setDataKey(null)
              setLock(null)
              showToast({ msg: 'Lock and encryption are off' })
            })
          }}>Turn off</button>
          <button className="btn ghost block" onClick={() => setConfirmOff(false)}>Keep it on</button>
        </Sheet>
      )}

      {busy && <div className="busy" role="status"><div className="spinner" />{busy}</div>}
    </>
  )
}

async function sharePdf(n: Note) {
  const { notePdf } = await import('./pdf')
  const blob = await notePdf(n)
  const name = (n.title || 'Note').replace(/[\\/:*?"<>|]+/g, '-').slice(0, 60) + '.pdf'
  await shareBlob(blob, name)
}

async function shareNote(n: Note) {
  const text = (n.title ? n.title + '\n\n' : '') + n.body
  try {
    if (isNative) return await shareText(n.title || 'Note', text)
    if (navigator.share) await navigator.share({ title: n.title || 'Note', text })
    else await navigator.clipboard.writeText(text)
  } catch {
    /* user cancelled */
  }
}

/* ---------- Trash ---------- */

function TrashScreen({ notes, save, destroy, showToast }: { notes: Note[]; save: (n: Note) => void; destroy: (id: string) => void; showToast: (t: Toast) => void }) {
  const [confirm, setConfirm] = useState<null | 'all' | Note>(null)
  const [peek, setPeek] = useState<Note | null>(null)
  const restore = (n: Note) => { save({ ...n, deletedAt: null }); showToast({ msg: 'Note restored', action: { label: 'Open', run: () => go('note/' + n.id) } }) }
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
            <div className="card trash-card" key={n.id} data-color={n.color ?? 'none'}>
              <button className="trash-peek" onClick={() => setPeek(n)}>
                <div className="card-title">{n.title || <span className="muted">Untitled</span>}</div>
                {n.body && <div className="card-body">{preview(n.body).slice(0, 160)}</div>}
              </button>
              <div className="card-foot">
                <span className="date">{db.daysLeft(n) <= 3 ? <b className="soon">{db.daysLeft(n)} {db.daysLeft(n) === 1 ? 'day' : 'days'} left</b> : `${db.daysLeft(n)} days left`}{n.attachments?.length ? ` · ${n.attachments.length} attached` : ''}</span>
                <div className="row-actions">
                  <button className="pill" onClick={() => restore(n)}>
                    <IconRestore size={16} /> Restore
                  </button>
                  <button className="pill danger" onClick={() => setConfirm(n)} aria-label="Delete forever"><IconX size={16} /></button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
      {peek && (
        <Sheet title={peek.title || 'Untitled'} onClose={() => setPeek(null)}>
          <div className="peek-body">{peek.body ? preview(peek.body) : <span className="muted">No text</span>}</div>
          <p className="sheet-info">Deleted {when(peek.deletedAt ?? 0)} · gone for good in {db.daysLeft(peek)} days</p>
          <button className="btn primary block" onClick={() => { restore(peek); setPeek(null) }}>Restore</button>
          <button className="btn ghost block" onClick={() => { setConfirm(peek); setPeek(null) }}>Delete forever</button>
        </Sheet>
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

function SettingsScreen(p: { lock: LockConfig | null; setLock: (c: LockConfig | null) => void; accent: Accent; setAccent: (a: Accent) => void; theme: Theme; setTheme: (t: Theme) => void; sort: SortKey; setSort: (s: SortKey) => void; notes: Note[]; setNotes: (n: Note[]) => void; showToast: (t: Toast) => void; folders: string[]; setFolders: (f: string[] | ((l: string[]) => string[])) => void; save: (n: Note) => void }) {
  const file = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [manage, setManage] = useState(false)
  const [lastBackup, setLastBackup] = useState(() => Number(localStorage.getItem(BACKUP_KEY)) || 0)

  const exportAll = async () => {
    setBusy('Packing your notes…')
    try {
      // Photos, drawings and recordings go into the same file, so one file restores everything.
      const files: { id: string; mime: string; data: string }[] = []
      for (const a of p.notes.flatMap((n) => n.attachments ?? [])) {
        const blob = await db.getFile(a.id).catch(() => null)
        if (blob) files.push({ id: a.id, mime: blob.type, data: b64(await blob.arrayBuffer()) })
      }
      const data = JSON.stringify({ app: 'notes', version: 2, exportedAt: new Date().toISOString(), folders: folderList(p.folders, p.notes), notes: p.notes, files })
      const name = `notes-backup-${new Date().toISOString().slice(0, 10)}.json`
      setBusy(null)
      await shareBlob(new Blob([data], { type: 'application/json' }), name)
      localStorage.setItem(BACKUP_KEY, String(Date.now()))
      setLastBackup(Date.now())
      p.showToast({ msg: `Backed up ${p.notes.length} notes${files.length ? ` and ${files.length} files` : ''}` })
    } catch {
      p.showToast({ msg: 'Backup was cancelled' })
    } finally {
      setBusy(null)
    }
  }

  const importFile = async (f: File) => {
    setBusy('Restoring…')
    try {
      const text = await f.text()
      const incoming = db.parseBackup(text)
      const raw = JSON.parse(text)
      const byId = new Map(p.notes.map((n) => [n.id, n]))
      const toWrite = incoming.filter((n) => !byId.has(n.id) || byId.get(n.id)!.updatedAt < n.updatedAt)
      const wanted = new Set(toWrite.flatMap((n) => n.attachments?.map((a) => a.id) ?? []))
      for (const fl of Array.isArray(raw?.files) ? raw.files : []) {
        if (fl && wanted.has(fl.id) && typeof fl.data === 'string') await db.putFile(fl.id, new Blob([unb64(fl.data)], { type: String(fl.mime || '') }))
      }
      await db.putMany(toWrite)
      if (Array.isArray(raw?.folders)) p.setFolders((l) => [...new Set([...l, ...raw.folders.map(String)])])
      p.setNotes(await db.getAll())
      p.showToast({ msg: toWrite.length ? `Restored ${toWrite.length} notes` : 'Everything was already up to date' })
    } catch (e) {
      p.showToast({ msg: e instanceof Error && e.message.includes('backup') ? e.message : 'Could not read that file' })
    } finally {
      setBusy(null)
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

      <LockSettings lock={p.lock} setLock={p.setLock} showToast={p.showToast} />

      <div className="group-label">Backup</div>
      <div className="group">
        <button className="group-row" onClick={exportAll}>
          <span className="row-ic"><IconUpload size={20} /></span>
          <span className="grow">Back up now<small>{lastBackup ? `Last backup ${when(lastBackup)}` : 'Never backed up'}</small></span>
        </button>
        <button className="group-row" onClick={() => file.current?.click()}>
          <span className="row-ic"><IconDownload size={20} /></span><span className="grow">Restore from a backup</span>
        </button>
        <input ref={file} type="file" accept="application/json,.json" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) importFile(f); e.target.value = '' }} />
      </div>
      <p className="foot-note">Your notes live only on this phone. "Back up now" makes one file with every note, photo, drawing and recording. On your phone, pick <b>Drive</b> in the share menu to keep it in Google Drive. To restore, download that file and pick it with "Restore from a backup".{p.lock ? ' Backups are not encrypted, so keep them private.' : ''}</p>

      <div className="group-label">Folders and tags</div>
      <div className="group">
        <button className="group-row" onClick={() => setManage(true)}>
          <span className="row-ic"><IconFolder size={20} /></span><span className="grow">Rename or delete folders and tags</span>
        </button>
      </div>
      {manage && <ManageSheet notes={p.notes} folders={folderList(p.folders, p.notes)} setFolders={p.setFolders} save={p.save} onClose={() => setManage(false)} />}
      {busy && <div className="busy" role="status"><div className="spinner" />{busy}</div>}

      <div className="group-label">About</div>
      <div className="group">
        <div className="group-row static"><span>Notes</span><span className="muted">{active}</span></div>
        <div className="group-row static"><span>Archived</span><span className="muted">{p.notes.filter((n) => !n.deletedAt && n.archived).length}</span></div>
        <div className="group-row static"><span>In trash</span><span className="muted">{p.notes.length - active}</span></div>
      </div>
    </>
  )
}

/* ---------- folders and tags ---------- */

function ManageSheet({ notes, folders, setFolders, save, onClose }: { notes: Note[]; folders: string[]; setFolders: (f: string[] | ((l: string[]) => string[])) => void; save: (n: Note) => void; onClose: () => void }) {
  const [edit, setEdit] = useState<null | { kind: 'folder' | 'tag'; name: string }>(null)
  const [del, setDel] = useState<null | { kind: 'folder' | 'tag'; name: string }>(null)
  const tags = allTags(notes)
  const count = (kind: 'folder' | 'tag', name: string) => notes.filter((n) => !n.deletedAt && (kind === 'folder' ? n.folder === name : n.tags.includes(name))).length

  const rename = (kind: 'folder' | 'tag', from: string, to: string) => {
    if (kind === 'folder') {
      setFolders((l) => [...new Set(l.map((f) => (f === from ? to : f)).concat(to))])
      for (const n of notes) if (n.folder === from) save({ ...n, folder: to })
    } else {
      for (const n of notes) if (n.tags.includes(from)) save({ ...n, tags: [...new Set(n.tags.map((t) => (t === from ? to : t)))] })
    }
  }
  const remove = (kind: 'folder' | 'tag', name: string) => {
    if (kind === 'folder') {
      setFolders((l) => l.filter((f) => f !== name))
      for (const n of notes) if (n.folder === name) save({ ...n, folder: null })
    } else {
      for (const n of notes) if (n.tags.includes(name)) save({ ...n, tags: n.tags.filter((t) => t !== name) })
    }
  }

  if (edit)
    return (
      <NameSheet title={`Rename ${edit.kind}`} placeholder={edit.kind === 'folder' ? 'Folder name' : 'tag name'} initial={edit.name} onClose={() => setEdit(null)}
        cleanup={edit.kind === 'tag' ? (v) => v.trim().replace(/^#/, '').replace(/\s+/g, '-').toLowerCase().slice(0, 40) : undefined}
        onSave={(v) => { if (v !== edit.name) rename(edit.kind, edit.name, v); setEdit(null) }} />
    )
  if (del)
    return (
      <Sheet title={`Delete ${del.kind === 'folder' ? 'folder' : '#' + del.name}?`} onClose={() => setDel(null)}>
        <p className="sheet-info">
          {del.kind === 'folder'
            ? `The ${count('folder', del.name)} notes in "${del.name}" stay, they just won't be in a folder any more.`
            : `The tag is taken off ${count('tag', del.name)} notes. The notes stay.`}
        </p>
        <button className="btn danger block" onClick={() => { remove(del.kind, del.name); setDel(null) }}>Delete {del.kind}</button>
        <button className="btn ghost block" onClick={() => setDel(null)}>Cancel</button>
      </Sheet>
    )
  return (
    <Sheet title="Folders and tags" onClose={onClose}>
      <div className="manage">
        <div className="group-label tight">Folders</div>
        {folders.length === 0 && <p className="sheet-info">No folders yet. Make one with "+ Folder" on the notes screen.</p>}
        {folders.map((f) => (
          <div key={f} className="manage-row">
            <IconFolder size={18} /><span className="grow">{f}<small>{count('folder', f)} notes</small></span>
            <button className="icon-btn" onClick={() => setEdit({ kind: 'folder', name: f })} aria-label={`Rename ${f}`}><IconEdit size={18} /></button>
            <button className="icon-btn" onClick={() => setDel({ kind: 'folder', name: f })} aria-label={`Delete ${f}`}><IconTrash size={18} /></button>
          </div>
        ))}
        <div className="group-label tight">Tags</div>
        {tags.length === 0 && <p className="sheet-info">No tags yet. Add one from inside a note.</p>}
        {tags.map((t) => (
          <div key={t} className="manage-row">
            <IconTag size={18} /><span className="grow">#{t}<small>{count('tag', t)} notes</small></span>
            <button className="icon-btn" onClick={() => setEdit({ kind: 'tag', name: t })} aria-label={`Rename ${t}`}><IconEdit size={18} /></button>
            <button className="icon-btn" onClick={() => setDel({ kind: 'tag', name: t })} aria-label={`Delete ${t}`}><IconTrash size={18} /></button>
          </div>
        ))}
      </div>
    </Sheet>
  )
}
