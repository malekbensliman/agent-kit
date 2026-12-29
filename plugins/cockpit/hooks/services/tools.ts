// The commands the tab runs, and why one failed in the words that matter.
// shared/engine.ts keeps the first line of stderr; here that is often the
// wrong one: gcloud may print a WARNING before its ERROR, and vercel, when
// it takes itself to be run by an agent, writes its error as JSON on stdout.
//
// A function declaration on purpose: `$` crosses an import only into one.
import type { EngineInterface } from 'claude-code'

import { parseJson } from '../shared/engine'
import { words } from './model'

/** `stderr` comes with a command that worked too: vercel says there what its exit code doesn't. */
export type ToolAnswer = { isOk: true; stdout: string; stderr: string } | { isOk: false; why: string }

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
// What a tool prints is cleaned as a provider's words are: gh, gcloud and vercel echo credentials in their errors too.
const said = (text: string) => words(text, 200)

/**
 * Why a command failed, from what it printed. An `ERROR:` line wins, without
 * its prefix (`ERROR: (gcloud.auth.print-access-token) `), then the first
 * line that isn't a warning. A JSON error on stdout comes before stderr.
 */
export function reasonOf(stdout: string, stderr: string): string {
  const json = parseJson(stdout.trim())
  if (isObj(json)) {
    const error = json.error
    const message = isObj(error) ? error.message : typeof error === 'string' ? error : json.status === 'error' ? json.message : undefined
    if (typeof message === 'string' && message.trim()) return said(message)
  }
  const lines = stderr.split('\n').map(line => line.trim()).filter(Boolean)
  const error = lines.find(line => /^ERROR:/.test(line))
  if (error) return said(error.replace(/^ERROR:\s*(?:\([a-z0-9._-]+\)\s*)?/i, ''))
  return said(lines.find(line => !/^WARNING:/.test(line)) ?? lines[0] ?? '')
}

/**
 * What git is asked with, as the shared `ask()` does it: a question changes
 * nothing. Its words come in English, since `not a git repository` is told
 * by them and git answers in the terminal's language. The index is not
 * written back, which would lock out a git command of Claude's. And nothing
 * is fetched for an object a partial clone left out.
 */
export const GIT_ENV: Readonly<Record<string, string>> = { LC_ALL: 'C', GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: 'none' }

/** Runs a command and keeps why it failed. `env` is set over the cockpit's own; git gets `GIT_ENV` too. */
export async function askTool($: EngineInterface, cwd: string, argv: readonly string[], timeoutMs: number, env?: Readonly<Record<string, string>>): Promise<ToolAnswer> {
  const set = argv[0] === 'git' ? { ...env, ...GIT_ENV } : env
  try {
    const r = await $.process.run(argv, { cwd, timeoutMs, ...(set ? { env: { ...set } } : {}) })
    if (r.exitCode === 0) return { isOk: true, stdout: r.stdout, stderr: r.stderr }
    return { isOk: false, why: reasonOf(r.stdout, r.stderr) || `${argv[0]} exited with ${r.exitCode}` }
  } catch (error) {
    // It never started (not installed, say), or was still running at its limit.
    return { isOk: false, why: said(error instanceof Error ? error.message : String(error)) || `${argv[0]} gave no answer` }
  }
}

export type ToolJson = { isOk: true; value: unknown; stderr: string } | { isOk: false; why: string }

/** `askTool` for a command that prints JSON. The value is unchecked: test its shape before using it. */
export async function askToolJson($: EngineInterface, cwd: string, argv: readonly string[], timeoutMs: number, env?: Readonly<Record<string, string>>): Promise<ToolJson> {
  const answer = await askTool($, cwd, argv, timeoutMs, env)
  if (!answer.isOk) return answer
  const value = parseJson(answer.stdout)
  return value === undefined ? { isOk: false, why: `${argv[0]} answered something that isn't JSON` } : { isOk: true, value, stderr: answer.stderr }
}
