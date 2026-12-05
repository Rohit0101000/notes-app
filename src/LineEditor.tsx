import { forwardRef, useImperativeHandle, useLayoutEffect, useRef } from 'react'
import { inline } from './markdown'

/**
 * Line-by-line editor: each line of the note is its own row, so checklist items get
 * real tappable checkboxes while you type. The note is still stored as plain markdown.
 */
export type Kind = 'p' | 'h' | 'ul' | 'ol' | 'todo'
export interface Line { kind: Kind; checked: boolean; indent: number; text: string }

export function parseLines(body: string): Line[] {
  return body.split('\n').map((raw) => {
    let m
    const indent = Math.min(4, Math.floor((raw.match(/^\s*/)?.[0].length ?? 0) / 2))
    const s = raw.trimStart()
    if ((m = s.match(/^[-*] \[( |x|X)\] ?(.*)$/))) return { kind: 'todo', checked: m[1] !== ' ', indent, text: m[2] }
    if ((m = s.match(/^#{1,3} (.*)$/))) return { kind: 'h', checked: false, indent: 0, text: m[1] }
    if ((m = s.match(/^[-*] (.*)$/))) return { kind: 'ul', checked: false, indent, text: m[1] }
    if ((m = s.match(/^\d+[.)] (.*)$/))) return { kind: 'ol', checked: false, indent, text: m[1] }
    return { kind: 'p', checked: false, indent: 0, text: raw }
  })
}

export function serialize(lines: Line[]): string {
  let n = 0
  return lines
    .map((l) => {
      n = l.kind === 'ol' ? n + 1 : 0
      const pad = '  '.repeat(l.indent)
      switch (l.kind) {
        case 'todo': return `${pad}- [${l.checked ? 'x' : ' '}] ${l.text}`
        case 'h': return `## ${l.text}`
        case 'ul': return `${pad}- ${l.text}`
        case 'ol': return `${pad}${n}. ${l.text}`
        default: return l.text
      }
    })
    .join('\n')
}

export interface LineEditorHandle {
  focusStart: () => void
  /** Toggle the focused line between kind and plain text. */
  setKind: (k: Kind) => void
  /** Wrap the selection in the focused line with a marker (** or *). */
  wrap: (mark: string, placeholder: string) => void
}

interface Props {
  lines: Line[]
  onChange: (lines: Line[]) => void
  onFocusChange?: (focused: boolean) => void
  placeholder?: string
}

export const LineEditor = forwardRef<LineEditorHandle, Props>(function LineEditor({ lines, onChange, onFocusChange, placeholder }, ref) {
  const refs = useRef<(HTMLTextAreaElement | null)[]>([])
  const pending = useRef<[number, number, number?] | null>(null)
  const current = useRef(0)
  const blurTimer = useRef<number>(undefined)

  // Size each row to its content and restore focus/caret after structural edits.
  useLayoutEffect(() => {
    for (const el of refs.current) {
      if (!el) continue
      el.style.height = 'auto'
      el.style.height = el.scrollHeight + 'px'
    }
    const p = pending.current
    if (p) {
      pending.current = null
      const el = refs.current[p[0]]
      if (el) {
        el.focus()
        el.setSelectionRange(p[1], p[2] ?? p[1])
      }
    }
  })

  const commit = (next: Line[], focus?: [number, number, number?]) => {
    if (focus) pending.current = focus
    onChange(next.length ? next : [{ kind: 'p', checked: false, indent: 0, text: '' }])
  }

  useImperativeHandle(ref, () => ({
    focusStart() {
      // Only defer to the next render when the row isn't there yet. A leftover pending caret
      // used to snap back to the start after the first keystroke ("ook the hotelB").
      const el = refs.current[0]
      if (el) { pending.current = null; el.focus(); el.setSelectionRange(0, 0) }
      else pending.current = [0, 0]
    },
    setKind(k) {
      const i = Math.min(current.current, lines.length - 1)
      const el = refs.current[i]
      const pos = el?.selectionStart ?? 0
      const next = lines.slice()
      next[i] = { ...next[i], kind: next[i].kind === k ? 'p' : k, checked: false, indent: k === 'h' ? 0 : next[i].indent }
      commit(next, [i, pos])
    },
    wrap(mark, ph) {
      const i = Math.min(current.current, lines.length - 1)
      const el = refs.current[i]
      const t = lines[i].text
      const s = el?.selectionStart ?? t.length
      const e = el?.selectionEnd ?? t.length
      const sel = t.slice(s, e) || ph
      const next = lines.slice()
      next[i] = { ...next[i], text: t.slice(0, s) + mark + sel + mark + t.slice(e) }
      commit(next, [i, s + mark.length, s + mark.length + sel.length])
    },
  }))

  const onText = (i: number, value: string) => {
    const line = lines[i]
    if (!value.includes('\n')) {
      const next = lines.slice()
      next[i] = { ...line, text: value }
      onChange(next)
      return
    }
    // Enter (or a paste with line breaks): split into new rows.
    const parts = value.split('\n')
    const isList = line.kind === 'ul' || line.kind === 'ol' || line.kind === 'todo'
    if (parts.length === 2 && isList && !parts[0] && !parts[1] && !line.text) {
      // Enter on an empty list item ends the list.
      const next = lines.slice()
      next[i] = { ...line, kind: 'p', checked: false, indent: 0, text: '' }
      commit(next, [i, 0])
      return
    }
    const cont: Kind = isList ? line.kind : 'p'
    const rows: Line[] = parts.map((text, k) => {
      if (k === 0) return { ...line, text }
      const parsed = parseLines(text)[0]
      if (parts.length > 2 && parsed.kind !== 'p') return parsed // pasted markdown keeps its markers
      return { kind: cont, checked: false, indent: isList ? line.indent : 0, text }
    })
    const next = [...lines.slice(0, i), ...rows, ...lines.slice(i + 1)]
    commit(next, [i + rows.length - 1, 0])
  }

  const onKeyDown = (i: number, e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const el = e.currentTarget
    const atStart = el.selectionStart === 0 && el.selectionEnd === 0
    if (e.key === 'Backspace' && atStart) {
      const line = lines[i]
      if (line.indent > 0) {
        e.preventDefault()
        const next = lines.slice(); next[i] = { ...line, indent: line.indent - 1 }; commit(next, [i, 0])
      } else if (line.kind !== 'p') {
        e.preventDefault()
        const next = lines.slice(); next[i] = { ...line, kind: 'p', checked: false }; commit(next, [i, 0])
      } else if (i > 0) {
        e.preventDefault()
        const prev = lines[i - 1]
        const next = lines.slice()
        next[i - 1] = { ...prev, text: prev.text + line.text }
        next.splice(i, 1)
        commit(next, [i - 1, prev.text.length])
      }
    } else if (e.key === 'Tab') {
      const line = lines[i]
      if (line.kind === 'p' || line.kind === 'h') return
      e.preventDefault()
      const next = lines.slice()
      next[i] = { ...line, indent: Math.max(0, Math.min(4, line.indent + (e.shiftKey ? -1 : 1))) }
      commit(next, [i, el.selectionStart])
    } else if (e.key === 'ArrowUp' && atStart && i > 0) {
      e.preventDefault()
      const l = lines[i - 1].text.length
      refs.current[i - 1]?.focus()
      refs.current[i - 1]?.setSelectionRange(l, l)
    } else if (e.key === 'ArrowDown' && el.selectionStart === el.value.length && i < lines.length - 1) {
      e.preventDefault()
      refs.current[i + 1]?.focus()
      refs.current[i + 1]?.setSelectionRange(0, 0)
    }
  }

  // Some Android keyboards don't send keydown for Backspace on an empty row.
  const onBeforeInput = (i: number, e: React.FormEvent<HTMLTextAreaElement>) => {
    const ne = e.nativeEvent as InputEvent
    const el = e.currentTarget
    if (ne.inputType === 'deleteContentBackward' && el.selectionStart === 0 && el.selectionEnd === 0) {
      onKeyDown(i, { key: 'Backspace', currentTarget: el, preventDefault: () => e.preventDefault(), shiftKey: false } as unknown as React.KeyboardEvent<HTMLTextAreaElement>)
    }
  }

  const toggle = (i: number) => {
    const next = lines.slice()
    next[i] = { ...next[i], checked: !next[i].checked }
    onChange(next)
    navigator.vibrate?.(8)
  }

  const olNumbers: number[] = []
  let n = 0
  for (const l of lines) { n = l.kind === 'ol' ? n + 1 : 0; olNumbers.push(n) }

  return (
    <div className="lines" onClick={(e) => {
      // Tapping empty space below the text puts the caret at the end.
      if (e.target === e.currentTarget) {
        const last = lines.length - 1
        refs.current[last]?.focus()
        const len = lines[last].text.length
        refs.current[last]?.setSelectionRange(len, len)
      }
    }}>
      {lines.map((l, i) => (
        <div key={i} className={`line k-${l.kind}${l.checked ? ' done' : ''}`} style={{ paddingLeft: l.indent * 22 }}>
          {l.kind === 'todo' && (
            <button type="button" className={'cbox' + (l.checked ? ' on' : '')} onPointerDown={(e) => e.preventDefault()} onClick={() => toggle(i)} aria-label={l.checked ? 'Mark not done' : 'Mark done'} aria-pressed={l.checked} />
          )}
          {l.kind === 'ul' && <span className="mark">•</span>}
          {l.kind === 'ol' && <span className="mark">{olNumbers[i]}.</span>}
          <div className="line-field">
            <textarea
              ref={(el) => { refs.current[i] = el }}
              rows={1}
              value={l.text}
              placeholder={i === 0 && lines.length === 1 ? placeholder : undefined}
              onChange={(e) => onText(i, e.target.value)}
              onKeyDown={(e) => onKeyDown(i, e)}
              onBeforeInput={(e) => onBeforeInput(i, e)}
              onFocus={() => { current.current = i; clearTimeout(blurTimer.current); onFocusChange?.(true) }}
              onBlur={() => { blurTimer.current = window.setTimeout(() => onFocusChange?.(false), 120) }}
              enterKeyHint="enter"
              spellCheck
            />
            {/* Shows **bold** / *italic* styling under the raw text while not focused */}
            {/\*|~~/.test(l.text) && <div className="line-rich" aria-hidden="true">{inline(l.text, String(i))}</div>}
          </div>
        </div>
      ))}
    </div>
  )
})
