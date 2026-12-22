import type { WeekStats, WrappedStats } from '@shared/api/overview'
import { formatCount } from '@shared/format'
import { formatTokens } from '@shared/limits'
import { formatUsd, type PlanChoice } from '@shared/prices'
import { HEATMAP_WEEKS, REPO_LABEL, addDays, formatDuration, formatRange, formatSince, heatmapStart, planLabel, weekValue, weekday } from '@shared/wrapped'

/**
 * The share cards, drawn on a canvas at 2x (2400x1350) from a 1200x675 layout: one figure on the left, and on the right
 * the time it took as stacks of containers, the highest one in clay with its amount. A week has a stack per day
 * (drawWeekCard), all time a stack per week (drawCard). The dialog shows this same canvas scaled down, so what you see
 * is what Copy / Save / Post send. Always dark, whatever the app theme.
 */

export const CARD_W = 1200
export const CARD_H = 675
const SCALE = 2
const PAD = 56
const GAP = 56
const LEFT_W = Math.round(((CARD_W - PAD * 2 - GAP) * 4) / 10)
const RIGHT_X = PAD + LEFT_W + GAP
const RIGHT_W = CARD_W - PAD - RIGHT_X

const BG = '#0e0e0d'
const TEXT = '#faf9f5'
const TEXT_2 = '#b9b7af'
const TEXT_3 = '#9c9a91'
const QUIET = '#66645d'
const CLAY = '#d97757'
const RIB = 'rgba(0, 0, 0, 0.2)'

type Ctx = CanvasRenderingContext2D

const sans = (): string => getComputedStyle(document.documentElement).getPropertyValue('--font-sans').trim() || 'system-ui, sans-serif'

/** Fonts ready, canvas sized, background painted. */
async function begin(canvas: HTMLCanvasElement): Promise<{ ctx: Ctx; f: string }> {
  await document.fonts.ready
  canvas.width = CARD_W * SCALE
  canvas.height = CARD_H * SCALE
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Canvas is not available')
  ctx.setTransform(SCALE, 0, 0, SCALE, 0, 0)
  ctx.textBaseline = 'alphabetic'
  ctx.textAlign = 'left'
  ctx.fillStyle = BG
  ctx.fillRect(0, 0, CARD_W, CARD_H)
  return { ctx, f: sans() }
}

function text(ctx: Ctx, f: string, s: string, x: number, y: number, px: number, color: string, weight = 400, spacing = 0): void {
  ctx.font = `${weight} ${px}px ${f}`
  ctx.letterSpacing = `${spacing * px}px`
  ctx.fillStyle = color
  ctx.fillText(s, x, y)
}

function widthOf(ctx: Ctx, f: string, s: string, px: number, weight = 400, spacing = 0): number {
  ctx.font = `${weight} ${px}px ${f}`
  ctx.letterSpacing = `${spacing * px}px`
  return ctx.measureText(s).width
}

/** The parts joined with middle dots, a new line where the next one no longer fits. */
function wrap(ctx: Ctx, f: string, parts: string[], px: number): string[] {
  const lines: string[] = []
  for (const part of parts) {
    const last = lines[lines.length - 1]
    if (last !== undefined && widthOf(ctx, f, `${last} · ${part}`, px) <= LEFT_W) lines[lines.length - 1] = `${last} · ${part}`
    else lines.push(part)
  }
  return lines
}

/** The app icon at `size` (build/icon.svg, as in shell/Mark.tsx on dark). */
function mark(ctx: Ctx, x: number, y: number, size: number): void {
  ctx.save()
  ctx.translate(x, y)
  ctx.scale(size / 824, size / 824)
  ctx.translate(-100, -100)
  ctx.fillStyle = TEXT
  ctx.beginPath()
  ctx.roundRect(100, 100, 824, 824, 185)
  ctx.fill()
  ctx.strokeStyle = BG
  ctx.lineWidth = 80
  ctx.lineCap = 'round'
  ctx.stroke(new Path2D('M 236 552 C 282 458, 372 452, 442 512 C 512 572, 602 568, 650 474'))
  ctx.fillStyle = CLAY
  ctx.beginPath()
  ctx.roundRect(716, 372, 100, 284, 16)
  ctx.fill()
  ctx.restore()
}

interface Figure {
  /** Quiet and smaller, before the number ("≈ $"). */
  before?: string
  number: string
  /** Quiet and smaller, after it ("messages"). */
  after?: string
  /** Under the figure. */
  under: string[]
  /** At the foot. */
  foot: string[]
}

/** The left column: whose card it is, the figure, and the facts at the foot. */
function figure(ctx: Ctx, f: string, { before = '', number, after = '', under, foot }: Figure): void {
  mark(ctx, PAD, PAD, 48)
  text(ctx, f, 'Claudock', PAD + 62, PAD + 20, 24, TEXT, 500, -0.01)
  text(ctx, f, REPO_LABEL, PAD + 62, PAD + 45, 18, TEXT_3)

  const small = (px: number): number => Math.round(px * 0.5)
  const total = (px: number): number =>
    (before ? widthOf(ctx, f, before, small(px), 450) + 6 : 0) + widthOf(ctx, f, number, px, 450, -0.045) + (after ? widthOf(ctx, f, after, small(px), 400) + 14 : 0)
  let px = 104
  // a word after the number goes under it rather than shrinking it
  const wordUnder = after !== '' && total(px) > LEFT_W
  const unit = wordUnder ? '' : after
  const width = (n: number): number => total(n) - (wordUnder ? widthOf(ctx, f, after, small(n), 400) + 14 : 0)
  while (px > 56 && width(px) > LEFT_W) px -= 4

  const lines = wrap(ctx, f, wordUnder ? [after, ...under] : under, 24)
  const footLines = wrap(ctx, f, foot, 22)
  const midH = px * 0.74 + (lines.length ? 14 + lines.length * 34 : 0)
  const footH = footLines.length * 32
  const top = PAD + 48
  const base = top + (CARD_H - PAD - footH - top - midH) / 2 + px * 0.74

  let x = PAD
  if (before) {
    text(ctx, f, before, x, base, small(px), TEXT_3, 450)
    x += widthOf(ctx, f, before, small(px), 450) + 6
  }
  text(ctx, f, number, x, base, px, TEXT, 450, -0.045)
  x += widthOf(ctx, f, number, px, 450, -0.045)
  if (unit) text(ctx, f, unit, x + 14, base, small(px), TEXT_3)
  lines.forEach((l, i) => text(ctx, f, l, PAD, base + 14 + (i + 1) * 34 - 6, 24, TEXT_2))
  footLines.forEach((l, i) => text(ctx, f, l, PAD, CARD_H - PAD - footH + (i + 1) * 32 - 6, 22, TEXT_2))
}

interface Stack {
  value: number
  /** Under the stack; '' for none. */
  label: string
}

/** What one container stands for: the smallest 1, 2 or 5 × 10ⁿ that keeps the highest stack within `most`. */
function containerSize(max: number, most: number): number {
  for (let ten = 10 ** Math.floor(Math.log10(max / most)); ; ten *= 10) {
    for (const m of [1, 2, 5]) if (max / (m * ten) <= most) return m * ten
  }
}

/** The right column: one stack of containers per day or week, standing on their labels. */
function stacks(ctx: Ctx, f: string, list: Stack[], amount: (n: number) => string, look: { h: number; gap: number; between: number; radius: number; px: number }): void {
  const { h, gap, between, radius, px } = look
  const colW = (RIGHT_W - between * (list.length - 1)) / list.length
  const ground = CARD_H - PAD - px - 12
  const max = Math.max(...list.map((s) => s.value))
  // room for the highest stack's amount above it
  const most = Math.floor((ground - PAD - px - 12) / (h + gap))
  const size = max > 0 ? containerSize(max, most) : 1
  const top = list.findIndex((s) => max > 0 && s.value === max)
  list.forEach((s, i) => {
    const x = RIGHT_X + i * (colW + between)
    const n = s.value > 0 ? Math.max(1, Math.round(s.value / size)) : 0
    for (let k = 0; k < n; k++) {
      const y = ground - (k + 1) * h - k * gap
      ctx.save()
      ctx.beginPath()
      ctx.roundRect(x, y, colW, h, radius)
      ctx.clip()
      ctx.fillStyle = i === top ? CLAY : QUIET
      ctx.fillRect(x, y, colW, h)
      ctx.fillStyle = RIB
      for (let r = 4; r < colW - 1; r += 8) ctx.fillRect(x + r, y, 1, h)
      ctx.restore()
    }
    const mid = x + colW / 2
    ctx.textAlign = 'center'
    if (s.label) text(ctx, f, s.label, mid, CARD_H - PAD - 4, px, i === top ? TEXT : TEXT_3)
    if (i === top) {
      const label = amount(max)
      const half = widthOf(ctx, f, label, px + 3, 500) / 2
      text(ctx, f, label, Math.min(CARD_W - PAD - half, Math.max(RIGHT_X + half, mid)), ground - n * (h + gap) - 8, px + 3, TEXT, 500)
    }
    ctx.textAlign = 'left'
  })
}

const month = (date: string): string => new Date(`${date}T00:00:00Z`).toLocaleDateString('en', { month: 'short', timeZone: 'UTC' })

/** Draws the all-time card into `canvas` (sets its size). Resolves when fonts are ready and the drawing is done. */
export async function drawCard(canvas: HTMLCanvasElement, stats: WrappedStats): Promise<void> {
  const { ctx, f } = await begin(canvas)
  figure(ctx, f, {
    number: formatCount(stats.total ?? 0),
    after: stats.unit,
    under: stats.since ? [`since ${formatSince(stats.since)}`] : [],
    foot: [
      stats.sessions === null ? '' : `${formatCount(stats.sessions)} ${stats.sessions === 1 ? 'session' : 'sessions'}`,
      stats.topModel ? `mostly ${stats.topModel}` : '',
      stats.longestSessionMs === null ? '' : `longest ${formatDuration(stats.longestSessionMs)}`,
      stats.longestRunDays === null || stats.longestRunDays < 2 ? '' : `${formatCount(stats.longestRunDays)} days in a row`
    ].filter(Boolean)
  })

  // the last 26 weeks, Sunday to Saturday; a month is named under its first whole week
  const start = heatmapStart(stats.asOf)
  const days = (HEATMAP_WEEKS - 1) * 7 + weekday(stats.asOf) + 1
  const weeks: Stack[] = Array.from({ length: HEATMAP_WEEKS }, (_, i) => {
    const first = addDays(start, i * 7)
    return { value: 0, label: i === 0 || month(first) !== month(addDays(first, -7)) ? month(first) : '' }
  })
  // the first column holds what is left of its month: named only when the next name leaves it room
  if (weeks.slice(1, 3).some((w) => w.label)) weeks[0].label = ''
  for (let i = 0; i < days; i++) weeks[Math.floor(i / 7)].value += stats.daily[addDays(start, i)] ?? 0
  stacks(ctx, f, weeks, formatCount, { h: 14, gap: 4, between: 5, radius: 3.5, px: 17 })
}

/** Draws one week's card: its value at API prices (or its tokens), and each day of it. */
export async function drawWeekCard(canvas: HTMLCanvasElement, w: WeekStats, plan: PlanChoice): Promise<void> {
  const { ctx, f } = await begin(canvas)
  const value = weekValue(w, plan)
  const usd = value !== null
  const at = usd ? value.search(/\d/) : 0
  // a model Anthropic's price page has no row for is named, never dropped: its tokens are not in the value
  const unpriced = usd ? w.models.filter((m) => m.usd === null && m.tokens > 0) : []
  const beside = planLabel(w, plan)
  figure(ctx, f, {
    before: usd ? value.slice(0, at) : undefined,
    number: usd ? value.slice(at) : formatTokens(w.tokens),
    after: usd ? undefined : 'tokens',
    under: [...(usd ? ['at API prices'] : []), ...(beside ? [beside] : []), ...(unpriced.length ? [`without ${unpriced[0].name}${unpriced.length > 1 ? ` +${unpriced.length - 1}` : ''}`] : [])],
    foot: [
      formatRange(w.start, w.end).replace(/^(\d+) – (\d+ \S+)$/, '$1–$2'),
      `${formatCount(w.sessions)} ${w.sessions === 1 ? 'session' : 'sessions'}`,
      `${formatCount(w.prompts)} ${w.prompts === 1 ? 'prompt' : 'prompts'}`
    ]
  })
  stacks(
    ctx,
    f,
    w.days.map((d) => ({ value: d.future ? 0 : usd ? d.usd : d.tokens, label: new Date(`${d.date}T00:00:00Z`).toLocaleDateString('en', { weekday: 'narrow', timeZone: 'UTC' }) })),
    usd ? formatUsd : formatTokens,
    { h: 28, gap: 5, between: 16, radius: 6, px: 19 }
  )
}

/** PNG bytes of the drawn card. */
export function cardPng(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) return reject(new Error('Could not make the image'))
      blob.arrayBuffer().then((b) => resolve(new Uint8Array(b)), reject)
    }, 'image/png')
  })
}
