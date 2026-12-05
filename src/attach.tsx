import { useEffect, useRef, useState } from 'react'
import * as db from './db'
import type { Attachment } from './types'
import { isNative } from './native'
import { IconMic, IconPause, IconPlay, IconTrash, IconUpload, IconX, IconFile, IconUndo, IconBrush, IconEraser, IconCheck } from './icons'

/* ---------- loading stored files ---------- */

const urlCache = new Map<string, string>()

export async function fileUrl(id: string) {
  const hit = urlCache.get(id)
  if (hit) return hit
  const blob = await db.getFile(id)
  if (!blob) return null
  const url = URL.createObjectURL(blob)
  urlCache.set(id, url)
  return url
}

export function forgetUrl(id: string) {
  const u = urlCache.get(id)
  if (u) URL.revokeObjectURL(u)
  urlCache.delete(id)
}

export function useFileUrl(id: string | undefined) {
  const [url, setUrl] = useState<string | null>(() => (id ? urlCache.get(id) ?? null : null))
  useEffect(() => {
    let live = true
    if (id) fileUrl(id).then((u) => live && setUrl(u)).catch(() => {})
    else setUrl(null)
    return () => { live = false }
  }, [id])
  return url
}

export function formatSize(b: number) {
  if (b < 1024) return b + ' B'
  if (b < 1024 * 1024) return Math.round(b / 1024) + ' KB'
  return (b / 1024 / 1024).toFixed(1) + ' MB'
}

export function formatTime(s: number) {
  s = Math.max(0, Math.round(s))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/** Shrinks big phone photos so they don't fill up storage (max 1600px, JPEG). */
export async function compressImage(file: Blob): Promise<Blob> {
  if (!file.type.startsWith('image/') || file.type === 'image/gif' || file.type === 'image/svg+xml') return file
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' } as ImageBitmapOptions)
    const max = 1600
    const scale = Math.min(1, max / Math.max(bmp.width, bmp.height))
    if (scale === 1 && file.size < 600_000) return file
    const c = document.createElement('canvas')
    c.width = Math.round(bmp.width * scale)
    c.height = Math.round(bmp.height * scale)
    c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height)
    const out = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/jpeg', 0.85))
    return out && out.size < file.size ? out : file
  } catch {
    return file
  }
}

export async function saveAttachment(blob: Blob, kind: Attachment['kind'], name: string, extra: Partial<Attachment> = {}): Promise<Attachment> {
  const id = db.newId()
  await db.putFile(id, blob)
  return { id, kind, name, mime: blob.type || 'application/octet-stream', size: blob.size, createdAt: Date.now(), ...extra }
}

/* ---------- attachments shown in a note ---------- */

export function Attachments({ items, onOpen, onRemove }: { items: Attachment[]; onOpen: (a: Attachment) => void; onRemove: (a: Attachment) => void }) {
  if (!items.length) return null
  const visual = items.filter((a) => a.kind === 'image' || a.kind === 'drawing')
  const audio = items.filter((a) => a.kind === 'audio')
  const files = items.filter((a) => a.kind === 'file')
  return (
    <div className="atts">
      {visual.length > 0 && (
        <div className={'att-grid n' + Math.min(visual.length, 3)}>
          {visual.map((a) => <Thumb key={a.id} a={a} onClick={() => onOpen(a)} />)}
        </div>
      )}
      {audio.map((a) => <AudioRow key={a.id} a={a} onRemove={() => onRemove(a)} />)}
      {files.map((a) => (
        <div key={a.id} className="att-file">
          <button className="att-file-main" onClick={() => onOpen(a)}>
            <span className="att-file-ic"><IconFile size={20} /></span>
            <span className="grow"><b>{a.name}</b><small>{formatSize(a.size)}</small></span>
          </button>
          <button className="icon-btn" onClick={() => onRemove(a)} aria-label={`Remove ${a.name}`}><IconX size={18} /></button>
        </div>
      ))}
    </div>
  )
}

function Thumb({ a, onClick }: { a: Attachment; onClick: () => void }) {
  const url = useFileUrl(a.id)
  return (
    <button className={'att-thumb' + (a.kind === 'drawing' ? ' drawing' : '')} onClick={onClick} aria-label={a.kind === 'drawing' ? 'Open drawing' : 'Open photo'}>
      {url ? <img src={url} alt="" draggable={false} /> : <span className="att-ph" />}
    </button>
  )
}

function AudioRow({ a, onRemove }: { a: Attachment; onRemove: () => void }) {
  const url = useFileUrl(a.id)
  const el = useRef<HTMLAudioElement>(null)
  const [playing, setPlaying] = useState(false)
  const [t, setT] = useState(0)
  const dur = a.duration || 0
  return (
    <div className="att-audio">
      <button className="play" onClick={() => { const e = el.current; if (!e) return; if (e.paused) e.play(); else e.pause() }} aria-label={playing ? 'Pause' : 'Play voice note'}>
        {playing ? <IconPause size={20} /> : <IconPlay size={20} />}
      </button>
      <div className="grow">
        <div className="att-audio-bar"><div style={{ width: dur ? `${Math.min(100, (t / dur) * 100)}%` : '0%' }} /></div>
        <small>{playing || t ? formatTime(t) + ' / ' : ''}{formatTime(dur)} · Voice note</small>
      </div>
      <button className="icon-btn" onClick={onRemove} aria-label="Remove voice note"><IconX size={18} /></button>
      {url && (
        <audio ref={el} src={url} preload="metadata" onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)}
          onEnded={() => { setPlaying(false); setT(0) }} onTimeUpdate={(e) => setT(e.currentTarget.currentTime)} />
      )}
    </div>
  )
}

/* ---------- full-screen photo viewer ---------- */

export function Viewer({ a, onClose, onDelete, onEdit }: { a: Attachment; onClose: () => void; onDelete: () => void; onEdit?: () => void }) {
  const url = useFileUrl(a.id)
  const share = async () => {
    const blob = await db.getFile(a.id)
    if (!blob) return
    await shareBlob(blob, a.name)
  }
  return (
    <div className="viewer" role="dialog" aria-label="Photo">
      <div className="viewer-bar">
        <button className="icon-btn" onClick={onClose} aria-label="Close"><IconX size={24} /></button>
        <div className="spacer" />
        {onEdit && <button className="icon-btn" onClick={onEdit} aria-label="Edit drawing"><IconBrush size={22} /></button>}
        <button className="icon-btn" onClick={share} aria-label="Share"><IconUpload size={22} /></button>
        <button className="icon-btn" onClick={onDelete} aria-label="Delete"><IconTrash size={22} /></button>
      </div>
      <div className="viewer-body" onClick={onClose}>{url && <img src={url} alt="" className={a.kind === 'drawing' ? 'drawing' : ''} onClick={(e) => e.stopPropagation()} />}</div>
    </div>
  )
}

/** Hands a file to the share sheet (or downloads it where sharing files isn't possible). */
export async function shareBlob(blob: Blob, name: string) {
  try {
    if (isNative) {
      const { shareBinary } = await import('./native')
      return await shareBinary(name, blob)
    }
    const file = new File([blob], name, { type: blob.type })
    if (navigator.canShare?.({ files: [file] })) return await navigator.share({ files: [file], title: name })
  } catch (e) {
    if ((e as Error)?.name === 'AbortError') return
  }
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = name
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(a.href), 2000)
}

export async function openFile(a: Attachment) {
  const blob = await db.getFile(a.id)
  if (!blob) return
  await shareBlob(blob, a.name)
}

/* ---------- voice: record audio, or dictate speech to text ---------- */

type WebSR = { lang: string; continuous: boolean; interimResults: boolean; start(): void; stop(): void; onresult: ((e: any) => void) | null; onend: (() => void) | null; onerror: ((e: any) => void) | null }

function webSpeech(): (new () => WebSR) | null {
  const w = window as any
  return w.SpeechRecognition || w.webkitSpeechRecognition || null
}

export async function canDictate() {
  if (isNative) {
    try {
      const { SpeechRecognition } = await import('@capacitor-community/speech-recognition')
      return (await SpeechRecognition.available()).available
    } catch { return false }
  }
  return !!webSpeech()
}

export function VoiceSheet({ onAudio, onText, onClose }: { onAudio: (a: Attachment) => void; onText: (t: string) => void; onClose: () => void }) {
  const [mode, setMode] = useState<'pick' | 'rec' | 'dictate'>('pick')
  const [secs, setSecs] = useState(0)
  const [err, setErr] = useState('')
  const [heard, setHeard] = useState('')
  const [final, setFinal] = useState('')
  const [dictateOk, setDictateOk] = useState(false)
  const rec = useRef<MediaRecorder | null>(null)
  const stream = useRef<MediaStream | null>(null)
  const sr = useRef<WebSR | null>(null)
  const started = useRef(0)
  const finalRef = useRef('')
  const heardRef = useRef('')
  const level = useRef<HTMLDivElement>(null)

  useEffect(() => { canDictate().then(setDictateOk) }, [])

  useEffect(() => {
    if (mode === 'pick') return
    const t = setInterval(() => setSecs((Date.now() - started.current) / 1000), 250)
    return () => clearInterval(t)
  }, [mode])

  useEffect(() => () => { stopAll() }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const stopAll = () => {
    try { if (rec.current?.state === 'recording') rec.current.stop() } catch { /* ignore */ }
    stream.current?.getTracks().forEach((t) => t.stop())
    try { sr.current?.stop() } catch { /* ignore */ }
    if (isNative) import('@capacitor-community/speech-recognition').then(({ SpeechRecognition }) => { SpeechRecognition.stop().catch(() => {}); SpeechRecognition.removeAllListeners() }).catch(() => {})
  }

  const startRecording = async () => {
    setErr('')
    try {
      const s = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } })
      stream.current = s
      const type = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus', 'audio/webm'].find((t) => MediaRecorder.isTypeSupported?.(t))
      const r = new MediaRecorder(s, type ? { mimeType: type, audioBitsPerSecond: 48000 } : undefined)
      const chunks: Blob[] = []
      r.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data) }
      r.onstop = async () => {
        s.getTracks().forEach((t) => t.stop())
        const dur = (Date.now() - started.current) / 1000
        if (dur < 0.6 || !chunks.length) return
        const blob = new Blob(chunks, { type: (r.mimeType || 'audio/webm').split(';')[0] })
        const ext = blob.type.includes('mp4') ? 'm4a' : blob.type.includes('ogg') ? 'ogg' : 'webm'
        const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ').replace(':', '.')
        onAudio(await saveAttachment(blob, 'audio', `Voice note ${stamp}.${ext}`, { duration: dur }))
        onClose()
      }
      // A simple level meter so you can see it is hearing you.
      try {
        const ac = new AudioContext()
        const an = ac.createAnalyser()
        an.fftSize = 256
        ac.createMediaStreamSource(s).connect(an)
        const buf = new Uint8Array(an.frequencyBinCount)
        const tick = () => {
          if (r.state !== 'recording') { ac.close(); return }
          an.getByteTimeDomainData(buf)
          let peak = 0
          for (const v of buf) peak = Math.max(peak, Math.abs(v - 128))
          if (level.current) level.current.style.transform = `scale(${1 + Math.min(1, peak / 50) * 0.6})`
          requestAnimationFrame(tick)
        }
        requestAnimationFrame(tick)
      } catch { /* meter is optional */ }
      r.start(1000)
      rec.current = r
      started.current = Date.now()
      setSecs(0)
      setMode('rec')
    } catch {
      setErr("Couldn't use the microphone. Allow microphone access for Notes and try again.")
    }
  }

  const startDictation = async () => {
    setErr('')
    finalRef.current = ''
    heardRef.current = ''
    setFinal('')
    setHeard('')
    started.current = Date.now()
    setSecs(0)
    if (isNative) {
      try {
        const { SpeechRecognition } = await import('@capacitor-community/speech-recognition')
        const p = await SpeechRecognition.requestPermissions()
        if (p.speechRecognition !== 'granted') throw new Error('perm')
        await SpeechRecognition.removeAllListeners()
        SpeechRecognition.addListener('partialResults', (d) => { heardRef.current = d.matches?.[0] ?? ''; setHeard(heardRef.current) })
        SpeechRecognition.addListener('listeningState', (d) => { if (d.status === 'stopped') finishDictation() })
        setMode('dictate')
        await SpeechRecognition.start({ language: navigator.language || 'en-US', partialResults: true, popup: false, maxResults: 1 })
      } catch {
        setErr("Couldn't start speech to text. Allow microphone access for Notes and try again.")
        setMode('pick')
      }
      return
    }
    const SR = webSpeech()
    if (!SR) return
    const r = new SR()
    r.lang = navigator.language || 'en-US'
    r.continuous = true
    r.interimResults = true
    r.onresult = (e: any) => {
      let interim = ''
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const txt = e.results[i][0].transcript
        if (e.results[i].isFinal) finalRef.current = (finalRef.current + ' ' + txt).trim()
        else interim += txt
      }
      setFinal(finalRef.current)
      heardRef.current = interim
      setHeard(interim)
    }
    r.onerror = (e: any) => { if (e?.error === 'not-allowed') setErr('Allow microphone access for Notes and try again.') }
    r.onend = () => finishDictation()
    sr.current = r
    r.start()
    setMode('dictate')
  }

  const done = useRef(false)
  const finishDictation = () => {
    if (done.current) return
    done.current = true
    const text = (finalRef.current + ' ' + heardRef.current).trim()
    if (text) onText(text)
    onClose()
  }

  const stop = () => {
    if (mode === 'rec') rec.current?.stop()
    else if (mode === 'dictate') {
      if (isNative) import('@capacitor-community/speech-recognition').then(({ SpeechRecognition }) => SpeechRecognition.stop().catch(() => {})).finally(() => setTimeout(finishDictation, 400))
      else { try { sr.current?.stop() } catch { /* ignore */ } setTimeout(finishDictation, 1200) }
    }
  }

  return (
    <div className="sheet-wrap" onClick={() => { if (mode === 'pick') onClose() }}>
      <div className="sheet" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Voice">
        <div className="grabber" />
        <div className="sheet-title">{mode === 'rec' ? 'Recording…' : mode === 'dictate' ? 'Listening…' : 'Voice'}</div>
        {mode === 'pick' ? (
          <>
            {dictateOk && (
              <button className="sheet-row" onClick={startDictation}>
                <span>Speech to text<small>Speak and your words are typed into the note</small></span><IconMic size={20} />
              </button>
            )}
            <button className="sheet-row" onClick={startRecording}>
              <span>Record a voice note<small>Saves the audio in this note</small></span><span className="rec-dot" />
            </button>
            {!dictateOk && <p className="sheet-info">Speech to text isn't available in this browser. It works in Chrome and in the Android app.</p>}
          </>
        ) : (
          <div className="rec">
            <div className="rec-ring" ref={level}><div className={'rec-core' + (mode === 'dictate' ? ' dictate' : '')}><IconMic size={34} /></div></div>
            <div className="rec-time">{formatTime(secs)}</div>
            {mode === 'dictate' && <p className="rec-heard">{(final + ' ' + heard).trim() || 'Start speaking…'}</p>}
            <div className="rec-actions">
              <button className="btn ghost" onClick={() => { done.current = true; rec.current && (rec.current.ondataavailable = null, rec.current.onstop = null); stopAll(); onClose() }}>Cancel</button>
              <button className="btn primary" onClick={stop}><IconCheck size={20} /> {mode === 'rec' ? 'Save' : 'Done'}</button>
            </div>
          </div>
        )}
        {err && <p className="sheet-info err">{err}</p>}
      </div>
    </div>
  )
}

/* ---------- sketch pad ---------- */

const INKS = ['#1b1a17', '#e5484d', '#ff8a1f', '#f2c200', '#2fb36d', '#2f80ed', '#8b5cf6', '#ffffff']
const SIZES = [3, 6, 12, 24]
type Stroke = { color: string; size: number; erase: boolean; pts: [number, number, number][] }

export function SketchPad({ base, onSave, onClose }: { base?: Attachment; onSave: (blob: Blob) => void; onClose: () => void }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const wrap = useRef<HTMLDivElement>(null)
  const [color, setColor] = useState(INKS[0])
  const [size, setSize] = useState(SIZES[1])
  const [erase, setErase] = useState(false)
  const [strokes, setStrokes] = useState<Stroke[]>([])
  const [bg, setBg] = useState<HTMLImageElement | null>(null)
  const cur = useRef<Stroke | null>(null)
  const strokesRef = useRef(strokes)
  strokesRef.current = strokes
  const baseUrl = useFileUrl(base?.id)

  useEffect(() => {
    if (!baseUrl) return
    const img = new Image()
    img.onload = () => setBg(img)
    img.src = baseUrl
  }, [baseUrl])

  // Size the canvas to the screen at device resolution.
  useEffect(() => {
    const c = canvas.current!, w = wrap.current!
    const fit = () => {
      const r = w.getBoundingClientRect()
      const dpr = Math.min(3, window.devicePixelRatio || 1)
      c.width = Math.round(r.width * dpr)
      c.height = Math.round(r.height * dpr)
      c.style.width = r.width + 'px'
      c.style.height = r.height + 'px'
      redraw()
    }
    fit()
    window.addEventListener('resize', fit)
    return () => window.removeEventListener('resize', fit)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const drawStroke = (ctx: CanvasRenderingContext2D, s: Stroke, dpr: number) => {
    ctx.save()
    ctx.globalCompositeOperation = s.erase ? 'destination-out' : 'source-over'
    ctx.strokeStyle = s.color
    ctx.fillStyle = s.color
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    const p = s.pts
    if (p.length === 1) {
      ctx.beginPath()
      ctx.arc(p[0][0] * dpr, p[0][1] * dpr, (s.size * dpr) / 2, 0, Math.PI * 2)
      ctx.fill()
    }
    for (let i = 1; i < p.length; i++) {
      ctx.beginPath()
      ctx.lineWidth = s.size * dpr * (s.erase ? 2 : 0.6 + 0.8 * p[i][2])
      ctx.moveTo(p[i - 1][0] * dpr, p[i - 1][1] * dpr)
      ctx.lineTo(p[i][0] * dpr, p[i][1] * dpr)
      ctx.stroke()
    }
    ctx.restore()
  }

  const redraw = (list = strokesRef.current) => {
    const c = canvas.current
    if (!c) return
    const ctx = c.getContext('2d')!
    const dpr = c.width / (parseFloat(c.style.width) || c.width)
    ctx.clearRect(0, 0, c.width, c.height)
    for (const s of list) drawStroke(ctx, s, dpr)
    if (cur.current) drawStroke(ctx, cur.current, dpr)
  }

  useEffect(() => redraw(strokes), [strokes]) // eslint-disable-line react-hooks/exhaustive-deps

  const pt = (e: React.PointerEvent): [number, number, number] => {
    const r = canvas.current!.getBoundingClientRect()
    const pressure = e.pointerType === 'pen' ? e.pressure || 0.5 : 0.5
    return [e.clientX - r.left, e.clientY - r.top, pressure]
  }

  const save = async () => {
    // Flatten onto white (or the original drawing) so it looks right everywhere.
    const c = canvas.current!
    const out = document.createElement('canvas')
    out.width = c.width
    out.height = c.height
    const ctx = out.getContext('2d')!
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, out.width, out.height)
    if (bg) drawBg(ctx, bg, out.width, out.height)
    ctx.drawImage(c, 0, 0)
    const blob = await new Promise<Blob | null>((r) => out.toBlob(r, 'image/png'))
    if (blob) onSave(blob)
  }

  return (
    <div className="sketch" role="dialog" aria-label="Drawing">
      <div className="sketch-bar">
        <button className="icon-btn" onClick={onClose} aria-label="Close without saving"><IconX size={24} /></button>
        <div className="spacer" />
        <button className="icon-btn" onClick={() => setStrokes((s) => s.slice(0, -1))} disabled={!strokes.length} aria-label="Undo"><IconUndo size={22} /></button>
        <button className="text-btn" onClick={() => setStrokes([])} disabled={!strokes.length}>Clear</button>
        <button className="done-btn" onClick={save}>Save</button>
      </div>
      <div className="sketch-area" ref={wrap}>
        {bg && <img className="sketch-bg" src={bg.src} alt="" />}
        <canvas
          ref={canvas}
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId)
            cur.current = { color, size, erase, pts: [pt(e)] }
            redraw()
          }}
          onPointerMove={(e) => {
            if (!cur.current) return
            const evs = (e.nativeEvent as PointerEvent).getCoalescedEvents?.() ?? [e.nativeEvent]
            const r = canvas.current!.getBoundingClientRect()
            for (const ev of evs) cur.current.pts.push([ev.clientX - r.left, ev.clientY - r.top, ev.pointerType === 'pen' ? ev.pressure || 0.5 : 0.5])
            redraw()
          }}
          onPointerUp={() => { if (cur.current) { const s = cur.current; cur.current = null; setStrokes((l) => [...l, s]) } }}
          onPointerCancel={() => { cur.current = null; redraw() }}
        />
      </div>
      <div className="sketch-tools">
        <div className="inks">
          {INKS.map((c) => (
            <button key={c} className={'ink' + (!erase && color === c ? ' on' : '')} style={{ background: c }} onClick={() => { setColor(c); setErase(false) }} aria-label={`Colour ${c}`} />
          ))}
        </div>
        <div className="sizes">
          {SIZES.map((s) => (
            <button key={s} className={'size' + (size === s ? ' on' : '')} onClick={() => setSize(s)} aria-label={`Brush size ${s}`}>
              <span style={{ width: Math.min(22, s + 3), height: Math.min(22, s + 3) }} />
            </button>
          ))}
          <button className={'size' + (erase ? ' on' : '')} onClick={() => setErase(!erase)} aria-label="Eraser"><IconEraser size={20} /></button>
        </div>
      </div>
    </div>
  )
}

function drawBg(ctx: CanvasRenderingContext2D, img: HTMLImageElement, w: number, h: number) {
  // Same "contain" placement as the CSS background image.
  const s = Math.min(w / img.naturalWidth, h / img.naturalHeight)
  const dw = img.naturalWidth * s, dh = img.naturalHeight * s
  ctx.drawImage(img, (w - dw) / 2, (h - dh) / 2, dw, dh)
}
