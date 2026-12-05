import { Capacitor } from '@capacitor/core'
import type { Note } from './types'

/** True inside the Android app (APK), false in the browser/PWA. */
export const isNative = Capacitor.isNativePlatform()

const nid = (id: string) => {
  let h = 0
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) | 0
  return Math.abs(h) % 2000000000 + 1
}

export async function nativeAskNotify() {
  const { LocalNotifications } = await import('@capacitor/local-notifications')
  const p = await LocalNotifications.checkPermissions()
  if (p.display !== 'granted') await LocalNotifications.requestPermissions()
}

/** Keeps Android's scheduled alarms in step with the notes' reminders. */
export async function syncNativeReminders(notes: Note[]) {
  const { LocalNotifications } = await import('@capacitor/local-notifications')
  const now = Date.now()
  const want = notes.filter((n) => n.remindAt && n.remindAt > now && !n.reminded && !n.deletedAt)
  const pending = (await LocalNotifications.getPending()).notifications
  const key = (n: Note) => `${nid(n.id)}@${n.remindAt}`
  const wantKeys = new Set(want.map(key))
  const have = new Set(pending.map((p) => `${p.id}@${(p.extra as { at?: number })?.at}`))
  const cancel = pending.filter((p) => !wantKeys.has(`${p.id}@${(p.extra as { at?: number })?.at}`))
  if (cancel.length) await LocalNotifications.cancel({ notifications: cancel.map((p) => ({ id: p.id })) })
  const add = want.filter((n) => !have.has(key(n)))
  if (!add.length) return
  const priv = !!localStorage.getItem('notes.lock') // with the lock on, keep note text off the lock screen
  await LocalNotifications.schedule({
    notifications: add.map((n) => ({
      id: nid(n.id),
      title: priv ? 'Note reminder' : n.title || 'Note reminder',
      body: priv ? 'Open Notes to see it' : n.body.replace(/^\s*[-*] \[[ xX]\] /gm, '• ').replace(/^#+ /gm, '').slice(0, 140) || 'Tap to open',
      schedule: { at: new Date(n.remindAt!), allowWhileIdle: true },
      smallIcon: 'ic_stat_notes',
      extra: { noteId: n.id, at: n.remindAt },
    })),
  })
}

export async function onNotificationTap(cb: (noteId: string) => void) {
  const { LocalNotifications } = await import('@capacitor/local-notifications')
  LocalNotifications.addListener('localNotificationActionPerformed', (e) => {
    const id = (e.notification.extra as { noteId?: string })?.noteId
    if (id) cb(id)
  })
}

export async function onBackButton(cb: () => void) {
  const { App } = await import('@capacitor/app')
  App.addListener('backButton', cb)
}

export async function exitApp() {
  const { App } = await import('@capacitor/app')
  App.minimizeApp()
}

export async function setStatusBar(dark: boolean) {
  const { StatusBar, Style } = await import('@capacitor/status-bar')
  try {
    await StatusBar.setStyle({ style: dark ? Style.Dark : Style.Light })
    await StatusBar.setBackgroundColor({ color: dark ? '#0e0e10' : '#f7f5f0' })
  } catch { /* ignore */ }
}

/** Saves a file by handing it to Android's share sheet (Drive, Files, WhatsApp...). */
export async function shareFile(name: string, text: string) {
  const { Filesystem, Directory, Encoding } = await import('@capacitor/filesystem')
  const { Share } = await import('@capacitor/share')
  const r = await Filesystem.writeFile({ path: name, data: text, directory: Directory.Cache, encoding: Encoding.UTF8 })
  await Share.share({ title: name, files: [r.uri] })
}

export async function shareText(title: string, text: string) {
  const { Share } = await import('@capacitor/share')
  await Share.share({ title, text })
}

/** Shares a binary file (photo, PDF, recording) through Android's share sheet. */
export async function shareBinary(name: string, blob: Blob) {
  const { Filesystem, Directory } = await import('@capacitor/filesystem')
  const { Share } = await import('@capacitor/share')
  const data = await new Promise<string>((res, rej) => {
    const r = new FileReader()
    r.onload = () => res(String(r.result).split(',')[1] ?? '')
    r.onerror = rej
    r.readAsDataURL(blob)
  })
  const safe = name.replace(/[\\/:*?"<>|]+/g, '-')
  const f = await Filesystem.writeFile({ path: safe, data, directory: Directory.Cache })
  await Share.share({ title: name, files: [f.uri] })
}

/* ---------- home screen widget (Android) ---------- */

interface WidgetPlugin {
  update(o: { json: string }): Promise<void>
}
let widget: WidgetPlugin | null = null

/** Sends the pinned notes to the home screen widget. With the lock on, titles stay hidden. */
export async function updateWidget(notes: Note[], locked: boolean) {
  if (!isNative) return
  if (!widget) {
    const { registerPlugin } = await import('@capacitor/core')
    widget = registerPlugin<WidgetPlugin>('NotesWidget')
  }
  const pinned = notes
    .filter((n) => n.pinned && !n.deletedAt && !n.archived)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, 6)
    .map((n) => ({ id: n.id, title: n.title || firstLine(n.body) || 'Untitled', color: n.color ?? 'none' }))
  await widget.update({ json: JSON.stringify({ locked, pinned }) }).catch(() => {})
}

const firstLine = (b: string) => b.split('\n').map((l) => l.replace(/^\s*([-*] (\[[ xX]\] )?|#+ |\d+[.)] )/, '').trim()).find(Boolean)?.slice(0, 60) ?? ''

/** Links from the widget: com.rohit.notes://new, ://voice, ://note/<id> */
export async function onAppLink(cb: (path: string) => void) {
  const { App } = await import('@capacitor/app')
  const handle = (url?: string) => {
    if (!url || !url.startsWith('com.rohit.notes://')) return
    cb(url.slice('com.rohit.notes://'.length))
  }
  App.addListener('appUrlOpen', (e) => handle(e.url))
  const launch = await App.getLaunchUrl()
  handle(launch?.url)
}
