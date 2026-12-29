// What the Stack tab reads, through `$` alone: the engine's own lists first,
// then the definition files beside them. Each part keeps why it failed, so the
// tab says so instead of drawing an empty list.
//
// These are `function` declarations on purpose: the engine follows `$` across
// an import only into a declaration.
import type { EngineInterface } from 'claude-code'

import { parseJson } from '../shared/engine'
import { MAX_FILES, SOURCES, frontmatter, parseMcpJson } from './model'
import type { DiskDef, Part, ServerDef, StackRaw } from './model'

// How much of each definition file is read.
const HEAD_BYTES = 4096

// The engine says whose call failed (`cockpit: $.session.usage: …`); the tab says what failed.
// Not cut here: the note's safe() covers it and only then cuts, so no piece of a key is left to show.
const why = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).split('\n')[0]?.replace(/^[\w-]+: \$\.[\w.]+: /, '') || 'no answer'

async function part<T>(work: Promise<T>): Promise<Part<T>> {
  try {
    return { isOk: true, value: await work }
  } catch (error) {
    return { isOk: false, why: why(error) }
  }
}

// A text's length in UTF-8 bytes, as `length` counts what was read.
function bytesOf(text: string): number {
  let n = 0
  for (const c of text) {
    const code = c.codePointAt(0) ?? 0
    n += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4
  }
  return n
}

/** A file's frontmatter, from its first HEAD_BYTES: a line the read cut short is left out, not shown in part. */
async function frontOf($: EngineInterface, path: string): Promise<{ text: string; fm: { name?: string; description?: string } }> {
  const text = await $.fs.read(path, { offset: 0, length: HEAD_BYTES }).then(String, () => '')
  return { text, fm: frontmatter(text, bytesOf(text) >= HEAD_BYTES - 3) }
}

/** A folder's first MAX_FILES entries, and how many more it holds. */
async function entries($: EngineInterface, dir: string, unread: { n: number }) {
  const all = await $.fs.list(dir).catch(() => [])
  unread.n += Math.max(0, all.length - MAX_FILES)
  return all.slice(0, MAX_FILES)
}

const base = (name: string) => name.replace(/\.md$/i, '')

/**
 * What an entry is: a file or a folder, a link followed to what it leads to
 * (a dotfiles repo often links agents and commands in), or something else.
 */
async function kindOf($: EngineInterface, path: string, e: { kind: string; isLink: boolean }): Promise<string> {
  if (e.kind !== 'other' || !e.isLink) return e.kind
  return $.fs.stat(path).then(s => s.kind, () => 'other')
}

/** `<dir>/*.md`: agents and output styles, named by their frontmatter or their file. */
async function markdownDefs($: EngineInterface, dir: string, scope: DiskDef['scope'], unread: { n: number }): Promise<DiskDef[]> {
  const out: DiskDef[] = []
  for (const e of await entries($, dir, unread)) {
    const path = `${dir}/${e.name}`
    if (!/\.md$/i.test(e.name) || (await kindOf($, path, e)) !== 'file') continue
    const { fm } = await frontOf($, path)
    out.push({ scope, name: fm.name || base(e.name), description: fm.description ?? '', path })
  }
  return out
}

/** `<dir>/<name>/SKILL.md`: one skill per folder. */
async function skillDefs($: EngineInterface, dir: string, scope: DiskDef['scope'], unread: { n: number }): Promise<DiskDef[]> {
  const out: DiskDef[] = []
  for (const e of await entries($, dir, unread)) {
    if ((await kindOf($, `${dir}/${e.name}`, e)) !== 'dir') continue
    const path = `${dir}/${e.name}/SKILL.md`
    const { text, fm } = await frontOf($, path)
    if (!text) continue
    out.push({ scope, name: fm.name || e.name, description: fm.description ?? '', path })
  }
  return out
}

/** `<dir>/*.md` and one folder down, `<sub>/<name>.md` as `sub:name`. */
async function commandDefs($: EngineInterface, dir: string, scope: DiskDef['scope'], unread: { n: number }): Promise<DiskDef[]> {
  const out: DiskDef[] = []
  for (const e of await entries($, dir, unread)) {
    const path = `${dir}/${e.name}`
    const kind = await kindOf($, path, e)
    if (kind === 'file' && /\.md$/i.test(e.name)) {
      out.push({ scope, name: base(e.name), description: (await frontOf($, path)).fm.description ?? '', path })
    } else if (kind === 'dir') {
      for (const f of await entries($, path, unread)) {
        const inner = `${path}/${f.name}`
        if (!/\.md$/i.test(f.name) || (await kindOf($, inner, f)) !== 'file') continue
        out.push({ scope, name: `${e.name}:${base(f.name)}`, description: (await frontOf($, inner)).fm.description ?? '', path: inner })
      }
    }
  }
  return out
}

async function mcpJson($: EngineInterface, root: string): Promise<Part<readonly ServerDef[]> | undefined> {
  if (!root) return undefined
  const path = `${root}/.mcp.json`
  if (!(await $.fs.exists(path).catch(() => false))) return undefined
  const text = await $.fs.read(path).then(String, (error: unknown) => ({ error }))
  if (typeof text !== 'string') return { isOk: false, why: why(text.error) }
  const value = parseJson(text)
  return value === undefined ? { isOk: false, why: "it isn't JSON" } : { isOk: true, value: parseMcpJson(value) }
}

/** Everything the Stack tab draws from, as the engine and the disk give it now. */
export async function readStack($: EngineInterface): Promise<StackRaw> {
  const [home, configDir, root] = await Promise.all([
    $.env.get('HOME').then(v => v ?? '', () => ''),
    $.env.get('CLAUDE_CONFIG_DIR').then(v => v ?? '', () => ''),
    $.session.root().catch(() => ''),
  ])
  const user = configDir || (home ? `${home}/.claude` : '')
  const project = root ? `${root}/.claude` : ''
  const [plugins, servers, rules, mode, usage, commands, merged, rows, ...layers] = await Promise.all([
    $.state.get({ plugin: 'engine', key: 'plugins' }).then(r => r.value, () => undefined),
    $.state.get({ plugin: 'engine', key: 'servers' }).then(r => r.value, () => undefined),
    $.state.get({ plugin: 'engine', key: 'rules' }).then(r => r.value, () => undefined),
    $.state.get({ plugin: 'engine', key: 'mode' }).then(r => r.value, () => undefined),
    part($.session.usage({ breakdown: 'summary' })),
    part($.command.list()),
    part($.settings.read()),
    $.config.list().catch(() => []),
    ...SOURCES.map(source => part($.settings.read({ source }))),
  ])
  const breakdown = usage.isOk
    ? usage.value.context.breakdown
      ? ({ isOk: true, value: usage.value.context.breakdown } as const)
      : ({ isOk: false, why: 'the engine gave no breakdown' } as const)
    : usage
  const style = rows.find(r => /outputstyle/i.test(r.key))
  // Entries past what a folder is read for, by kind: said, never dropped unsaid.
  const unread = { agents: { n: 0 }, skills: { n: 0 }, commands: { n: 0 }, styles: { n: 0 } }
  const [agentsU, agentsP, skillsU, skillsP, commandsU, commandsP, stylesU, stylesP, servers2] = await Promise.all([
    user ? markdownDefs($, `${user}/agents`, 'user', unread.agents) : [],
    project ? markdownDefs($, `${project}/agents`, 'project', unread.agents) : [],
    user ? skillDefs($, `${user}/skills`, 'user', unread.skills) : [],
    project ? skillDefs($, `${project}/skills`, 'project', unread.skills) : [],
    user ? commandDefs($, `${user}/commands`, 'user', unread.commands) : [],
    project ? commandDefs($, `${project}/commands`, 'project', unread.commands) : [],
    user ? markdownDefs($, `${user}/output-styles`, 'user', unread.styles) : [],
    project ? markdownDefs($, `${project}/output-styles`, 'project', unread.styles) : [],
    mcpJson($, root),
  ])
  return {
    root,
    home,
    plugins,
    servers,
    rules,
    mode,
    breakdown,
    commands,
    layers: SOURCES.map((source, i) => ({ source, settings: layers[i] ?? { isOk: false, why: 'not read' } })),
    merged,
    styleRow: style ? { value: style.value, isLocked: style.isLocked } : undefined,
    files: {
      agents: [...agentsP, ...agentsU],
      skills: [...skillsP, ...skillsU],
      commands: [...commandsP, ...commandsU],
      styles: [...stylesP, ...stylesU],
    },
    unread: { agents: unread.agents.n, skills: unread.skills.n, commands: unread.commands.n, styles: unread.styles.n },
    mcpJson: servers2,
  }
}
