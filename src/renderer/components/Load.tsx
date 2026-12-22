import { cx } from '@/lib/cx'

export interface LoadPart {
  id: string
  name: string
  /** The part's weight. */
  value: number
  /** The weight in words, "≈ 342". */
  text: string
}

/**
 * What a session starts with, as one figure ("≈ 6.6k") and the pieces that make it up, heaviest lit.
 * `total` is the formatted figure; its sign and its unit are set smaller than the digits.
 */
export function Load({ total, unit, parts }: { total: string; unit: string; parts: LoadPart[] }): JSX.Element {
  const [, sign, digits, suffix] = /^(\D*)([\d.,]+)\s*(.*)$/.exec(total) ?? ['', '', total, '']
  const seen = parts.filter((p) => p.value > 0).sort((a, b) => b.value - a.value)
  return (
    <div className="load">
      <p className="load__total">
        {sign.trim() ? <small>{sign.trim()}</small> : null}
        {digits}
        {suffix ? <small>{suffix}</small> : null}
        <span className="sr-only"> {unit}</span>
      </p>
      <div className="load__bar" role="img" aria-label={seen.map((p) => `${p.name} ${p.text}`).join(', ') || 'Nothing measured'}>
        {seen.map((p, i) => (
          <span key={p.id} className={cx('load__part', i === 0 && 'load__part--top')} style={{ flexGrow: p.value }} title={`${p.name} · ${p.text}`} />
        ))}
      </div>
    </div>
  )
}
