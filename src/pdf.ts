import type { Note } from './types'
import { parseLines } from './LineEditor'
import * as db from './db'

/*
 * Turns a note into a PDF. Each page is drawn on a canvas (so every language and emoji
 * prints with the phone's own fonts) and stored in the PDF as a JPEG image.
 */

const W = 1240 // A4 at 150 dpi
const H = 1754
const M = 110
const FONT = "'Plus Jakarta Sans Variable', ui-sans-serif, -apple-system, 'Segoe UI', Roboto, sans-serif"

const plain = (s: string) => s.replace(/\*\*(.+?)\*\*/g, '$1').replace(/(^|[^*])\*(?!\s)(.+?)\*/g, '$1$2').replace(/~~(.+?)~~/g, '$1')

export async function notePdf(n: Note): Promise<Blob> {
  const pages: HTMLCanvasElement[] = []
  let ctx!: CanvasRenderingContext2D
  let y = 0
  const newPage = () => {
    const c = document.createElement('canvas')
    c.width = W
    c.height = H
    ctx = c.getContext('2d')!
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, W, H)
    ctx.textBaseline = 'top'
    pages.push(c)
    y = M
  }
  const need = (h: number) => { if (y + h > H - M) newPage() }
  const font = (size: number, weight = 500) => { ctx.font = `${weight} ${size}px ${FONT}` }

  const wrap = (text: string, width: number) => {
    const out: string[] = []
    for (const para of text.split('\n')) {
      const words = para.split(/(\s+)/)
      let line = ''
      for (const w of words) {
        const next = line + w
        if (ctx.measureText(next).width <= width || !line.trim()) {
          // A single word longer than the line: break it by characters.
          if (ctx.measureText(next).width > width) {
            let part = ''
            for (const ch of next) {
              if (ctx.measureText(part + ch).width > width && part) { out.push(part); part = '' }
              part += ch
            }
            line = part
          } else line = next
        } else {
          out.push(line.trimEnd())
          line = w.trimStart()
        }
      }
      out.push(line)
    }
    return out
  }

  const text = (t: string, x: number, size: number, weight: number, color: string, lh = 1.45) => {
    font(size, weight)
    ctx.fillStyle = color
    for (const l of wrap(t, W - M - x)) {
      need(size * lh)
      ctx.fillText(l, x, y)
      y += size * lh
    }
  }

  newPage()
  text(n.title || 'Untitled', M, 54, 800, '#1b1a17', 1.25)
  y += 8
  const meta = [new Date(n.updatedAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }), n.folder, ...n.tags.map((t) => '#' + t)].filter(Boolean).join('   ·   ')
  text(meta, M, 22, 600, '#8a867c')
  y += 26

  let num = 0
  for (const l of parseLines(n.body)) {
    const x = M + l.indent * 40
    const t = plain(l.text)
    num = l.kind === 'ol' ? num + 1 : 0
    if (l.kind === 'h') { y += 14; text(t, M, 38, 800, '#1b1a17', 1.3); y += 4; continue }
    if (l.kind === 'p') { if (!t.trim()) { y += 18; continue } text(t, M, 28, 500, '#1b1a17'); continue }
    font(28, 500)
    need(41)
    const top = y
    if (l.kind === 'todo') {
      ctx.strokeStyle = '#5f5b52'
      ctx.lineWidth = 3
      ctx.beginPath()
      ctx.roundRect(x, top + 6, 28, 28, 7)
      ctx.stroke()
      if (l.checked) {
        ctx.beginPath()
        ctx.moveTo(x + 6, top + 20); ctx.lineTo(x + 12, top + 27); ctx.lineTo(x + 23, top + 12)
        ctx.stroke()
      }
    } else {
      ctx.fillStyle = '#1b1a17'
      ctx.fillText(l.kind === 'ol' ? num + '.' : '•', x + 4, top)
    }
    text(t, x + 46, 28, 500, l.kind === 'todo' && l.checked ? '#9b978d' : '#1b1a17')
  }

  // Photos and drawings, full width, after the text.
  for (const a of n.attachments ?? []) {
    if (a.kind !== 'image' && a.kind !== 'drawing') continue
    const blob = await db.getFile(a.id).catch(() => null)
    if (!blob) continue
    try {
      const img = await createImageBitmap(blob)
      const maxW = W - 2 * M, maxH = H - 2 * M
      const s = Math.min(maxW / img.width, maxH / img.height, 2)
      const w = img.width * s, h = img.height * s
      y += 24
      need(h)
      ctx.drawImage(img, M, y, w, h)
      y += h
    } catch { /* skip images the browser can't read */ }
  }
  const others = (n.attachments ?? []).filter((a) => a.kind === 'audio' || a.kind === 'file')
  if (others.length) {
    y += 24
    text('Attachments: ' + others.map((a) => a.name).join(', '), M, 22, 600, '#8a867c')
  }

  const jpegs = await Promise.all(pages.map((c) => new Promise<Blob>((r) => c.toBlob((b) => r(b!), 'image/jpeg', 0.88))))
  return buildPdf(await Promise.all(jpegs.map(async (b) => new Uint8Array(await b.arrayBuffer()))))
}

/** Minimal PDF writer: one full-page JPEG per page. */
function buildPdf(images: Uint8Array[]): Blob {
  const enc = new TextEncoder()
  const parts: (Uint8Array | string)[] = []
  const offsets: number[] = []
  let len = 0
  const push = (p: Uint8Array | string) => { const b = typeof p === 'string' ? enc.encode(p) : p; parts.push(b); len += b.length }
  const obj = (id: number, body: () => void) => { offsets[id] = len; push(`${id} 0 obj\n`); body(); push('\nendobj\n') }

  push('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n')
  const n = images.length
  // ids: 1 catalog, 2 pages, then per page: page, contents, image
  const pageId = (i: number) => 3 + i * 3
  obj(1, () => push('<< /Type /Catalog /Pages 2 0 R >>'))
  obj(2, () => push(`<< /Type /Pages /Count ${n} /Kids [${images.map((_, i) => pageId(i) + ' 0 R').join(' ')}] >>`))
  const pw = 595.28, ph = 841.89
  images.forEach((img, i) => {
    const p = pageId(i)
    obj(p, () => push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pw} ${ph}] /Resources << /XObject << /Im0 ${p + 2} 0 R >> >> /Contents ${p + 1} 0 R >>`))
    const content = `q ${pw} 0 0 ${ph} 0 0 cm /Im0 Do Q`
    obj(p + 1, () => push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`))
    obj(p + 2, () => {
      push(`<< /Type /XObject /Subtype /Image /Width ${W} /Height ${H} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${img.length} >>\nstream\n`)
      push(img)
      push('\nendstream')
    })
  })
  const xref = len
  const total = 3 + n * 3
  let x = `xref\n0 ${total}\n0000000000 65535 f \n`
  for (let i = 1; i < total; i++) x += String(offsets[i]).padStart(10, '0') + ' 00000 n \n'
  push(x + `trailer\n<< /Size ${total} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`)
  return new Blob(parts as BlobPart[], { type: 'application/pdf' })
}
