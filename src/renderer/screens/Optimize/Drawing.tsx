import type { FindingId, OptimizeFinding, OptimizeShape } from '@shared/api/optimize'
import { formatShare } from '@shared/api/optimize'
import { formatTokens } from '@shared/limits'
import { cx } from '@/lib/cx'

/**
 * One session drawn to scale: its context request by request, what is in it, where it went cold, and its sub-agents.
 * Hatched is what the prompt goes after, and each label is its finding's switch. A finding that isn't there has neither.
 */

const X0 = 44
const Y0 = 236
const H = 212
const GAP = 30
const AGENT_W = 28
const AGENT_MAX = 62

/** "6.8%", or "6.6% → 1.9%" once it was measured again. */
export const shareLabel = (f: OptimizeFinding): string => (f.after === null ? formatShare(f.share) : `${formatShare(f.share)} → ${formatShare(f.after)}`)

interface Point {
  i: number
  /** Tops of the layers: Claude Code's own, rules, skills, Bash output, conversation. */
  own: number
  rules: number
  skills: number
  out: number
  top: number
}

/** The session with `on` findings worked on: a smaller shape, for showing where, not how much. */
function play(s: OptimizeShape, cut: number | null, on: (id: FindingId) => boolean): { points: Point[]; before: number } {
  const rules = s.rules * (on('rules') ? 0.45 : 1)
  const skills = s.skills - (on('skills') ? s.unused : 0)
  const own = s.start - s.rules - s.skills
  const base = own + rules + skills
  const growth = (s.end - s.start) / Math.max(1, s.requests)
  const chatStep = growth * (1 - s.bash)
  const outStep = growth * s.bash * (on('out') ? 0.5 : 1)
  let chat = 0
  let out = 0
  let before = 0
  const points: Point[] = []
  for (let i = 0; i <= s.requests; i++) {
    if (i === cut) {
      if (on('cold')) {
        chat = Math.min(chat, s.end * 0.06)
        out = Math.min(out, s.end * 0.01)
      }
      before = base + chat + out
    }
    if (on('long') && s.line && base + chat + out > s.line) {
      chat = Math.min(chat, s.line * 0.11)
      out = Math.min(out, s.line * 0.02)
    }
    points.push({ i, own, rules: own + rules, skills: base, out: base + out, top: base + chat + out })
    chat += chatStep
    out += outStep
  }
  return { points, before }
}

/** Round gridline values below `top`, at most three. */
function ticks(top: number): number[] {
  const step = [1, 2, 5, 10, 20, 50, 100, 200, 250, 500].map((k) => k * 1000).find((k) => top / k <= 5.5) ?? Math.ceil(top / 5)
  const all = Array.from({ length: Math.floor(top / step) }, (_, i) => (i + 1) * step)
  return all.length > 3 ? all.filter((_, i) => i % 2 === 0) : all
}

export interface DrawingProps {
  shape: OptimizeShape
  findings: OptimizeFinding[]
  on: (id: FindingId) => boolean
  onFlip: (id: FindingId) => void
  /** Pixels: drawn one to one, so the text keeps its size. */
  width: number
}

export function Drawing({ shape: s, findings, on, onFlip, width }: DrawingProps): JSX.Element {
  const has = (id: FindingId): OptimizeFinding | undefined => findings.find((f) => f.id === id)
  const pairs = findings.some((f) => f.after !== null)
  const pillW = pairs ? 256 : 206
  const right = width - pillW - 10
  const XR = right - 30
  const cut = s.cold !== null && has('cold') ? Math.min(s.requests, Math.max(1, Math.round(s.cold * s.requests) + 1)) : null
  const agents = has('agents') ? s.agents : []
  const scale = s.end * 1.07 || 1
  const gap = cut === null ? 0 : GAP
  const x = (i: number): number => X0 + (i / Math.max(1, s.requests)) * (XR - X0 - gap) + (cut !== null && i >= cut ? gap : 0)
  const y = (k: number): number => Y0 - (k / scale) * H
  const is = (id: FindingId): boolean => !!has(id) && on(id)
  const now = play(s, cut, () => false)
  const then = play(s, cut, is)
  const halves = (p: Point[]): Point[][] => (cut === null ? [p] : [p.slice(0, cut), p.slice(cut)].filter((h) => h.length > 0))
  const at = (p: Point, v: number): string => `${x(p.i).toFixed(1)} ${y(v).toFixed(1)}`
  const area = (p: Point[], lo: (p: Point) => number, hi: (p: Point) => number): string =>
    halves(p).map((h) => `M${h.map((q) => at(q, hi(q))).join('L')}L${[...h].reverse().map((q) => at(q, lo(q))).join('L')}Z`).join('')
  const edge = (p: Point[]): string => halves(p).map((h) => `M${h.map((q) => at(q, q.top)).join('L')}`).join('')
  const zero = (): number => 0
  const end = then.points[then.points.length - 1]
  const g = cut === null ? 0 : x(cut)

  const room = agents.length ? (XR - X0 - AGENT_W * agents.length) / agents.length : 0
  const ax = (i: number): number => X0 + 12 + i * (AGENT_W + room)
  // dear and cheap ones mixed as they would run, not sorted
  const order = agents.map((_, i) => (i * 5) % Math.max(1, agents.length))
  const mixed = new Set(order).size === agents.length ? order : agents.map((_, i) => i)
  const agentH = (tokens: number): number => Math.min(AGENT_MAX, Math.max(8, (tokens / scale) * H))
  const lastAgent = agents.length - 1

  const pick = (f: OptimizeFinding, px: number, py: number, w: number, leader: string): JSX.Element => {
    const state = on(f.id)
    const flip = f.fixed ? undefined : () => onFlip(f.id)
    return (
      <g
        key={f.id}
        className={cx('opt__pick', !state && 'opt__pick--off', f.fixed && 'opt__pick--fixed')}
        role="switch"
        tabIndex={f.fixed ? -1 : 0}
        aria-checked={state}
        aria-disabled={f.fixed || undefined}
        aria-label={`${f.name} ${shareLabel(f)}`}
        onClick={flip}
        onKeyDown={(e) => {
          if (e.key !== ' ' && e.key !== 'Enter') return
          e.preventDefault()
          if (!e.repeat) flip?.()
        }}
      >
        <path d={leader} className="opt__leader" />
        <rect className="opt__pill" x={px} y={py - 14} width={w} height={28} rx={14} />
        <text className="opt__lab" x={px + 14} y={py + 4.5}>
          {f.name}
        </text>
        <text className="opt__lab opt__lab--num" x={px + w - 14} y={py + 4.5} textAnchor="end">
          {shareLabel(f)}
        </text>
      </g>
    )
  }
  const tag = (id: FindingId, ly: number, ex: number, ey: number): JSX.Element | null => {
    const f = has(id)
    return f ? pick(f, right, ly, pillW, `M${ex} ${ey}L${XR + 14} ${ey}L${XR + 22} ${ly}L${right} ${ly}`) : null
  }
  const longAt = Math.min(130, Math.max(64, s.line ? y((Math.max(s.line, s.end * 0.6) + s.end) / 2) : 64))
  const coldW = pairs ? 210 : 160
  const cold = has('cold')
  const coldX = Math.min(XR - coldW + 10, Math.max(X0, g - coldW + 10))

  return (
    <svg width={width} height={agents.length ? 312 : 256} role="group" aria-label={`One session of ${s.requests} requests, from ${formatTokens(Math.round(s.start))} to ${formatTokens(Math.round(s.end))} tokens of context`}>
      <defs>
        <pattern id="opt-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <rect width="6" height="6" className="opt__hatch-bg" />
          <line x1="0" x2="0" y1="0" y2="6" className="opt__hatch-line" />
        </pattern>
      </defs>
      <path d={area(now.points, zero, (p) => p.top)} fill="url(#opt-hatch)" />
      <path d={area(then.points, zero, (p) => p.top)} className="opt__ground" />
      <path d={area(then.points, (p) => p.out, (p) => p.top)} className="opt__l3" />
      <path d={area(then.points, (p) => p.skills, (p) => p.out)} className={has('out') ? 'opt__l2' : 'opt__l3'} />
      <path d={area(then.points, (p) => p.rules, (p) => p.skills)} className={has('skills') ? 'opt__l4' : 'opt__l1'} />
      <path d={area(then.points, (p) => p.own, (p) => p.rules)} className={has('rules') ? 'opt__l5' : 'opt__l1'} />
      <path d={area(then.points, zero, (p) => p.own)} className="opt__l1" />
      {ticks(scale).map((v) => (
        <g key={v}>
          <line x1={X0} x2={XR} y1={y(v)} y2={y(v)} className="opt__grid" />
          <text x={X0 - 8} y={y(v) + 4} textAnchor="end">
            {formatTokens(v)}
          </text>
        </g>
      ))}
      <path d={edge(now.points)} className="opt__edge opt__edge--now" />
      <path d={edge(then.points)} className="opt__edge" />
      {cut !== null ? (
        <>
          <rect x={g} y={y(now.before)} width={9} height={Y0 - y(now.before)} className="opt__cold" fill={is('cold') ? 'url(#opt-hatch)' : undefined} />
          <rect x={g} y={y(then.before)} width={9} height={Y0 - y(then.before)} className="opt__cold" />
          <text x={g - GAP / 2} y={Y0 - 8} textAnchor="middle">
            1 h+
          </text>
        </>
      ) : null}
      <line x1={X0} x2={cut === null ? XR : g - GAP} y1={Y0} y2={Y0} className="opt__axis" />
      {cut !== null ? <line x1={g} x2={XR} y1={Y0} y2={Y0} className="opt__axis" /> : null}
      {agents.map((_, i) => {
        const a = agents[mixed[i]]
        const cutOff = a.dear && is('agents')
        return (
          <g key={i}>
            <line x1={ax(i) + 14} x2={ax(i) + 14} y1={Y0} y2={Y0 + 12} className="opt__leader" />
            <rect x={ax(i)} y={Y0 + 12} width={AGENT_W} height={agentH(a.tokens)} rx={3} className={cx('opt__agent', cutOff && 'opt__agent--cut')} fill={cutOff ? 'url(#opt-hatch)' : undefined} />
          </g>
        )
      })}
      {cold && cut !== null ? pick(cold, coldX, 24, coldW, `M${g + 4} 38L${g + 4} ${y(now.before) - 2}`) : null}
      {tag('long', longAt, XR, longAt)}
      {tag('out', 162, XR, y(Math.max(end.skills, end.out - (end.out - end.skills) / 2)))}
      {tag('skills', 194, XR, y((end.rules + end.skills) / 2))}
      {tag('rules', 226, XR, y((end.own + end.rules) / 2))}
      {agents.length ? tag('agents', 266, ax(lastAgent) + AGENT_W, Y0 + 12 + Math.min(18, agentH(agents[mixed[lastAgent]].tokens) / 2)) : null}
    </svg>
  )
}
