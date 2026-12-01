import type { Note } from './types'
import { isNative, nativeAskNotify } from './native'

export function reminderLabel(ts: number) {
  const d = new Date(ts)
  const now = new Date()
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
  const diff = Math.round((day(d) - day(now)) / 86400000)
  if (diff === 0) return `Today, ${time}`
  if (diff === 1) return `Tomorrow, ${time}`
  if (diff === -1) return `Yesterday, ${time}`
  if (diff > 1 && diff < 7) return `${d.toLocaleDateString([], { weekday: 'short' })}, ${time}`
  return `${d.toLocaleDateString([], { day: 'numeric', month: 'short' })}, ${time}`
}

/** Quick picks shown in the reminder sheet. */
export function quickPicks(): { label: string; at: number }[] {
  const now = new Date()
  const at = (days: number, h: number) => { const d = new Date(now); d.setDate(d.getDate() + days); d.setHours(h, 0, 0, 0); return d.getTime() }
  const picks = [{ label: 'In 1 hour', at: now.getTime() + 3600000 }]
  if (now.getHours() < 17) picks.push({ label: 'This evening', at: at(0, 18) })
  picks.push({ label: 'Tomorrow morning', at: at(1, 9) })
  const toMon = ((8 - now.getDay()) % 7) || 7
  picks.push({ label: 'Next Monday', at: at(toMon, 9) })
  return picks
}

/** Value for <input type="datetime-local"> in local time. */
export function toLocalInput(ts: number) {
  const d = new Date(ts - new Date(ts).getTimezoneOffset() * 60000)
  return d.toISOString().slice(0, 16)
}

/** Google Calendar "add event" link: the calendar app gives a reliable alarm even when Notes is closed. */
export function calendarLink(n: Note, at: number) {
  const f = (t: number) => new Date(t).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')
  const url = location.origin + location.pathname + '#/note/' + n.id
  const details = (n.body.slice(0, 600) + '\n\nOpen note: ' + url).trim()
  const q = new URLSearchParams({ action: 'TEMPLATE', text: n.title || 'Note reminder', dates: `${f(at)}/${f(at + 15 * 60000)}`, details })
  return 'https://calendar.google.com/calendar/render?' + q.toString()
}

export async function askNotify() {
  try {
    if (isNative) return await nativeAskNotify()
    if ('Notification' in window && Notification.permission === 'default') await Notification.requestPermission()
  } catch { /* ignore */ }
}

export async function notify(n: Note) {
  if (isNative) return false // Android alarms are scheduled ahead of time instead
  const priv = !!localStorage.getItem('notes.lock') // with the lock on, don't show note text on the lock screen
  const title = priv ? 'Note reminder' : n.title || 'Note reminder'
  const body = priv ? 'Open Notes to see it' : n.body.replace(/^\s*[-*] \[[ xX]\] /gm, '• ').replace(/^#+ /gm, '').slice(0, 140)
  try {
    if (!('Notification' in window) || Notification.permission !== 'granted') return false
    const reg = await navigator.serviceWorker?.getRegistration()
    const opts = { body, tag: 'note-' + n.id, icon: 'icon-192.png', badge: 'icon-192.png', data: { url: location.pathname + '#/note/' + n.id } }
    if (reg) await reg.showNotification(title, opts)
    else new Notification(title, opts)
    return true
  } catch {
    return false
  }
}
