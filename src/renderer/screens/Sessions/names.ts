import type { ArchivedSession } from '@shared/api/archive'

/** The folder a session ran in, by name (else the project folder Claude Code made for it). */
export function projectName(s: ArchivedSession): string {
  if (s.cwd) return s.cwd.split(/[\\/]+/).filter(Boolean).pop() ?? s.cwd
  return s.projectId.replace(/^-+/, '') || '/'
}
