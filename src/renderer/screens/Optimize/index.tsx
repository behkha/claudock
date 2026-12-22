import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Copy } from 'lucide-react'
import type { FindingId, OptimizeFinding, OptimizeState } from '@shared/api/optimize'
import { MIN_SESSIONS, MIN_SHARE, OPTIMIZE_DAYS, formatShare } from '@shared/api/optimize'
import { formatBytes } from '@shared/format'
import { Button, EmptyState, PageLayout, Spinner, Toggle, useToast } from '@/components'
import { api, useApi, useEvent } from '@/lib/api'
import { cx } from '@/lib/cx'
import { ScreenTools } from '@/lib/tools'
import { Drawing, shareLabel } from './Drawing'
import './optimize.css'

type Ready = Extract<OptimizeState, { kind: 'ready' }>

export default function OptimizeScreen(): JSX.Element {
  const { data, error, reload } = useApi(() => api.optimize.get(), [])
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  useEvent('optimize:progress', setProgress)
  useEffect(() => {
    window.addEventListener('focus', reload)
    return () => window.removeEventListener('focus', reload)
  }, [reload])

  const retry = (): void => {
    setProgress(null)
    reload()
  }

  return (
    <PageLayout title="Optimize" className="opt">
      {data ? (
        <Body data={data} reload={reload} />
      ) : error ? (
        <EmptyState title="Could not measure your sessions" description={error} action={<Button onClick={retry}>Try again</Button>} />
      ) : progress ? (
        <Measuring {...progress} />
      ) : (
        <Spinner />
      )}
    </PageLayout>
  )
}

function Measuring({ done, total }: { done: number; total: number }): JSX.Element {
  const unit = formatBytes(total)
  const part = formatBytes(done)
  // "4.4 of 7.1 GB": the unit once, when both have it
  const same = part.split(' ')[1] === unit.split(' ')[1]
  return (
    <EmptyState
      title={`Measuring ${OPTIMIZE_DAYS} days`}
      description={
        <span className="opt__progress">
          <span className="opt__track" role="progressbar" aria-label={`Measuring ${OPTIMIZE_DAYS} days`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round((100 * done) / Math.max(1, total))}>
            <span className="opt__fill" style={{ width: `${(100 * done) / Math.max(1, total)}%` }} />
          </span>
          <span className="opt__num">
            {same ? part.split(' ')[0] : part} of {unit}
          </span>
        </span>
      }
    />
  )
}

function Body({ data, reload }: { data: OptimizeState; reload: () => void }): JSX.Element {
  return (
    <>
      {data.kind === 'few' ? <EmptyState title="Not enough sessions yet" description={<span className="opt__num">{`${data.sessions} of ${MIN_SESSIONS} sessions in ${OPTIMIZE_DAYS} days`}</span>} /> : null}
      {data.kind === 'none' ? <EmptyState title="Nothing worth changing" description={`No finding reaches ${MIN_SHARE}% of your last ${OPTIMIZE_DAYS} days.`} /> : null}
      {data.kind === 'ready' ? <Session data={data} reload={reload} /> : null}
      {data.unpriced.length ? <p className="opt__unpriced">No price: {data.unpriced.join(', ')}</p> : null}
    </>
  )
}

function Session({ data, reload }: { data: Ready; reload: () => void }): JSX.Element {
  const toast = useToast()
  const [draw, width] = useWidth()
  // a switch keeps the position it was flipped to: the list that comes back has it too
  const [flipped, setFlipped] = useState<Partial<Record<FindingId, boolean>>>({})
  const [touched, setTouched] = useState<FindingId | null>(null)
  const [copied, setCopied] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])

  const isOn = (f: OptimizeFinding): boolean => !f.fixed && (flipped[f.id] ?? f.on)
  const on = (id: FindingId): boolean => data.findings.some((f) => f.id === id && isOn(f))
  const listed = data.findings.filter(isOn)

  function flip(id: FindingId): void {
    const next = !on(id)
    setFlipped((p) => ({ ...p, [id]: next }))
    setTouched(id)
    api.optimize.setOn(id, next).catch((e: Error) => {
      setFlipped((p) => ({ ...p, [id]: !next }))
      toast(e.message, { kind: 'error' })
    })
  }

  async function copy(): Promise<void> {
    try {
      await api.optimize.copy(listed.map((f) => f.id))
      setCopied(true)
      clearTimeout(timer.current)
      timer.current = setTimeout(() => setCopied(false), 1600)
      // what was copied is what the findings are compared with from now on
      reload()
    } catch (e) {
      toast((e as Error).message, { kind: 'error' })
    }
  }

  return (
    <>
      <div className="card opt__draw" ref={draw}>
        {width > 0 ? <Drawing shape={data.shape} findings={data.findings} on={on} onFlip={flip} width={width} /> : null}
      </div>
      <ScreenTools>
        <div className="opt__head">
          <Button variant="primary" icon={<Copy />} disabled={listed.length === 0} onClick={() => void copy()}>
            <span aria-live="polite">{copied ? 'Copied' : 'Copy prompt'}</span>
          </Button>
        </div>
      </ScreenTools>
      <section className="card opt__sheet" aria-label="Prompt">
        <div className="opt__row">
          <div className="opt__para">{data.intro}</div>
        </div>
        {data.findings.map((f) => {
          const n = listed.indexOf(f) + 1
          return (
            <div key={f.id} className={cx('opt__row', !n && 'opt__row--off', touched === f.id && 'opt__row--flash')}>
              <Toggle checked={n > 0} disabled={f.fixed} onChange={() => flip(f.id)} aria-label={f.name} />
              <div className={cx('opt__text', f.fixed && 'opt__text--fixed')}>
                {f.fixed ? <div className="opt__para opt__para--fixed">{f.name}</div> : <div className="opt__para">{n ? `${n}. ${f.text}` : f.text}</div>}
                {f.days && f.after !== null ? <Bars f={f} days={f.days} /> : null}
              </div>
            </div>
          )
        })}
        <div className="opt__row">
          <div className="opt__para">{data.outro}</div>
        </div>
      </section>
    </>
  )
}

const BAR = 14
const STEP = 18
const BARS_H = 56
/** On a fixed finding's one line. */
const BARS_LOW = 28

/** The finding's share each day, before the copy and since, with the copy between them. */
function Bars({ f, days }: { f: OptimizeFinding; days: { before: number[]; after: number[] } }): JSX.Element {
  const height = f.fixed ? BARS_LOW : BARS_H
  const max = Math.max(1, ...days.before, ...days.after)
  const mid = 4 + days.before.length * STEP + 4
  const bar = (v: number, i: number, x: number, cls: string): JSX.Element => {
    const h = v > 0 ? Math.max(1, (v / max) * (height - 4)) : 0
    return <rect key={i} x={x} y={height - h} width={BAR} height={h} className={cls} />
  }
  return (
    <div className="opt__bars">
      <svg width={mid + 8 + days.after.length * STEP} height={height} role="img" aria-label={`${f.name}: ${formatShare(f.share)} before, ${formatShare(f.after ?? 0)} since`}>
        {days.before.map((v, i) => bar(v, i, 4 + i * STEP, 'opt__l2'))}
        <line x1={mid} x2={mid} y1={0} y2={height} className="opt__copyline" />
        {days.after.map((v, i) => bar(v, i, mid + 8 + i * STEP, 'opt__barnow'))}
      </svg>
      <span className="opt__num">{shareLabel(f)}</span>
    </div>
  )
}

/** The inside width of an element, kept current. */
function useWidth(): [React.RefObject<HTMLDivElement>, number] {
  const ref = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const measure = (): void => {
      const st = getComputedStyle(el)
      setWidth(Math.floor(el.clientWidth - parseFloat(st.paddingLeft) - parseFloat(st.paddingRight)))
    }
    measure()
    const o = new ResizeObserver(measure)
    o.observe(el)
    return () => o.disconnect()
  }, [])
  return [ref, width]
}
