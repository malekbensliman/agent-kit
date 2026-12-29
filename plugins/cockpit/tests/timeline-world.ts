// A small world for the timeline's mounted tests: a folder on an in-memory
// disk, a repository in it, and git answering the commands the timeline's
// store runs, as git does. Real git is tried on real folders elsewhere; this
// keeps the tests fast and the same on every machine.
import { mock } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'

type On = Parameters<TestBody>[1]

export const ROOT = '/work/repo'
export const HOME = '/home/me'

type Node = { kind: 'file' | 'link' | 'dir'; data: string; mode?: '100644' | '100755'; perm?: string }
type Entry = { mode: string; oid: string }
type Obj = { type: 'blob'; data: string } | { type: 'tree'; entries: Record<string, Entry> } | { type: 'commit'; tree: string; message: string; at: number }
type Result = { exitCode: number; stdout: string; stderr: string; isStdoutTruncated: boolean; isStderrTruncated: boolean }

const done = (stdout = '', exitCode = 0, stderr = ''): Result => ({ exitCode, stdout, stderr, isStdoutTruncated: false, isStderrTruncated: false })

/** A 40-digit hex name for a text, as git names objects. */
export function oid(text: string): string {
  let out = ''
  for (let round = 0; round < 5; round++) {
    let h = 0x811c9dc5 ^ round
    for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619)
    out += (h >>> 0).toString(16).padStart(8, '0')
  }
  return out
}

const dirOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')))

export class World {
  fs = new Map<string, Node>()
  /** When each file was last written, by the mocked clock: what fs.list and fs.stat answer. */
  mtimes = new Map<string, number>()
  tracked = new Set<string>()
  ignored: RegExp[] = [/\.log$/, /^build\//]
  objects = new Map<string, Obj>()
  refs = new Map<string, string>()
  /** What ran and what was written, in order: git's subcommands and the file system's changes. */
  log: string[] = []
  sid = 's1'
  /** Where the session stands, and what its environment holds: set before `engine()`, or changed as a test goes. */
  cwd = ROOT
  env: Record<string, string> = { HOME }
  /** The commands the plugin registered. */
  commands: string[] = []
  isBusy = false
  agents: object[] = []
  toasts: string[] = []
  loads: unknown[] = []
  rows: { role: 'user' | 'assistant'; text: string; toolUses: never[]; handle: string; uuid: string }[] = []
  /** A git subcommand that answers only after this many ms of the mocked clock, or one that fails. */
  slow: Record<string, number> = {}
  broken: Record<string, string> = {}
  isRepo = true
  /** Folders nobody may enter, whole paths: git warns and lists nothing in them. A file with the bits 000 can't be read either. */
  closed = new Set<string>()
  /** The umask git writes files under: 022 gives 644, 077 gives 600. */
  umask = 0o022
  /** Runs as the timeline asks which subagents run: a way to change the disk between two of its steps. */
  onAgentList?: () => void
  /** Answers a command in the world's place when it gives one: a way to make one git command fail as real git does. */
  /** Runs as a removal arrives, before it is judged: a way to write a file in the last moment. */
  onRemove?: (path: string) => void
  onRun?: (sub: string, args: readonly string[], env: Record<string, string>, stdin: string) => Result | undefined
  /** Counts every write of a file, so that a file written again stands at another version. */
  private writes = 0
  private versions = new Map<string, number>()
  now: () => number = () => 0

  constructor() {
    this.mkdir(ROOT)
    this.mkdir(`${ROOT}/.git`)
  }

  mkdir(path: string) {
    const parts = path.split('/').filter(Boolean)
    for (let i = 1; i <= parts.length; i++) {
      const p = `/${parts.slice(0, i).join('/')}`
      if (!this.fs.has(p)) this.fs.set(p, { kind: 'dir', data: '' })
    }
  }

  write(path: string, data: string, mode: '100644' | '100755' = '100644') {
    this.mkdir(dirOf(path))
    this.fs.set(path, { kind: 'file', data, mode })
    this.mtimes.set(path, this.now())
    this.versions.set(path, ++this.writes)
  }

  /** A file's permission bits, in octal: as set, or as git writes a file (644, or 755 for one that can be run). */
  perm(path: string) {
    const node = this.fs.get(path)
    return node?.perm ?? (node?.mode === '100755' ? '755' : '644')
  }

  chmod(path: string, perm: string) {
    const node = this.fs.get(path)
    if (node) node.perm = perm
  }

  link(path: string, target: string) {
    this.mkdir(dirOf(path))
    this.fs.set(path, { kind: 'link', data: target })
  }

  remove(path: string) {
    for (const key of [...this.fs.keys()]) if (key === path || key.startsWith(`${path}/`)) this.fs.delete(key)
  }

  read(path: string) {
    return this.fs.get(path)?.data
  }

  /** Files of the repository, relative, with their bytes. */
  files(): Record<string, string> {
    const out: Record<string, string> = {}
    for (const [path, node] of this.fs) if (node.kind !== 'dir' && path.startsWith(`${ROOT}/`) && !path.startsWith(`${ROOT}/.git/`)) out[path.slice(ROOT.length + 1)] = node.data
    return out
  }

  /** A file of the repository, committed. */
  track(rel: string, data: string) {
    this.write(`${ROOT}/${rel}`, data)
    this.tracked.add(rel)
  }

  private children(dir: string) {
    const out: string[] = []
    for (const path of this.fs.keys()) if (dirOf(path) === dir && path !== dir) out.push(path)
    return out.sort()
  }

  private put(obj: Obj): string {
    const id = oid(JSON.stringify(obj))
    this.objects.set(id, obj)
    return id
  }

  private entryFor(abs: string): Entry | undefined {
    const node = this.fs.get(abs)
    if (!node || node.kind === 'dir') return undefined
    return { mode: node.kind === 'link' ? '120000' : (node.mode ?? '100644'), oid: this.put({ type: 'blob', data: node.data }) }
  }

  private loadIndex(path: string): Record<string, Entry> {
    const text = this.read(path)
    return text ? (JSON.parse(text) as Record<string, Entry>) : {}
  }

  private saveIndex(path: string, index: Record<string, Entry>) {
    this.write(path, JSON.stringify(index))
  }

  private treeOf(id: string): Record<string, Entry> | undefined {
    const obj = this.objects.get(id)
    if (obj?.type === 'commit') return this.treeOf(obj.tree)
    if (obj?.type === 'tree') return obj.entries
    return undefined
  }

  private isIgnored(rel: string) {
    return this.ignored.some(r => r.test(rel))
  }

  /** git as the timeline runs it: `env -u … NAME=value … git -C dir -c … sub args`. */
  run(argv: readonly string[], stdin = ''): Result {
    let i = 0
    const env: Record<string, string> = {}
    if (argv[0] === 'env') {
      i = 1
      while (i < argv.length) {
        const a = argv[i] ?? ''
        if (a === '-u') i += 2
        else if (/^[A-Z_][A-Z0-9_]*=/.test(a)) {
          env[a.slice(0, a.indexOf('='))] = a.slice(a.indexOf('=') + 1)
          i += 1
        } else break
      }
    }
    const cmd = argv.slice(i)
    if (cmd[0] === 'mkdir') {
      for (const p of cmd.slice(1)) if (p.startsWith('/')) this.mkdir(p)
      return done()
    }
    if (cmd[0] === 'chmod') {
      // A Mac's chmod: options end at `--`, then the mode. After the mode, `--` is a file's name.
      const rest = cmd[1] === '--' ? cmd.slice(2) : cmd.slice(1)
      const missing = rest.slice(1).filter(p => !this.fs.has(p))
      for (const p of rest.slice(1)) this.chmod(p, rest[0] ?? '')
      return missing.length ? done('', 1, `chmod: ${missing[0]}: No such file or directory`) : done()
    }
    if (cmd[0] === 'rm' && cmd[1] === '-r' && cmd[2] === '--') {
      for (const p of cmd.slice(3)) if (p.startsWith(`${HOME}/`)) this.remove(p)
      return done()
    }
    if (cmd[0] === 'xargs' && cmd[2] === 'stat') {
      // BSD's stat, as a Mac has it: `-f '%p %N'`, the mode whole in octal.
      if (cmd[3] !== '-f') return done('', 1, 'stat: illegal option -- c')
      const lines = stdin.split('\0').filter(Boolean).flatMap(p => {
        const node = this.fs.get(p)
        return node ? [`${node.kind === 'dir' ? '40755' : node.kind === 'link' ? '120755' : `100${this.perm(p)}`} ${p}\n`] : []
      })
      return done(lines.join(''))
    }
    if (cmd[0] === 'xargs' && cmd[2] === 'sh') {
      // `test -r` on each: a file with no bits at all, or one in a folder nobody may enter, can't be read.
      // Nor can a file that is not there, unless the script asks `test -e` first, as sh would have it.
      const isGone = (p: string) => !this.fs.has(p) && !(cmd[4] ?? '').includes('[ ! -e "$f" ]')
      const shut = stdin.split('\0').filter(p => p && (isGone(p) || this.fs.get(p)?.perm === '000' || [...this.closed].some(dir => p.startsWith(`${dir}/`))))
      return done(shut.map(p => `${p}\0`).join(''))
    }
    if (cmd[0] !== 'git') return done('', 127, `${cmd[0]}: not found`)
    let j = 1
    let cwd = ''
    while (j < cmd.length) {
      if (cmd[j] === '-C') {
        cwd = cmd[j + 1] ?? ''
        j += 2
      } else if (cmd[j] === '-c') j += 2
      else if (cmd[j] === '--git-dir' || cmd[j] === '--work-tree') j += 2
      else if ((cmd[j] ?? '').startsWith('--literal')) j += 1
      else break
    }
    const sub = cmd[j] ?? ''
    const args = cmd.slice(j + 1)
    const workTree = cmd.includes('--work-tree') ? (cmd[cmd.indexOf('--work-tree') + 1] ?? '') : ''
    if (this.broken[sub]) return done('', 128, this.broken[sub])
    const scripted = this.onRun?.(sub, args, env, stdin)
    if (scripted) return scripted
    this.log.push(`git ${sub}`)
    const index = env.GIT_INDEX_FILE ?? ''
    const z = (paths: readonly string[]) => paths.map(p => `${p}\0`).join('')
    const names = stdin.split('\0').filter(Boolean)

    switch (sub) {
      case 'rev-parse':
        if (!this.isRepo || !(cwd === ROOT || cwd.startsWith(`${ROOT}/`))) return done('', 128, 'fatal: not a git repository (or any of the parent directories): .git')
        return done(`${ROOT}\n${ROOT}/.git\n`)
      case 'config':
        return done('', 1)
      case 'init':
        this.write(`${args.at(-1)}/HEAD`, 'ref: refs/heads/main\n')
        this.chmod(`${args.at(-1)}/HEAD`, (0o666 & ~this.umask).toString(8))
        return done()
      case 'ls-files': {
        if (!env.GIT_DIR) {
          if (args.includes('-s')) return done([...this.tracked].sort().map(p => `100644 ${'0'.repeat(40)} 0\t${p}\0`).join(''))
          // Untracked and not ignored; a folder holding its own .git is a nested repository.
          const out: string[] = []
          let warned = ''
          const walk = (dir: string) => {
            for (const path of this.children(dir)) {
              const rel = path.slice(ROOT.length + 1)
              const node = this.fs.get(path)
              if (rel === '.git' || this.isIgnored(rel)) continue
              if (node?.kind === 'dir') {
                if (this.closed.has(path)) warned += `warning: could not open directory '${rel}/': Permission denied\n`
                else if (this.fs.has(`${path}/.git`)) out.push(`${rel}/`)
                else walk(path)
              } else if (!this.tracked.has(rel)) out.push(rel)
            }
          }
          walk(ROOT)
          return done(z(out), 0, warned)
        }
        const idx = this.loadIndex(index)
        if (args.includes('-s')) return done(Object.entries(idx).map(([p, e]) => `${e.mode} ${e.oid} 0\t${p}\0`).join(''))
        return done(z(Object.entries(idx).filter(([p, e]) => this.entryFor(`${ROOT}/${p}`)?.oid !== e.oid).map(([p]) => p)))
      }
      case 'update-index': {
        const idx = this.loadIndex(index)
        for (const p of names) {
          const parts = p.split('/')
          // Dropping a name from the index looks at no file: only reading one stops at a link.
          for (let k = 1; k < parts.length && !args.includes('--force-remove'); k++) {
            if (this.fs.get(`${ROOT}/${parts.slice(0, k).join('/')}`)?.kind === 'link') return done('', 128, `error: '${p}' is beyond a symbolic link\nfatal: Unable to process path ${p}`)
          }
          // git ends at the first file it can't open, and takes none after it.
          if (!args.includes('--force-remove') && (this.fs.get(`${ROOT}/${p}`)?.perm === '000' || [...this.closed].some(dir => `${ROOT}/${p}`.startsWith(`${dir}/`)))) return done('', 128, `error: open("${p}"): Permission denied\nfatal: Unable to process path ${p}`)
          const entry = args.includes('--force-remove') ? undefined : this.entryFor(`${ROOT}/${p}`)
          if (entry) idx[p] = entry
          else delete idx[p]
        }
        this.saveIndex(index, idx)
        return done()
      }
      case 'write-tree': {
        const idx = this.loadIndex(index)
        const sorted = Object.fromEntries(Object.entries(idx).sort(([a], [b]) => (a < b ? -1 : 1)))
        return done(`${this.put({ type: 'tree', entries: sorted })}\n`)
      }
      case 'commit-tree':
        return done(`${this.put({ type: 'commit', tree: args[0] ?? '', message: stdin, at: this.now() })}\n`)
      case 'update-ref': {
        if (args[0] === '--stdin') {
          for (const line of stdin.split('\n').filter(Boolean)) {
            const [verb, name, value] = line.split(' ')
            if (verb === 'update' && name && value) this.refs.set(name, value)
            if (verb === 'delete' && name) this.refs.delete(name)
          }
        } else if (args[0] && args[1]) this.refs.set(args[0], args[1])
        return done()
      }
      case 'cat-file': {
        const obj = this.objects.get(args[1] ?? '')
        if (obj?.type !== 'commit') return done('', 128, `fatal: Not a valid object name ${args[1]}`)
        return done(`tree ${obj.tree}\nauthor cockpit <cockpit@localhost> 0 +0000\ncommitter cockpit <cockpit@localhost> 0 +0000\n\n${obj.message}`)
      }
      case 'diff-tree': {
        const dash = args.indexOf('--')
        const ids = (dash < 0 ? args : args.slice(0, dash)).filter(a => !a.startsWith('-'))
        const a = this.treeOf(ids[0] ?? '') ?? {}
        const b = this.treeOf(ids[1] ?? '') ?? {}
        const text = (e?: Entry) => {
          const o = e ? this.objects.get(e.oid) : undefined
          return o?.type === 'blob' ? o.data : ''
        }
        const lines = (s: string) => (s ? s.replace(/\n$/, '').split('\n') : [])
        if (args.includes('-p')) {
          const path = args[dash + 1] ?? ''
          const old = lines(text(a[path]))
          const now = lines(text(b[path]))
          if (text(a[path]).includes('\0') || text(b[path]).includes('\0')) return done(`diff --git a/${path} b/${path}\nBinary files a/${path} and b/${path} differ\n`)
          if (!old.length && !now.length) return done('')
          const head = `@@ -${old.length ? 1 : 0},${old.length} +${now.length ? 1 : 0},${now.length} @@`
          return done([`diff --git a/${path} b/${path}`, `--- a/${path}`, `+++ b/${path}`, head, ...old.map(l => `-${l}`), ...now.map(l => `+${l}`), ''].join('\n'))
        }
        const paths = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()
        const raw: string[] = []
        const nums: string[] = []
        for (const p of paths) {
          const x = a[p]
          const y = b[p]
          if (x && y && x.oid === y.oid && x.mode === y.mode) continue
          const status = !x ? 'A' : !y ? 'D' : x.mode !== y.mode && (x.mode === '120000' || y.mode === '120000') ? 'T' : 'M'
          raw.push(`:${x?.mode ?? '000000'} ${y?.mode ?? '000000'} ${x?.oid ?? '0'.repeat(40)} ${y?.oid ?? '0'.repeat(40)} ${status}\0${p}\0`)
          const isBinary = text(x).includes('\0') || text(y).includes('\0')
          const was = lines(text(x))
          const is = lines(text(y))
          nums.push(isBinary ? `-\t-\t${p}\0` : `${is.filter(l => !was.includes(l)).length}\t${was.filter(l => !is.includes(l)).length}\t${p}\0`)
        }
        return done(raw.join('') + nums.join(''))
      }
      case 'read-tree':
        this.saveIndex(index, { ...(this.treeOf(args[0] ?? '') ?? {}) })
        return done()
      case 'checkout-index': {
        const idx = this.loadIndex(index)
        let exitCode = 0
        let stderr = ''
        // `--prefix=<folder>/` writes there in place of the work tree, as the snapshot's own ignore rules are laid out.
        const prefix = args.find(a => a.startsWith('--prefix='))?.slice('--prefix='.length)
        for (const p of names) {
          const abs = prefix !== undefined ? `${prefix}${p}` : `${ROOT}/${p}`
          const e = idx[p]
          if (!e) continue
          if (this.fs.has(abs) && !args.includes('-f')) {
            stderr += `${p} already exists, no checkout\n`
            exitCode = 1
            continue
          }
          const parts = p.split('/')
          for (let k = 1; k < parts.length; k++) {
            const folder = this.fs.get(`${prefix !== undefined ? prefix.replace(/\/$/, '') : ROOT}/${parts.slice(0, k).join('/')}`)
            if (folder && folder.kind !== 'dir') return done('', 128, `${stderr}fatal: cannot create directory at '${parts.slice(0, k).join('/')}': File exists`)
          }
          const blob = this.objects.get(e.oid)
          const data = blob?.type === 'blob' ? blob.data : ''
          if (e.mode === '120000') this.link(abs, data)
          else {
            this.write(abs, data, e.mode === '100755' ? '100755' : '100644')
            this.chmod(abs, ((e.mode === '100755' ? 0o777 : 0o666) & ~this.umask).toString(8))
          }
          this.log.push(`write ${p}`)
        }
        return done('', exitCode, stderr)
      }
      case 'ls-tree':
        return done(z(Object.keys(this.treeOf(args.at(-1) ?? '') ?? {})))
      case 'check-ignore': {
        // In the work tree the world's own list holds. In a folder where a snapshot's
        // rules were laid out, its top `.gitignore` does: `name/` and `*.end` lines.
        // With `-c core.excludesFile=<file>` that file's lines hold as well: the lists outside the work tree, as a snapshot kept them.
        const lists = cmd.find(a => a.startsWith('core.excludesFile='))?.slice('core.excludesFile='.length)
        const rules = workTree ? [...(this.read(`${workTree}/.gitignore`) ?? '').split('\n'), ...(lists ? (this.read(lists) ?? '').split('\n') : [])].filter(Boolean) : undefined
        const isCovered = (p: string) => (rules ? rules.some(rule => (rule.endsWith('/') ? p.startsWith(rule) : rule.startsWith('*') ? p.endsWith(rule.slice(1)) : p === rule)) : this.isIgnored(p))
        const covered = names.filter(p => isCovered(p.replace(/^\.\//, '')))
        return done(z(covered), covered.length ? 0 : 1)
      }
      case 'for-each-ref':
        return done(
          [...this.refs]
            .filter(([name]) => name.startsWith('refs/cockpit/'))
            .map(([name, id]) => {
              const obj = this.objects.get(id)
              return `${name} ${Math.floor((obj?.type === 'commit' ? obj.at : 0) / 1000)}\n`
            })
            .join(''),
        )
      case 'count-objects':
        return done('count: 3\nsize: 12\nin-pack: 0\npacks: 0\nsize-pack: 2048\nprune-packable: 0\ngarbage: 0\nsize-garbage: 0\n')
      case 'gc':
        return done()
      default:
        return done('', 1, `git: '${sub}' is not a git command`)
    }
  }

  /** The engine around the plugin: the session, the disk, git, the clock. */
  engine(on: On) {
    const clock = mock.clock(on)
    this.now = clock.now
    mock.env(on, this.env)
    const deny = (what: string) => ({ deny: what })
    on('session.id', () => ({ value: this.sid }))
    on('session.cwd', () => ({ value: this.cwd }))
    on('session.start', () => ({ cwd: ROOT }))
    on('session.info', () => ({ value: { state: { status: this.isBusy ? 'busy' : 'idle' } } as never }))
    on('agent.list', () => {
      this.onAgentList?.()
      return { value: this.agents as never }
    })
    on('command.register', ($, e) => {
      this.commands.push(e.name)
      return { value: { command: e.name } }
    })
    on('ui.open', () => ({ value: { isPlaced: true } }))
    on('ui.close', () => ({ value: undefined }))
    on('ui.panes', () => ({ value: [] }))
    on('ui.toast', ($, e) => {
      this.toasts.push(String((e as { text?: unknown }).text ?? ''))
      return { value: undefined }
    })
    on('ui.render', () => ({ type: 'Text', props: {}, children: ['engine'] }))
    on('process.run', async ($, e) => {
      const sub = e.argv.find((a, k) => k > 0 && e.argv[k - 1] !== '-c' && e.argv[k - 1] !== '-C' && ['ls-files', 'update-index', 'write-tree', 'commit-tree', 'diff-tree', 'checkout-index', 'read-tree', 'cat-file', 'update-ref', 'rev-parse'].includes(a))
      const wait = sub ? this.slow[sub] : undefined
      if (wait) await clock.sleep(wait)
      return { value: this.run(e.argv, e.init?.stdin) }
    })
    on('fs.read', ($, e) => {
      const node = this.fs.get(e.path)
      return node?.kind === 'file' ? { value: node.data } : deny(`${e.path} failed: ENOENT`)
    })
    on('fs.write', ($, e) => {
      if (e.ifVersion === 0 && this.fs.has(e.path)) return { value: { isSet: false, version: 1 } }
      this.write(e.path, e.text)
      if (!e.path.startsWith(`${HOME}/`) || e.path.endsWith('.restore.json')) this.log.push(`fs.write ${e.path.slice(e.path.lastIndexOf('/') + 1)}`)
      return { value: e.ifVersion !== undefined ? { isSet: true, version: 1 } : undefined }
    })
    on('fs.exists', ($, e) => ({ value: this.fs.has(e.path) }))
    on('fs.copy', ($, e) => {
      const node = this.fs.get(e.from)
      if (node?.kind !== 'file') return deny(`${e.from} failed: ENOENT`)
      this.write(e.to, node.data)
      return { value: undefined }
    })
    on('fs.rename', ($, e) => {
      const node = this.fs.get(e.from)
      if (node?.kind !== 'file') return deny(`${e.from} failed: ENOENT`)
      this.fs.delete(e.from)
      this.write(e.to, node.data)
      if (e.to.endsWith('.restore.json')) this.log.push(`mark ${e.to.slice(e.to.lastIndexOf('/') + 1)}`)
      return { value: undefined }
    })
    on('fs.remove', ($, e) => {
      const node = this.fs.get(e.path)
      if (!node) return deny(`${e.path} failed: ENOENT`)
      if (e.path.endsWith('.restore.json')) this.log.push(`unmark ${e.path.slice(e.path.lastIndexOf('/') + 1)}`)
      if (node.kind === 'dir' && this.children(e.path).length) return deny(`${e.path} failed: ENOTEMPTY`)
      this.onRemove?.(e.path)
      // A removal that names what the file stood at goes ahead only while it still does.
      if (e.ifVersion !== undefined && this.versions.get(e.path) !== e.ifVersion) return { value: { isDeleted: false, version: this.versions.get(e.path) ?? 0 } }
      this.fs.delete(e.path)
      if (e.ifVersion !== undefined) {
        if (e.path.startsWith(`${ROOT}/`)) this.log.push(`remove ${e.path.slice(ROOT.length + 1)}`)
        return { value: { isDeleted: true, version: 0 } }
      }
      if (e.path.startsWith(`${ROOT}/`)) this.log.push(`remove ${e.path.slice(ROOT.length + 1)}`)
      return { value: undefined }
    })
    on('fs.list', ($, e) => {
      const node = this.fs.get(e.path)
      if (node?.kind !== 'dir') return deny(`${e.path} failed: ENOENT`)
      return {
        value: this.children(e.path).map(path => {
          const n = this.fs.get(path) as Node
          return { name: path.slice(path.lastIndexOf('/') + 1), kind: n.kind === 'link' ? ('other' as const) : n.kind, size: n.kind === 'file' ? n.data.length : 0, mtimeMs: this.mtimes.get(path) ?? 0, isLink: n.kind === 'link' }
        }),
      }
    })
    on('fs.stat', ($, e) => {
      const node = this.fs.get(e.path)
      if (!node) return deny(`${e.path} failed: ENOENT`)
      if (node.kind === 'link') {
        const target = this.fs.get(node.data.startsWith('/') ? node.data : `${dirOf(e.path)}/${node.data}`)
        return { value: { kind: target?.kind === 'dir' ? ('dir' as const) : target ? ('file' as const) : ('other' as const), size: target?.data.length ?? 0, mtimeMs: 0, isLink: true } }
      }
      const version = this.versions.get(e.path)
      return { value: { kind: node.kind === 'dir' ? ('dir' as const) : ('file' as const), size: node.data.length, mtimeMs: this.mtimes.get(e.path) ?? 0, isLink: false, ...(version !== undefined ? { version } : {}) } }
    })
    on('session.messages', ($, e) => {
      const args = e as { id?: string; after?: string }
      if (args.id !== undefined) return { value: this.rows.map(({ uuid, ...row }) => (void uuid, row)) as never }
      if (args.after !== undefined) {
        const at = this.rows.findIndex(r => r.uuid === args.after)
        if (at < 0) return { value: { deny: `no row ${args.after}` } as never }
        return { value: this.rows.slice(at + 1).map(({ handle, ...row }) => (void handle, row)) as never }
      }
      return { value: [] as never }
    })
    // Only the engine binds a new conversation: the kit refuses an id a test makes up, so
    // the test records the call and keeps the conversation as it is.
    on('session.load', ($, e) => {
      this.loads.push(e)

      return { skip: 'the test keeps this conversation' }
    })
    on('session.end', ($, e) => ({ sessionId: e.sessionId }))
    on('turn.start', ($, e) => ({ turnId: e.turnId }))
    on('turn.complete', () => ({ text: '' }))
    on('prompt.submit', ($, e) => ({ text: e.text }))
    on('classic.Stop', () => ({}) as never)
    on('classic.CwdChanged', () => ({}) as never)
    on('session.compact', ($, e) => ({ messages: (e as unknown as { messages: unknown[] }).messages }) as never)
    on('tool.call', () => ({ result: 'ok', text: 'ok' }))
    return clock
  }
}
