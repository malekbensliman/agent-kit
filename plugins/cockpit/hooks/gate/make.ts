// What a makefile hands to a shell, and what awk and sed run from their own
// scripts. One reader serves a makefile on stdin (`make -f -`) and the
// project's own: a makefile is not only its tab lines. A rule carries a recipe
// after `;`, `$(shell …)` and `X != …` run as the file is read, whatever the
// target, and `.RECIPEPREFIX` puts another character where the tab stands.
//
// No `$` here.

export type Makefile = {
  /** Each target's prerequisites and recipe lines, every rule that names it joined. */
  recipes: Map<string, { needs: string[]; lines: string[] }>
  /** Commands run as the file is read, whatever the target: `$(shell …)`, `X != …`. */
  parsed: string[]
  /** Its comments, which run nothing. */
  comments: string[]
  /**
   * Variables the reader can't give one value: set under `ifdef`, for one
   * target, by `define`, or more than once. A recipe line that uses one isn't
   * read whole.
   */
  unsure: Set<string>
  /** Every value such a variable may hold, each a line a shell might be handed. */
  values: string[]
  /** The file holds a form the reader doesn't follow at all: `$(eval …)`, `$(call …)`, `$(foreach …)`. */
  isBeyond: boolean
}

// How much the variables put in place may add: a long value used a thousand
// times would otherwise grow a small file without end.
const MOST_GROWTH = 64 * 1024

// The bodies of every `$(shell …)` and `${shell …}` in a line, by their own brackets.
function shellCalls(line: string): string[] {
  const out: string[] = []
  const start = /\$([({])shell\s/g
  for (let m = start.exec(line); m; m = start.exec(line)) {
    const open = m[1]!
    const close = open === '(' ? ')' : '}'
    let depth = 1
    let k = m.index + m[0].length
    for (; k < line.length && depth > 0; k++) {
      if (line[k] === open) depth++
      else if (line[k] === close) depth--
    }
    // One that never closes is read to the end of its line.
    out.push(line.slice(m.index + m[0].length, depth === 0 ? k - 1 : k))
    start.lastIndex = m.index + m[0].length
  }
  return out
}

const ASSIGNMENT = /^\s*(?:(?:export|override|private)\s+)*([A-Za-z_.][\w.-]*)\s*(!=|::?:?=|\?=|\+=|=)\s*(.*)$/
const RULE = /^([^\s:#=][^:#=]*?)\s*::?(?!=)\s*([^;#]*?)\s*(?:;(.*)|#(.*))?$/
const USES = /\$\(([A-Za-z_.][\w.-]*)\)|\$\{([A-Za-z_.][\w.-]*)\}/g

/**
 * A makefile's text, as far as it says what runs. `given` are the variables
 * make's own command line sets (`make all WHAT=deploy`, and the environment's
 * under `-e`), which go before the file's.
 */
export function readMakefile(text: string, given: Readonly<Record<string, string>> = {}): Makefile {
  // A continued line joins the next, without the tab that starts it.
  const lines = text.replace(/\\\r?\n\t?/g, ' ').split(/\r?\n/)
  const recipes: Makefile['recipes'] = new Map()
  const parsed: string[] = []
  const comments: string[] = []
  const variables = new Map<string, string>(Object.entries(given))
  const unsure = new Set<string>()
  const values: string[] = []
  let isBeyond = false
  let prefix = '\t'
  let current: { needs: string[]; lines: string[] }[] = []
  // Inside `ifdef … endif`, how deep; inside `define … endef`, the name being defined.
  let conditions = 0
  let defining: string | undefined
  const recipe = (line: string) => line.replace(/^\s*[@+-]+\s*/, '').replace(/^\s+/, '')
  // Make puts its own variables in place before the shell reads a line: one
  // set from another, a few names deep. `$$` is a shell's `$`. What it doesn't know stays.
  let room = MOST_GROWTH
  const filled = (line: string) => {
    let t = line
    for (let round = 0; round < 8 && variables.size; round++) {
      const next = t.replace(USES, (whole, a: string | undefined, b: string | undefined) => {
        const value = variables.get((a ?? b)!)
        if (value === undefined || value.length > room) return whole
        room -= value.length
        return value
      })
      if (next === t) break
      t = next
    }
    return t.replace(/\$\$/g, '$')
  }
  // One more value a name may hold, where the reader can't say which it has.
  const maybe = (name: string, value: string) => {
    unsure.add(name)
    values.push(value)
    if (variables.has(name)) values.push(variables.get(name)!)
  }
  for (const line of lines) {
    if (defining !== undefined) {
      if (/^\s*endef\b/.test(line)) defining = undefined
      else maybe(defining, line.trim())
      continue
    }
    if (!line.trim()) continue
    if (line.startsWith(prefix)) {
      // A recipe line before any rule is still handed to a shell by no one: kept
      // under a name no target has, so that a whole reading holds it.
      if (!current.length) {
        const loose = recipes.get('') ?? { needs: [], lines: [] }
        recipes.set('', loose)
        current = [loose]
      }
      for (const rule of current) rule.lines.push(recipe(line.slice(prefix.length)))
      continue
    }
    if (/^\s*#/.test(line)) {
      comments.push(line.replace(/^\s*#/, ''))
      continue
    }
    if (/\$[({](?:eval|call|foreach|file|origin|value|if|or|and)\b/.test(line)) isBeyond = true
    // What `:=` and `!=` run, they run now, with the values set so far.
    parsed.push(...shellCalls(line).map(filled))
    const conditional = /^\s*(ifdef|ifndef|ifeq|ifneq|else|endif)\b/.exec(line)?.[1]
    if (conditional) {
      if (conditional.startsWith('if')) conditions++
      else if (conditional === 'endif') conditions = Math.max(0, conditions - 1)
      continue
    }
    const define = /^\s*(?:(?:export|override)\s+)*define\s+([A-Za-z_.][\w.-]*)/.exec(line)
    if (define) {
      defining = define[1]!
      unsure.add(defining)
      continue
    }
    const set = ASSIGNMENT.exec(line)
    if (set) {
      const [, name, how, raw] = set as unknown as [string, string, string, string]
      const value = raw.replace(/\s+#.*$/, '')
      if (name === '.RECIPEPREFIX') prefix = value.trim()[0] ?? '\t'
      else if (how === '!=') parsed.push(filled(value))
      // The command line's own value stands, whatever the file sets.
      else if (Object.hasOwn(given, name) && !/^\s*override\b/.test(line)) continue
      else if (conditions > 0) maybe(name, value)
      // `?=` sets a name only where nothing has: the first value stays.
      else if (how === '?=') {
        if (!variables.has(name)) variables.set(name, value)
      } else if (how === '+=') variables.set(name, `${variables.get(name) ?? ''} ${value}`.trim())
      // `:=` takes the values as they are now; `=` those at the end of the file.
      else variables.set(name, how === '=' ? value : filled(value))
      continue
    }
    const rule = RULE.exec(line)
    if (!rule) continue
    if (rule[4]) comments.push(rule[4])
    // `all: CMD = firebase deploy` sets a variable for one target alone.
    const own = /^\s*(?:(?:export|override|private)\s+)*([A-Za-z_.][\w.-]*)\s*(?:::?:?=|\?=|\+=|=)\s*(.*)$/.exec(line.slice(line.indexOf(':') + 1))
    if (own) {
      maybe(own[1]!, own[2]!)
      continue
    }
    const made = { needs: rule[2]!.split(/\s+/).filter(Boolean), lines: rule[3]?.trim() ? [recipe(rule[3])] : [] }
    current = []
    for (const target of rule[1]!.split(/\s+/).filter(Boolean)) {
      // Every rule that names a target adds its prerequisites, and its recipe where it has one.
      if (!recipes.has(target)) recipes.set(target, { needs: [], lines: [] })
      const kept = recipes.get(target)!
      kept.needs.push(...made.needs)
      kept.lines.push(...made.lines)
      current.push(kept)
    }
  }
  for (const rule of new Set(recipes.values())) rule.lines = rule.lines.map(filled)
  return { recipes, parsed, comments, unsure, values: values.map(filled), isBeyond }
}

/** The rule a name is built by: its own, else a pattern rule it fits (`%:`, `deploy-%:`). */
function ruleFor(file: Makefile, name: string): { needs: string[]; lines: string[] } | undefined {
  const own = file.recipes.get(name)
  if (own) return own
  for (const [target, rule] of file.recipes) {
    if (!target.includes('%')) continue
    const [before, after] = target.split('%') as [string, string]
    if (name.length >= before.length + after.length && name.startsWith(before) && name.endsWith(after)) return rule
  }
  return undefined
}

/**
 * A make target's recipe, the recipes of everything it needs first, after
 * what the file runs as it is read. `isWhole` is false where the target has no
 * rule the reader found, or a line of it uses a variable the reader can't give
 * one value: then every value such a variable may hold stands in the text too,
 * so that a watched act among them is asked about.
 */
export function makeTarget(text: string, name: string, given: Readonly<Record<string, string>> = {}): { text: string; isWhole: boolean; isCut?: boolean } | undefined {
  const file = readMakefile(text, given)
  const own = ruleFor(file, name)
  if (!own) return file.parsed.length ? { text: file.parsed.join('\n'), isWhole: false } : undefined
  let isCut = false
  // What it needs is built first, and what those need before them.
  const lines: string[] = []
  const seen = new Set<unknown>([own])
  const visit = (needs: readonly string[]) => {
    for (const need of needs) {
      const rule = ruleFor(file, need)
      if (!rule || seen.has(rule)) continue
      // More rules than are followed: what was left out is unread, and says so.
      if (seen.size >= MOST_RULES) {
        isCut = true
        continue
      }
      seen.add(rule)
      visit(rule.needs)
      lines.push(...rule.lines)
    }
  }
  visit(own.needs)
  lines.push(...own.lines)
  const usesUnsure = file.isBeyond || lines.some(line => [...line.matchAll(USES)].some(m => file.unsure.has((m[1] ?? m[2])!)))
  return { text: [...file.parsed, ...lines, ...(usesUnsure ? file.values : [])].join('\n'), isWhole: !usesUnsure && !isCut, ...(isCut ? { isCut } : {}) }
}

// How many rules one target is followed through.
const MOST_RULES = 400

/** The target `make` alone builds: `.DEFAULT_GOAL`, else the first rule that is no pattern and no special target. */
export function defaultGoal(text: string): string | undefined {
  const set = /^[ \t]*\.DEFAULT_GOAL[ \t]*:?=[ \t]*(\S+)/m.exec(text)?.[1]
  if (set) return /[$%]/.test(set) ? undefined : set
  for (const name of readMakefile(text).recipes.keys()) if (name && !name.startsWith('.') && !name.includes('%')) return name
  return undefined
}

/** Everything a makefile may hand to a shell, whatever the target, and its comments. */
export function makeCommands(text: string): { commands: string; comments: string[] } {
  const file = readMakefile(text)
  return { commands: [...file.parsed, ...[...file.recipes.values()].flatMap(r => r.lines), ...file.values].join('\n'), comments: file.comments }
}

// ── awk and sed ──────────────────────────────────────────────────────────────
// Both read words, and both can run them: awk's `system()` and its pipes, sed's
// `e`. A program with a way to run something is judged by its script first.

/** What a script runs: the commands it names in so many words, and whether those are all of it. */
export type ScriptRuns = { commands: string[]; isAll: boolean }

export const AWKS = new Set(['awk', 'gawk', 'mawk', 'nawk', 'goawk'])
export const SEDS = new Set(['sed', 'gsed'])

// How a program is told its script: by a letter or a long option for the text
// itself, by one for a file that holds it, else as the first plain word.
type Told = { text: string; file: string; longText: string[]; longFile: string[]; values: string; longValues: string[] }
const AWK: Told = { text: 'e', file: 'fE', longText: ['--source'], longFile: ['--file', '--exec'], values: 'vFil', longValues: ['--assign', '--field-separator', '--include', '--load'] }
const SED: Told = { text: 'e', file: 'f', longText: ['--expression'], longFile: ['--file'], values: 'l', longValues: ['--line-length'] }

/**
 * The scripts among a program's arguments, and the files it reads scripts
 * from. A script may be glued to its option (`-e'…'`, `-ne'…'`, `-fx.awk`) and
 * a long option shortened (`--sour=…`), as the programs themselves take them.
 */
function scriptsOf(args: readonly string[], told: Told): { texts: string[]; files: string[] } {
  const texts: string[] = []
  const files: string[] = []
  let first: string | undefined
  for (let k = 0; k < args.length; k++) {
    const a = args[k]!
    if (a === '--') {
      first ??= args[k + 1]
      break
    }
    if (a.startsWith('--')) {
      const eq = a.indexOf('=')
      const name = eq > 0 ? a.slice(0, eq) : a
      const fits = (options: readonly string[]) => name.length > 2 && options.some(option => option.startsWith(name))
      const value = () => (eq > 0 ? a.slice(eq + 1) : (args[++k] ?? ''))
      // A shortening that fits both a script and something else is read as the script.
      if (fits(told.longText)) texts.push(value())
      else if (fits(told.longFile)) files.push(value())
      else if (fits(told.longValues)) value()
      continue
    }
    if (a.startsWith('-') && a.length > 1) {
      // BSD sed's `-i ''`: the empty word is the suffix.
      if (a === '-i' && args[k + 1] === '' && told === SED) {
        k++
        continue
      }
      for (let j = 1; j < a.length; j++) {
        const letter = a[j]!
        const rest = () => (j + 1 < a.length ? a.slice(j + 1) : (args[++k] ?? ''))
        if (told.text.includes(letter)) texts.push(rest())
        else if (told.file.includes(letter)) files.push(rest())
        else if (told.values.includes(letter)) rest()
        // sed's `-i` may carry a suffix glued on: the rest of the word is that.
        else if (letter === 'i' && told === SED) break
        else continue
        break
      }
      continue
    }
    first ??= a
  }
  return { texts: texts.length || files.length ? texts : first === undefined ? [] : [first], files }
}

/** What an awk script runs, or undefined when it runs nothing. */
export function awkRuns(script: string): ScriptRuns | undefined {
  // The code with its strings and patterns taken out, each string kept by its place.
  const strings: string[] = []
  let code = ''
  let last = ''
  for (let k = 0; k < script.length; k++) {
    const c = script[k]!
    if (c === '"') {
      let end = k + 1
      while (end < script.length && script[end] !== '"') end += script[end] === '\\' ? 2 : 1
      strings.push(script.slice(k + 1, end).replace(/\\(.)/g, '$1'))
      code += `\u0001${strings.length - 1}\u0002`
      last = '"'
      k = end
    } else if (c === '/' && (last === '' || '(,{};!~&|=\n:'.includes(last) || /(?:^|[^\w$])(?:print|printf|return|case|in|do|else)\s*$/.test(code))) {
      // A pattern stands where a value would begin; anywhere else `/` divides.
      let end = k + 1
      while (end < script.length && script[end] !== '/' && script[end] !== '\n') end += script[end] === '\\' ? 2 : 1
      code += '//'
      last = '/'
      k = end
    } else if (c === '#') {
      while (k < script.length && script[k] !== '\n') k++
      code += '\n'
      last = '\n'
    } else {
      code += c
      if (!/[ \t]/.test(c)) last = c
    }
  }
  // In awk's own code one `|` is always a pipe to or from a command.
  const pipes = code.replace(/\|\|/g, '  ')
  if (!/\bsystem\s*\(/.test(code) && !pipes.includes('|')) return undefined
  const commands: string[] = []
  let isAll = true
  const text = (index: string | undefined) => (index === undefined ? undefined : strings[Number(index)])
  for (const m of code.matchAll(/\bsystem\s*\(\s*(?:\u0001(\d+)\u0002\s*\))?/g)) {
    const command = text(m[1])
    if (command === undefined) isAll = false
    else commands.push(command)
  }
  for (const m of pipes.matchAll(/(?:\u0001(\d+)\u0002\s*)?\|&?\s*(getline\b)?(?:\s*\u0001(\d+)\u0002)?/g)) {
    // `"cmd" | getline` reads from the string before; `print | "cmd"` writes to the one after.
    const command = m[2] ? text(m[1]) : text(m[3])
    if (command === undefined) isAll = false
    else commands.push(command)
  }
  return { commands, isAll }
}

/** What a sed script runs with GNU sed's `e`, or undefined when it runs nothing. */
export function sedRuns(script: string): ScriptRuns | undefined {
  const commands: string[] = []
  let isAll = true
  let runs = false
  const n = script.length
  const toLineEnd = (k: number) => {
    while (k < n && script[k] !== '\n') k += script[k] === '\\' ? 2 : 1
    return k
  }
  // Past a section that ends at `delimiter`, from the character after its start.
  const section = (k: number, delimiter: string) => {
    while (k < n && script[k] !== delimiter) k += script[k] === '\\' ? 2 : 1
    return k + 1
  }
  let k = 0
  for (let guard = 0; guard < 4096 && k < n; guard++) {
    // What stands before a command: blanks, separators, and where it applies.
    for (;;) {
      const c = script[k]
      if (c === undefined) break
      if (/[\s;,!~+$0-9]/.test(c)) k++
      else if (c === '/') {
        k = section(k + 1, '/')
        while (k < n && /[IM]/.test(script[k]!)) k++
      } else if (c === '\\' && k + 1 < n) {
        k = section(k + 2, script[k + 1]!)
        while (k < n && /[IM]/.test(script[k]!)) k++
      } else break
    }
    const c = script[k]
    if (c === undefined) break
    if (c === '{' || c === '}') k++
    else if (c === 's' || c === 'y') {
      const delimiter = script[k + 1]
      if (delimiter === undefined) break
      k = section(section(k + 2, delimiter), delimiter)
      if (c === 's') {
        const flags = /^[a-zA-Z0-9]*/.exec(script.slice(k))?.[0] ?? ''
        // `s/x/command/e` runs what the line became.
        if (/e/.test(flags.replace(/w.*$/, ''))) {
          runs = true
          isAll = false
        }
        k += flags.length
        if (flags.includes('w')) k = toLineEnd(k)
      }
    } else if (c === 'e') {
      // `e command` runs it; `e` alone runs the line it stands on.
      runs = true
      const end = toLineEnd(k + 1)
      const command = script.slice(k + 1, end).replace(/\}\s*$/, '').trim()
      if (command) commands.push(command)
      else isAll = false
      k = end
    } else if ('aicrRwW#'.includes(c)) k = toLineEnd(k + 1)
    else if (':btT'.includes(c)) {
      // A label ends at `;` or the line's end.
      while (k < n && script[k] !== ';' && script[k] !== '\n') k++
    } else if (/[=dDgGhHlnNpPqQxzFv]/.test(c)) k++
    // Not sed's own: nothing more is read from it.
    else break
  }
  // What was left unread may hold an `e` the reader didn't place: not read whole.
  if (k < n && /e/.test(script.slice(k))) return { commands, isAll: false }
  return runs ? { commands, isAll } : undefined
}

/**
 * What awk or sed would run from the scripts in its arguments; undefined when
 * nothing, or for another program. A script kept in a file is read where
 * `fileText` holds it (one the same command wrote); any other file is a script
 * the reader never saw, and so not read whole.
 */
export function scriptRuns(program: string, args: readonly string[], fileText?: (name: string) => string | undefined): ScriptRuns | undefined {
  const isAwk = AWKS.has(program)
  if (!isAwk && !SEDS.has(program)) return undefined
  const scripts = scriptsOf(args, isAwk ? AWK : SED)
  let out: ScriptRuns | undefined
  const add = (one: ScriptRuns | undefined) => {
    if (one) out = { commands: [...(out?.commands ?? []), ...one.commands], isAll: (out?.isAll ?? true) && one.isAll }
  }
  for (const script of scripts.texts) add(isAwk ? awkRuns(script) : sedRuns(script))
  for (const file of scripts.files) {
    const text = fileText?.(file)
    add(text === undefined ? { commands: [], isAll: false } : isAwk ? awkRuns(text) : sedRuns(text))
  }
  return out
}
