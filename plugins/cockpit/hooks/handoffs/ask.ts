// Asking Claude for a handoff note. Claude writes it like any other file, into
// the repository the work is about, where the tab then finds it.
import type { EngineInterface } from 'claude-code'

import { pad } from '../model'
import { REPO_NOTES } from './model'

/** What a note has to hold, and where it goes. */
async function howTo($: EngineInterface): Promise<string> {
  const d = new Date(await $.clock.now())
  const day = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  return [
    `A handoff is a note for another session, which knows nothing of this one. Write it to \`${REPO_NOTES}/${day}-<a few words>.md\` in the repository the work is about.`,
    'Begin with a heading that names the work. Then say what the goal is, what is done and what is left, where the code is (branch and files), what was decided and why, what to watch out for, and how to tell that the work is finished. Keep secrets out.',
    'Write only the note: the person starts the session for it.',
  ].join(' ')
}

/** The person's own words that ask for one: "hand this off", "write a handoff note". */
export const ASKS = /\bhand(?:ing)?\s[^.!?\n]{0,60}\boff\b|\b(?:write|make|create|leave|draft|prepare)\s[^.!?\n]{0,60}\bhand-?off\b/i

/** What Claude is told beside such words. */
export async function beside($: EngineInterface): Promise<string> {
  return `If this asks for a handoff: ${await howTo($)}`
}

/** Asks for a note: in the person's name on their press or their command, else in the cockpit's own. A turn under way is finished first. */
export async function askForNote($: EngineInterface, what: string, consent: string, isTheirs = true): Promise<void> {
  const work = what ? `Hand this off: ${what}` : "Hand off what is left of this session's work."
  await $.prompt.submit({ text: `${work}\n\n${await howTo($)}`, ...(isTheirs ? { asUser: true } : {}), consent })
}
