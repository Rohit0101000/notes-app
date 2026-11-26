import type { ReactNode } from 'react'

const CHECK = /^(\s*)[-*] \[( |x|X)\] (.*)$/
const BULLET = /^(\s*)[-*] (.*)$/
const NUMBERED = /^(\s*)(\d+)[.)] (.*)$/

/** Renders **bold**, *italic* and ~~strike~~ as React nodes (no HTML injection). */
export function inline(text: string, key = ''): ReactNode[] {
  const out: ReactNode[] = []
  const re = /(\*\*[^*]+\*\*|~~[^~]+~~|\*[^*\s][^*]*\*)/g
  let last = 0
  let m: RegExpExecArray | null
  let i = 0
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index))
    const t = m[0]
    const k = `${key}-${i++}`
    if (t.startsWith('**')) out.push(<strong key={k}>{t.slice(2, -2)}</strong>)
    else if (t.startsWith('~~')) out.push(<s key={k}>{t.slice(2, -2)}</s>)
    else out.push(<em key={k}>{t.slice(1, -1)}</em>)
    last = m.index + t.length
  }
  if (last < text.length) out.push(text.slice(last))
  return out
}

export function Rendered({ body, onToggle }: { body: string; onToggle?: (line: number) => void }) {
  const lines = body.split('\n')
  return (
    <div className="md">
      {lines.map((line, i) => {
        let m
        if ((m = line.match(CHECK))) {
          const done = m[2] !== ' '
          return (
            <label key={i} className={'md-check' + (done ? ' done' : '')} style={{ marginLeft: m[1].length * 8 }}
              onClick={(e) => e.stopPropagation()}>
              <input type="checkbox" checked={done} onChange={() => onToggle?.(i)} />
              <span>{inline(m[3], String(i))}</span>
            </label>
          )
        }
        if (line.startsWith('### ')) return <h4 key={i}>{inline(line.slice(4), String(i))}</h4>
        if (line.startsWith('## ')) return <h3 key={i}>{inline(line.slice(3), String(i))}</h3>
        if (line.startsWith('# ')) return <h2 key={i}>{inline(line.slice(2), String(i))}</h2>
        if ((m = line.match(BULLET)))
          return <div key={i} className="md-li" style={{ marginLeft: m[1].length * 8 }}><span className="dot">•</span><span>{inline(m[2], String(i))}</span></div>
        if ((m = line.match(NUMBERED)))
          return <div key={i} className="md-li" style={{ marginLeft: m[1].length * 8 }}><span className="dot">{m[2]}.</span><span>{inline(m[3], String(i))}</span></div>
        if (!line.trim()) return <div key={i} className="md-gap" />
        return <p key={i}>{inline(line, String(i))}</p>
      })}
    </div>
  )
}

export function toggleLine(body: string, line: number) {
  const lines = body.split('\n')
  const m = lines[line]?.match(CHECK)
  if (!m) return body
  lines[line] = `${m[1]}- [${m[2] === ' ' ? 'x' : ' '}] ${m[3]}`
  return lines.join('\n')
}

/** Plain-text preview for note cards. */
export function preview(body: string) {
  return body
    .split('\n')
    .map((l) => l.replace(/^\s*[-*] \[( |x|X)\] /, (_, c) => (c === ' ' ? '☐ ' : '☑ ')).replace(/^#+ /, '').replace(/^\s*[-*] /, '• ').replace(/\*\*|~~/g, ''))
    .filter((l) => l.trim())
    .join('\n')
}

export function checklistProgress(body: string) {
  let total = 0, done = 0
  for (const l of body.split('\n')) {
    const m = l.match(CHECK)
    if (m) { total++; if (m[2] !== ' ') done++ }
  }
  return total ? { total, done } : null
}

/** When Enter is pressed on a list line, continue the list (or end it on an empty item). */
export function continueList(value: string, pos: number): { value: string; pos: number } | null {
  const start = value.lastIndexOf('\n', pos - 1) + 1
  const line = value.slice(start, pos)
  let prefix: string | null = null
  let m
  if ((m = line.match(/^(\s*)[-*] \[( |x|X)\] (.*)$/))) prefix = m[3] ? `${m[1]}- [ ] ` : ''
  else if ((m = line.match(/^(\s*)([-*]) (.*)$/))) prefix = m[3] ? `${m[1]}${m[2]} ` : ''
  else if ((m = line.match(/^(\s*)(\d+)([.)]) (.*)$/))) prefix = m[4] ? `${m[1]}${+m[2] + 1}${m[3]} ` : ''
  if (prefix === null) return null
  if (prefix === '') {
    // empty list item: remove the marker and stop the list
    return { value: value.slice(0, start) + value.slice(pos), pos: start }
  }
  const ins = '\n' + prefix
  return { value: value.slice(0, pos) + ins + value.slice(pos), pos: pos + ins.length }
}
