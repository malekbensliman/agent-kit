// Whether a file may be shown, opened in an editor or named to Claude. Asked
// before anything is read: of its name, of where it really leads (a link to
// `.env` is `.env`, and one that leaves the folder leads nowhere the tab
// goes), and of the session's permission rules, through the engine. When
// where it leads or what the rules say cannot be known, the answer is no.
import type { EngineInterface } from 'claude-code'

import type { FilesRoot } from '../../types'
import { plain } from '../model'
import { insideReal } from './git'
import { coverSeen, displayName, keyOf, secretFolder, secretReason } from './model'

export const UNCHECKED = "the permission rules couldn't be checked"

/** Why a rule keeps Claude from reading a file, by asking the engine, never by matching the rule's words. */
export async function ruleGuard($: EngineInterface, abs: string): Promise<string | undefined> {
  let verdict: Awaited<ReturnType<EngineInterface['tool']['check']>> | undefined
  try {
    verdict = await $.tool.check({ tool: 'Read', input: { file_path: abs } })
  } catch {
    return UNCHECKED
  }
  const rule = verdict?.rule ? ` (${plain(coverSeen(verdict.rule), 80)})` : ''
  if (verdict?.decision === 'allow') return undefined
  if (verdict?.decision === 'deny') return `the permission rules deny Claude reading it${rule}`
  // The mode's own ask names no rule: only a rule's ask protects the file.
  if (verdict?.decision === 'ask') return verdict.rule ? `a permission rule asks before Claude reads it${rule}` : undefined
  return UNCHECKED
}

/**
 * Why what a link leads to inside the folder is not to be shown, by its name there; undefined
 * when nothing says so. Judged as what it is, a folder or a file (`.env.example` is the one
 * .env file that may be read, and no folder), by its path from the root and by its whole
 * path under the project's folder, as any other row is.
 */
export function leadsGuard(r: Pick<FilesRoot, 'root' | 'real'>, inside: string, real: string, isDir: boolean): string | undefined {
  const why = isDir ? (secretFolder(inside) ?? secretFolder(real)) : (secretReason(inside, r.root) ?? secretReason(real, r.real))
  return why ? `it leads to ${displayName(inside)}: ${why}` : undefined
}

export const OUTSIDE = 'it leads outside the folder'

/** Why a link that leaves the folder gets a lock as well: what it lands on is a secret by its name, a folder of them or a file. */
export function outsideGuard(r: Pick<FilesRoot, 'real'>, real: string, isDir: boolean): string | undefined {
  if (isDir) {
    const why = secretFolder(real)
    return why ? `${OUTSIDE}, to a folder: ${why}` : undefined
  }
  // By its whole path alone first: what a project may call its own (a `secrets` folder it lies in) excuses nothing outside it.
  const why = secretReason(real) ?? secretReason(real, r.real)
  return why ? `${OUTSIDE}, to a file that ${why.slice(3)}` : undefined
}

/** Where a path lands: inside the root, outside it, nowhere at all, or nowhere that can be looked at. */
export type Where =
  | { is: 'inside'; real: string; inside: string; isDir: boolean }
  | { is: 'outside'; real: string; isDir: boolean }
  | { is: 'missing' }
  | { is: 'unknown'; isLink: boolean }

export async function whereOf($: EngineInterface, r: FilesRoot, abs: string): Promise<Where> {
  let stat: Awaited<ReturnType<EngineInterface['fs']['stat']>>
  try {
    stat = await $.fs.stat(abs, { resolve: true })
  } catch (error) {
    // Only "it is not there" is an answer; a look that failed any other way says nothing.
    return /ENOENT/.test(error instanceof Error ? error.message : String(error)) ? { is: 'missing' } : { is: 'unknown', isLink: false }
  }
  // No landing place: a link to nothing, or a look that was refused. Either way it is not known.
  if (!stat.realPath) return { is: 'unknown', isLink: stat.isLink }
  const inside = insideReal(r.real, stat.realPath)
  const isDir = stat.kind === 'dir'
  return inside === undefined ? { is: 'outside', real: stat.realPath, isDir } : { is: 'inside', real: stat.realPath, inside, isDir }
}

/** What the guard says of a file: why it stays closed, where it lands, and whether a secret's name is the reason. */
export type Verdict = { why?: string; where?: Where; isSecret?: boolean }

export async function judge($: EngineInterface, r: FilesRoot, rel: string): Promise<Verdict> {
  // By its name first, and by the folders above the root too: a session in `~/.aws` shows a folder of credentials.
  const byName = secretReason(rel, r.root) ?? secretReason(`${r.real}/${rel}`, r.real)
  if (byName) return { why: byName, isSecret: true }
  const abs = `${r.root}/${rel}`
  const where = await whereOf($, r, abs)
  if (where.is === 'unknown') return { why: where.isLink ? "it is a link, and where it leads isn't there or can't be looked at" : "where it really is can't be looked at", where }
  if (where.is === 'outside') {
    const there = outsideGuard(r, where.real, where.isDir)
    return { why: there ?? OUTSIDE, where, isSecret: there !== undefined }
  }
  if (where.is === 'inside' && keyOf(where.inside, r.isCaseless) !== keyOf(rel, r.isCaseless)) {
    const there = leadsGuard(r, where.inside, where.real, where.isDir)
    if (there) return { why: there, where, isSecret: true }
  }
  const rule = await ruleGuard($, abs)
  if (rule) return { why: rule, where }
  if (where.is === 'inside' && where.real !== abs) {
    const there = await ruleGuard($, where.real)
    if (there) return { why: `it leads to ${displayName(where.inside)}: ${there}`, where }
  }
  return { where }
}

/** Why a file is never shown, opened in an editor or mentioned; undefined when it may be. */
export async function guardOf($: EngineInterface, r: FilesRoot, rel: string): Promise<string | undefined> {
  return (await judge($, r, rel)).why
}
