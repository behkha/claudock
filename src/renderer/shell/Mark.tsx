/** The app icon in small: slate tile, ivory tilde, clay cursor (build/icon.svg). The tile turns ivory on dark. */
export function ClaudockMark({ size = 16, className }: { size?: number; className?: string }): JSX.Element {
  return (
    <svg className={className} width={size} height={size} viewBox="100 100 824 824" aria-hidden>
      <rect x="100" y="100" width="824" height="824" rx="185" fill="var(--text)" />
      <path d="M 236 552 C 282 458, 372 452, 442 512 C 512 572, 602 568, 650 474" fill="none" stroke="var(--bg)" strokeWidth="80" strokeLinecap="round" />
      <rect x="716" y="372" width="100" height="284" rx="16" fill="var(--accent)" />
    </svg>
  )
}
