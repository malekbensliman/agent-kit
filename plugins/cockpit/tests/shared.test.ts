import { expect, mock, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'

import { ask, askJson, parseJson, readText, repoRoot, run, stateHome } from '../hooks/shared/engine'
import { iconsFor, readIcons } from '../hooks/shared/icons'
import { LOOK, glyph } from '../hooks/shared/look'
import { TOKEN_SHAPES, coverTokens, findTokens } from '../hooks/shared/secrets'
import { PANE, TABS, closeSidebar, isTabShown, noteSidebar, openTab, readSidebar, readTab, toggleTab, turnTo, visits } from '../hooks/shared/tabs'
import { BAND, ran, sidebar, standIn } from './kit'

// ── commands and files ──

const shell = (answer: (argv: readonly string[]) => ReturnType<typeof ran>['value']) =>
  standIn({ process: { run: async (argv: readonly string[]) => answer(argv) } })

test('a command answers with its output untrimmed, or says why it could not', async () => {
  const $ = shell(argv => {
    if (argv[0] === 'git') return ran(' M app.py\n').value
    if (argv[0] === 'gh') return ran('', 1, '\nHTTP 404: Not Found (https://api.github.com/repos/o/r)\nsecond line\n').value
    if (argv[0] === 'quiet') return ran('', 3).value
    throw new Error('spawn vercel ENOENT')
  })
  expect(await ask($, '/work', ['git', 'status', '--short'])).toEqual({ isOk: true, stdout: ' M app.py\n' })
  expect(await ask($, '/work', ['gh', 'run', 'list'])).toEqual({ isOk: false, why: 'HTTP 404: Not Found (https://api.github.com/repos/o/r)' })
  expect(await ask($, '/work', ['quiet'])).toEqual({ isOk: false, why: 'quiet exited with 3' })
  expect(await ask($, '/work', ['vercel', 'ls'])).toEqual({ isOk: false, why: 'spawn vercel ENOENT' })
  // `run` is for values where failing and being absent mean the same.
  expect(await run($, '/work', ['git', 'status', '--short'])).toBe('M app.py')
  expect(await run($, '/work', ['gh', 'run', 'list'])).toBe('')
})

test('a command runs in the folder it was given, and for no longer than it was given', async () => {
  const calls: unknown[] = []
  const $ = standIn({ process: { run: async (argv: readonly string[], init: unknown) => (calls.push([argv, init]), ran('{"a":1}\n').value) } })
  await ask($, '/work', ['git', 'status'])
  await ask($, '/work/sub', ['gh', 'run', 'list'], 40_000)
  await askJson($, '/work', ['gcloud', 'x'], 9000)
  await askJson($, '/work', ['gcloud', 'y'])
  await run($, '/else', ['git', 'branch'])
  await repoRoot($, '/work/repo/src')
  // git alone gets variables: in English, no lock taken, nothing fetched.
  const env = { LC_ALL: 'C', GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: 'none' }
  expect(calls).toEqual([
    [['git', 'status'], { cwd: '/work', timeoutMs: 15_000, env }],
    [['gh', 'run', 'list'], { cwd: '/work/sub', timeoutMs: 40_000 }],
    [['gcloud', 'x'], { cwd: '/work', timeoutMs: 9000 }],
    [['gcloud', 'y'], { cwd: '/work', timeoutMs: 15_000 }],
    [['git', 'branch'], { cwd: '/else', timeoutMs: 15_000, env }],
    [['git', 'rev-parse', '--show-toplevel'], { cwd: '/work/repo/src', timeoutMs: 15_000, env }],
  ])
})

/** Why a command that wrote this, and exited with 1, is said to have failed. */
const whyFailed = async (stderr: string, stdout = '') => {
  const answer = await ask(shell(() => ran(stdout, 1, stderr).value), '/work', ['tool'])
  return answer.isOk ? '' : answer.why
}
/** The same for a command that could not start or was stopped. */
const whyThrown = async (message: string) => {
  const answer = await ask(shell(() => { throw new Error(message) }), '/work', ['tool'])
  return answer.isOk ? '' : answer.why
}

test('a reason never carries a secret the command was given', async () => {
  const $ = shell(() => ran('', 1, 'bad login for https://me:hunter2@db.example.com').value)
  expect(await ask($, '/work', ['psql'])).toEqual({ isOk: false, why: 'bad login for https://me:…@db.example.com' })
  // A key by its shape, wherever the tool puts it, and a value under a name that says what it is, whatever
  // mask() knows. What mask() puts in their place is its own business: here, what is gone and what stays.
  const token = 'ghp' + '_' + x(36)
  const cases: [said: string, secret: string, stays: string][] = [
    [`error: authentication failed for token ${token}`, token, 'authentication failed'],
    [`fatal: Authentication failed for 'https://${token}@github.com/o/r.git/'`, token, 'github.com/o/r.git'],
    [`ERROR: (gcloud.run.deploy) PERMISSION_DENIED: access token ${'ya29' + '.a0' + x(60)} lacks scope`, x(40), 'PERMISSION_DENIED'],
    [`error: request failed: Authorization: Bearer ${'sk' + '-ant-api03-' + x(80)}`, x(40), 'request failed'],
    ['psql: error: connection failed: password=Zx81kQp0aa sslmode=require', 'Zx81kQp0aa', 'connection failed'],
    ['error: bad value db_password=hunter2 in config', 'hunter2', 'in config'],
    ['error: GET https://h.example/db?api_key=abc123def&x=1 failed', 'abc123def', 'h.example'],
    // In quotes with a blank inside, after a colon, and as JSON and Python print an object.
    ['error: connect failed password="hunter two" on db', 'two', 'on db'],
    ["error: connect failed password='hunter two' on db", 'two', 'on db'],
    ['error: bad login, password: hunter2 for db', 'hunter2', 'for db'],
    ['error: {"db":{"password":"hunter two"},"host":"db"}', 'two', '"host":"db"'],
    ["error: {'api_key': 'hunter two', 'host': 'db'}", 'two', "'host': 'db'"],
    ['error: secret_key = "hunter two" in a.toml', 'two', 'in a.toml'],
    ['error: passphrase=hunter2 refused', 'hunter2', 'refused'],
    // A name of two words, and the header that signs a request in. The Band's mask() takes the whole header.
    ['error: secret key: wJalrXUtnFEMIK7MDENGbPxRfiCY1 refused', 'wJalr', 'refused'],
    ['error: bad api key = hunter2 in a.toml', 'hunter2', 'in a.toml'],
    ['error: secret access key: "hunter two" refused', 'two', 'refused'],
    [`error: 401 for Authorization: Basic ${btoa('me:hunter2two')} at h.example`, btoa('me:hunter2two').slice(0, 12), 'error: 401 for '],
    [`error: 401 for {"Proxy-Authorization":"Digest ${x(24)}"} at h.example`, x(24), 'error: 401 for '],
    ['error: 401 for authorization=Bearer hunter2two, retrying', 'hunter2two', 'error: 401 for '],
    // A quote, a comma or a brace that belongs to the value doesn't end it.
    ['error: password="hunter\\"two" on db', 'two', 'on db'],
    ["error: password='hunter\\'two' on db", 'two', 'on db'],
    ['error: password=hunter,two on db', 'two', 'on db'],
    ['error: password=hunter}two on db', 'two', 'on db'],
    ['error: {db_password=hunter2, on db}', 'hunter2', ', on db}'],
    ['error: password: hunter2,two for db', 'two', 'for db'],
    ['error: password: hunter,two2 for db', 'hunter', 'for db'],
    ['error: password: hunter}two2 for db', 'hunter', 'for db'],
    [`error: password: hunt'er2 for db`, 'er2', 'for db'],
    ['error: password: hunt"er2 for db', 'er2', 'for db'],
    [`error: password=hunt'er2 for db`, 'er2', 'for db'],
    ['error: password=hunter,,two for db', 'two', 'for db'],
    ['error: password=hunter}}two for db', 'two', 'for db'],
    ['error: password: hunter,,two2 for db', 'two', 'for db'],
    ['error: password=hunt)er;tw]o&three for db', 'three', 'for db'],
    ['error: password: hunt)er2;two for db', 'two', 'for db'],
    [`error: password=hunter,'two for db`, 'two', 'for db'],
    ["error: password=hunter''two for db", 'two', 'for db'],
    ['error: DB_PASSWORD="hunter two" for db', 'two', 'for db'],
    ['error: psql --password "hunter two" for db', 'two', 'for db'],
    ['error: psql --db-password  hunter2 for db', 'hunter2', 'for db'],
    ['error: --token is required for db', 'hunter', 'required for db'],
    // where another entry begins, the value is over
    ['error: {"max_tokens":4096,"message":"Quota exceeded"}', '4096', '"message":"Quota exceeded"'],
    ['error: {"usage":{"tokens":[4096]},"@type":"Quota exceeded"}', '4096', '"@type":"Quota exceeded"'],
    ['error: "{\\"max_tokens\\":4096,\\"message\\":\\"Quota exceeded\\"}"', '4096', 'Quota exceeded'],
    ['error: GET https://example.com/v1?token=abc123&project=demo failed', 'abc123', '&project='],
    ['error: (password=hunter2) refused', 'hunter2', ') refused'],
    [`error: 'password=hunter2', 'on db'`, 'hunter2', `', 'on db'`],
    ['error: {password:hunter2,"host":"db"}', 'hunter2', ',"host":"db"}'],
    // JSON inside JSON, once and twice.
    ['error: {\\"password\\":\\"hunter two\\",\\"host\\":\\"db\\"}', 'two', 'host'],
    ['error: {\\\\\\"password\\\\\\":\\\\\\"hunter two\\\\\\",\\\\\\"host\\\\\\":1}', 'two', 'host'],
  ]
  for (const [said, secret, stays] of cases) {
    for (const why of [await whyFailed(said), await whyFailed('', said), await whyThrown(said)]) expect([said, why.includes(secret), why.includes(stays)]).toEqual([said, false, true])
  }
  // A line that only speaks of a secret keeps its words.
  for (const said of ['password authentication failed for user "me"', 'token expired, sign in again', 'secret "db" not found', 'invalid token: expected string', 'secret: not found', 'secret key: not found', 'unauthorized: basic auth is off', 'Authorization failed for user "me"']) expect(await whyFailed(`error: ${said}`)).toBe(`error: ${said}`)
  // A header's name with words after it and no value: here they stay. A mask() that takes a header to the end of
  // its line, as the Band's does, may take them: but nothing stands in the middle of the sentence.
  for (const said of ['error: authorization: basic auth is off', 'error: Authorization: Bearer token is missing', 'error: authorization: digest is not offered here']) {
    const why = await whyFailed(said)
    expect([said, why === said || !/ (?:is|not) /.test(why)]).toEqual([said, true])
  }
})

test('a reason is one line of 120 characters at most, however much the tool wrote', { timeoutMs: 60_000 }, async () => {
  const long = await whyFailed(`error: ${'word '.repeat(80)}`)
  expect([long.length, long.startsWith('error: word word'), long.endsWith('…')]).toEqual([120, true, true])
  // A megabyte on one line is cut before it is read: by the square, this would take minutes.
  const from = performance.now()
  for (const unit of ['://a:', '://a:x', 'x://', 'TOKEN=', 'a-', 'token-', 'token=\\"', '\u001b[31m']) expect((await whyFailed(unit.repeat(Math.ceil(1_000_000 / unit.length)))).length).toBeLessThan(121)
  expect(performance.now() - from).toBeLessThan(20_000)
})

test('the reason is the error a tool names, not the warning it prints first', { timeoutMs: 60_000 }, async () => {
  const why = whyFailed
  expect(await why("warning: in the working copy of 'a.txt', LF will be replaced by CRLF\nfatal: bad revision 'HEAD'\n")).toBe("fatal: bad revision 'HEAD'")
  expect(await why('WARNING: Your config file is old.\n\nERROR: (gcloud.run.services.list) PERMISSION_DENIED: Permission denied.\nThis command is authenticated as me.\n')).toBe('ERROR: (gcloud.run.services.list) PERMISSION_DENIED: Permission denied.')
  expect(await why("Syntax Warning: May not be a PDF file (continuing anyway)\nSyntax Error: Couldn't find trailer dictionary\n")).toBe("Syntax Error: Couldn't find trailer dictionary")
  // Nothing that names an error: the first line that isn't a warning, and a warning only where there is nothing else.
  expect(await why('warning: old config\nHTTP 404: Not Found\n')).toBe('HTTP 404: Not Found')
  expect(await why('warning: old config\n')).toBe('warning: old config')
  expect(await why('npm WARN old lockfile\nnpm ERR! code E404\n')).toBe('npm ERR! code E404')
  expect(await why('Checked 3 files, 2 errors found\nrun again with --fix\n')).toBe('Checked 3 files, 2 errors found')
  // The error is not always the first line that isn't a warning.
  expect(await why("To github.com:o/r.git\n ! [rejected]        main -> main (fetch first)\nerror: failed to push some refs to 'github.com:o/r.git'\nhint: Updates were rejected\n")).toBe("error: failed to push some refs to 'github.com:o/r.git'")
  expect(await why('Vercel CLI 39.1.0\nError: No existing credentials found. Please run `vercel login`.\n')).toBe('Error: No existing credentials found. Please run `vercel login`.')
  expect(await why('Running checks\nsrc/a.ts(3,5): error TS2322: Type is not assignable\n')).toBe('src/a.ts(3,5): error TS2322: Type is not assignable')
  expect(await why('   \n     Error: set in by its tool\n')).toBe('Error: set in by its tool')
})

test('a hint, a notice and a runtime’s own warning are no reason, in any language', async () => {
  const why = whyFailed
  expect(await why('hint: Waiting for your editor to close the file...\nCould not resolve host: github.com\n')).toBe('Could not resolve host: github.com')
  expect(await why('npm notice New major version of npm available\nconnect ETIMEDOUT 104.16.0.1\n')).toBe('connect ETIMEDOUT 104.16.0.1')
  expect(await why('[WARN] config is old\nDEPRECATION: pip 21 will drop this\nno such project\n')).toBe('no such project')
  expect(await why('Warnung: LF wird durch CRLF ersetzt\nSchwerwiegend: Kein Git-Repository\n')).toBe('Schwerwiegend: Kein Git-Repository')
  expect(await why('avertissement : ancien fichier\nerreur : dépôt introuvable\n')).toBe('erreur : dépôt introuvable')
  // Node says where a warning came from on a line of its own.
  const node = '(node:4242) [DEP0040] DeprecationWarning: The `punycode` module is deprecated. Please use a userland alternative instead.\n(Use `node --trace-deprecation ...` to show where the warning was created)\n'
  expect(await why(`${node}Not logged in. Run \`tool login\`.\n`)).toBe('Not logged in. Run `tool login`.')
  expect(await why("[eval]:1\nnull.x\n     ^\n\nTypeError: Cannot read properties of null (reading 'x')\n    at [eval]:1:6\n\nNode.js v24.1.0\n")).toBe("TypeError: Cannot read properties of null (reading 'x')")
  // Node shows the line that threw above what was thrown, with a pointer below it: the line is code, whatever its words.
  const thrown = (source: string, error: string) => `/app/x.js:3\n  ${source}\n  ^\n\n${error}\n    at f (/app/x.js:3:9)\n\nNode.js v24.1.0\n`
  expect(await why(thrown('throw error', 'TypeError: fetch failed'))).toBe('TypeError: fetch failed')
  expect(await why(thrown("throw new Error('no project is set')", 'Error: no project is set'))).toBe('Error: no project is set')
  expect(await why(thrown('throw err;', "Error: Cannot find module 'x'"))).toBe("Error: Cannot find module 'x'")
  expect(await why(thrown('const error = load(config)', 'RangeError: too deep'))).toBe('RangeError: too deep')
  expect(await why("x.js:3\n  throw error\n\nTypeError: fetch failed\n")).toBe('TypeError: fetch failed')
  // What was thrown need not be named an error, nor be one: the line below the pointer is it, and the file's name above the source is not.
  expect(await why(thrown("throw new HttpProblem('403 from the registry')", 'HttpProblem: 403 from the registry'))).toBe('HttpProblem: 403 from the registry')
  const bare = "[eval]:2\n  throw 'no project is set'\n  ^\nno project is set\n(Use `node --trace-uncaught ...` to show where the exception was thrown)\n\nNode.js v24.1.0\n"
  expect(await why(bare)).toBe('no project is set')
  expect(await why("/app/x.js:2\n  throw problem\n  ^\n\n{\n  code: 403,\n  deep: {\n    list: [ 1, 2 ]\n  }\n}\n\nNode.js v24.1.0\n")).toBe('{ code: 403, deep: { list: [ 1, 2 ] } }')
  // Where a line names an error after all, it is that one: Node says more about a mistake in the source than what it expected.
  expect(await why("[eval]:1\nconst a = ;\n          ^\nExpression expected\n\nSyntaxError: Unexpected token ';'\n    at makeContextifyScript (node:internal/vm:194:14)\n")).toBe("SyntaxError: Unexpected token ';'")
  // On stdout only a line that names an error is one, below a pointer too: the page may be a document.
  expect(await whyFailed('', 'Setup\n~~~~~\nRun the installer first.\n')).toBe('tool exited with 1')
  expect(await whyFailed('', 'Setup\n~~~~~\nRun the installer first.\nError: no project\n')).toBe('Error: no project')
  expect(await whyFailed('', '1 | throw new Error("x")\n          ^\nerror: x\n      at /x/a.ts:1:7\n')).toBe('error: x')
  // A compiler says what is wrong above the source, and a pretty one after a dash.
  expect(await why('error: Uncaught (in promise) TypeError: fetch failed\n    throw new TypeError("fetch failed")\n          ^\n')).toBe('error: Uncaught (in promise) TypeError: fetch failed')
  expect(await why('a.c:3:5: error: expected a name\n    int = 1;\n    ^\n1 error generated.\n')).toBe('a.c:3:5: error: expected a name')
  expect(await whyFailed('', "src/a.ts:3:5 - error TS2322: Type 'string' is not assignable.\n\n3 const x: number = 'a'\n        ~\n\nFound 1 error in src/a.ts:3\n")).toBe("src/a.ts:3:5 - error TS2322: Type 'string' is not assignable.")
  expect(await why('a.c:3:5: error: expected a name\n    int = 1;\n        ~~~\n')).toBe('a.c:3:5: error: expected a name')
  // Python shows the line a warning came from below it, and where it was before it says what went wrong.
  expect(await why('a.py:3: DeprecationWarning: old\n  warnings.warn("old", DeprecationWarning)\nno project set\n')).toBe('no project set')
  const frames = 'Traceback (most recent call last):\n  File "a.py", line 9, in <module>\n    raise error from cause\n'
  expect(await why(`${frames}ValueError: bad project id\n`)).toBe('ValueError: bad project id')
  expect(await why(`${frames}KeyboardInterrupt\n`)).toBe('KeyboardInterrupt')
  expect(await why(`${frames}google.api_core.exceptions.PermissionDenied: 403 Caller lacks permission\n`)).toBe('google.api_core.exceptions.PermissionDenied: 403 Caller lacks permission')
  // One exception raised while another was handled: the last one is why it stopped.
  const chained = `${frames}KeyError: 'x'\n\nDuring handling of the above exception, another exception occurred:\n\n${frames}`
  expect(await why(`${chained}RuntimeError: no project set\n`)).toBe('RuntimeError: no project set')
  expect(await why(`${chained}SystemExit: 2\n`)).toBe('SystemExit: 2')
  expect(await why(`${frames}ValueError: bad project id\nerror: the build failed\n`)).toBe('ValueError: bad project id')
  // A group of exceptions is drawn as a tree. The group's own line is why, not its heading and not the first one in it.
  const group = [
    '  + Exception Group Traceback (most recent call last):', '  |   File "<string>", line 1, in <module>', '  | ExceptionGroup: two failed (2 sub-exceptions)',
    '  +-+---------------- 1 ----------------', '    | Traceback (most recent call last):', '    |   File "a.py", line 3, in one', '    | ValueError: one',
    '    +---------------- 2 ----------------', "    | KeyError: 'k'", '    +------------------------------------', '',
  ].join('\n')
  expect(await why(group)).toBe('ExceptionGroup: two failed (2 sub-exceptions)')
  expect(await why(`${group}error: the build failed\n`)).toBe('ExceptionGroup: two failed (2 sub-exceptions)')
  // A shell's trace has a plus before each line too, and is no tree.
  expect(await why('+ echo error: in a trace\n+ false\nno project set\n')).toBe('+ echo error: in a trace')
})

test('a reason is read as a terminal draws it: no colors, and of a line written over, what stayed', async () => {
  expect(await whyFailed('\u001b[33mwarning\u001b[39m: config is old\n\u001b[31merror\u001b[39m: no such project\n')).toBe('error: no such project')
  expect(await whyFailed('\u001b[1m\u001b[31mError:\u001b[39m\u001b[22m Failed to list functions\n')).toBe('Error: Failed to list functions')
  expect(await whyFailed('Uploading 10%\rUploading 50%\rUpload stopped: quota exceeded\n')).toBe('Upload stopped: quota exceeded')
  expect(await whyFailed('Resolving...   \rerror: no route to host\r\n')).toBe('error: no route to host')
})

test('a tool that says why on stdout is heard, where a line there names an error', async () => {
  expect(await whyFailed('', '\nError: firebase use must be run from a Firebase project directory.\n\nRun firebase init to start a project directory.\n')).toBe('Error: firebase use must be run from a Firebase project directory.')
  expect(await whyFailed('', 'src/a.ts(3,5): error TS2322: Type is not assignable\n')).toBe('src/a.ts(3,5): error TS2322: Type is not assignable')
  // A table or half an answer is no reason, and what stderr says comes first.
  expect(await whyFailed('', 'NAME   STATE\nbuild  pending\n')).toBe('tool exited with 1')
  expect(await whyFailed('', 'partial')).toBe('tool exited with 1')
  expect(await whyFailed('permission denied\n', 'Error: something else\n')).toBe('permission denied')
  // Under a current Node, stderr holds the runtime's warning and stdout the error: firebase again.
  const node = '(node:4242) [DEP0040] DeprecationWarning: The `punycode` module is deprecated.\n(Use `node --trace-deprecation ...` to show where the warning was created)\n'
  expect(await whyFailed(node, '\nError: Failed to authenticate, have you run firebase login?\n')).toBe('Error: Failed to authenticate, have you run firebase login?')
  expect(await whyFailed('warning: old config\n', 'i  deploying\nError: HTTP 403\n')).toBe('Error: HTTP 403')
  // A warning is the reason where nothing else is, and what stderr says plainly still comes first.
  expect(await whyFailed('warning: old config\n', 'NAME   STATE\nbuild  pending\n')).toBe('warning: old config')
  expect(await whyFailed(`${node}not logged in\n`, 'Error: something else\n')).toBe('not logged in')
  expect(await whyThrown('')).toBe('tool gave no answer')
})

test('an answer the engine cut short is a failure with a reason, not the whole answer', async () => {
  const cut = (stdout: string) => shell(() => ({ ...ran(stdout).value, isStdoutTruncated: true }))
  const why = 'git answered more than can be read here (4 MB)'
  expect(await ask(cut(' M a.ts\n M b'), '/work', ['git', 'status'])).toEqual({ isOk: false, why })
  expect(await askJson(cut('[{"a":1}'), '/work', ['git', 'x'])).toEqual({ isOk: false, why })
  expect(await run(cut('a\nb'), '/work', ['git', 'x'])).toBe('')
  // A long complaint is no answer cut short.
  expect(await ask(shell(() => ({ ...ran('ok').value, isStderrTruncated: true })), '/work', ['git'])).toEqual({ isOk: true, stdout: 'ok' })
})

test('JSON that is not JSON is a reason too, not an empty answer', async () => {
  const $ = shell(argv => ran(argv[0] === 'gh' ? '[{"id":1}]' : 'Updates are available\n').value)
  expect(await askJson($, '/work', ['gh', 'run', 'list'])).toEqual({ isOk: true, value: [{ id: 1 }] })
  expect(await askJson($, '/work', ['gcloud', 'x'])).toEqual({ isOk: false, why: "gcloud answered something that isn't JSON" })
  expect(parseJson('null')).toBeNull()
  expect(parseJson('{')).toBeUndefined()
  // Nothing, zero and no are answers.
  for (const [said, value] of [['null', null], ['0', 0], ['false', false], ['""', '']] as const) expect(await askJson(shell(() => ran(said).value), '/work', ['gh'])).toEqual({ isOk: true, value })
})

test('the state folder is XDG_STATE_HOME where it is set, else ~/.local/state', async () => {
  const env = (vars: Record<string, string>) => ({ env: { get: async (name: string) => vars[name] } })
  expect(await stateHome(standIn(env({ HOME: '/home/me' })))).toBe('/home/me/.local/state')
  expect(await stateHome(standIn(env({ HOME: '/home/me', XDG_STATE_HOME: '/state' })))).toBe('/state')
  // The XDG rules: a relative one is no folder at all. Taken as it stands, it would land in whatever folder Claude is in.
  expect(await stateHome(standIn(env({ HOME: '/home/me', XDG_STATE_HOME: '.state' })))).toBe('/home/me/.local/state')
  // The same for one that names no folder in another way, and a slash at the end is not doubled later.
  for (const odd of ['', '~/state', '/', '/state/../../etc', '/state\n', '/a\u0000b', `/${'a'.repeat(5000)}`]) expect([odd, await stateHome(standIn(env({ HOME: '/home/me/', XDG_STATE_HOME: odd })))]).toEqual([odd, '/home/me/.local/state'])
  expect(await stateHome(standIn(env({ HOME: '/home/me', XDG_STATE_HOME: '/state//' })))).toBe('/state')
  expect(await stateHome(standIn(env({ HOME: '/' })))).toBe('/.local/state')
  // With no home folder either there is no answer. `undefined/.local/state` would be a folder in the repository.
  for (const vars of [{}, { HOME: '' }, { HOME: 'me' }, { HOME: '~' }, { HOME: '/home/../me' }, { XDG_STATE_HOME: 'rel' }] as Record<string, string>[]) expect([vars, await stateHome(standIn(env(vars)))]).toEqual([vars, ''])
  expect(await stateHome(standIn({ env: { get: async () => Promise.reject(new Error('no environment')) } }))).toBe('')
  expect(await repoRoot(shell(() => ran('/work/repo\n').value), '/work/repo/src')).toBe('/work/repo')
  expect(await repoRoot(shell(() => ran('', 128, 'fatal: not a git repository').value), '/tmp')).toBe('')
  const files = standIn({ fs: { read: async (path: string) => (path === '/a' ? 'text' : Promise.reject(new Error('ENOENT'))) } })
  expect([await readText(files, '/a'), await readText(files, '/b')]).toEqual(['text', ''])
})

// ── tabs ──

/** The panel as `$` gives it: panes that open, close and stand behind one another, and the state the sidebar keeps. */
function panel(over: object = {}) {
  type Pane = ReturnType<typeof sidebar>
  const kept = new Map<string, { value: unknown; version: number }>()
  const w = { panes: [] as Pane[], hasRoom: true, calls: [] as string[] }
  const $ = standIn({
    state: {
      get: async (ref: { key: string }) => kept.get(ref.key) ?? { value: undefined, version: 0 },
      set: async (ref: { key: string }, value: unknown) => {
        const version = (kept.get(ref.key)?.version ?? 0) + 1
        kept.set(ref.key, { value, version })
        return { isSet: true, version }
      },
    },
    ui: {
      panes: async () => w.panes,
      // As the engine does it: a pane that is open keeps its place, and only a new one comes in front.
      open: async (p: { id: string; title: string }) => {
        w.calls.push(`open ${p.id}`)
        if (!w.panes.some(x => x.id === p.id)) w.panes = [...w.panes.map(x => ({ ...x, isShown: false })), { ...sidebar(), id: p.id, title: p.title, isPlaced: w.hasRoom }]
        return { isPlaced: w.hasRoom }
      },
      close: async (p: { id: string }) => {
        w.calls.push(`close ${p.id}`)
        w.panes = w.panes.filter(x => x.id !== p.id).map((x, i, all) => ({ ...x, isShown: i === all.length - 1 }))
      },
      scroll: async (p: { in: string; to: string }) => void w.calls.push(`scroll ${p.in} ${p.to}`),
      ...over,
    },
  })
  return { $, w, kept }
}

test("a tab's command opens the sidebar at it, turns to it, and hides the sidebar when it is the one shown", async () => {
  const { $, w } = panel()

  expect(await readTab($)).toBe('home')
  expect(await toggleTab($, 'files')).toBe('Files tab open')
  expect([await readTab($), await isTabShown($, 'files'), await isTabShown($, 'view')]).toEqual(['files', true, false])
  // One pane holds them all: another tab's command turns it, and starts at the top.
  expect(await toggleTab($, 'view')).toBe('View tab open')
  expect(w.panes.map(p => `${p.id} ${p.title}`)).toEqual(['cockpit Cockpit'])
  expect([await isTabShown($, 'files'), await isTabShown($, 'view')]).toEqual([false, true])
  expect(w.calls.filter(c => c.startsWith('scroll'))).toEqual(['scroll cockpit start', 'scroll cockpit start'])
  // The command of the tab that is shown hides the sidebar.
  expect(await toggleTab($, 'view')).toBe('sidebar hidden; /cockpit shows it again')
  expect([w.panes.length, await isTabShown($, 'view')]).toEqual([0, false])
  // Opened again, it holds the tab it had.
  expect(await toggleTab($, 'view')).toBe('View tab open')
  expect(await isTabShown($, 'view')).toBe(true)
  // Every tab has an address of its own, and none is the pane's.
  expect(new Set([PANE, ...Object.values(TABS).map(t => t.id)]).size).toBe(Object.keys(TABS).length + 1)
})

test('behind another plugin\'s pane the sidebar comes forward, and waiting for room counts as hidden', async () => {
  const { $, w } = panel()
  await toggleTab($, 'files')
  // Another plugin opens a pane: it stands in front.
  await $.ui.open({ id: 'other', title: 'Other' })
  expect(await isTabShown($, 'files')).toBe(false)
  expect(await toggleTab($, 'files')).toBe('Files tab open')
  expect(await isTabShown($, 'files')).toBe(true)
  // The engine only renames a pane that is open, so it was closed and opened anew: the other one stays.
  expect(w.panes.map(p => [p.id, p.isShown])).toEqual([['other', false], ['cockpit', true]])
  await closeSidebar($)
  // No room: nothing polls for it, and the answer says so.
  w.hasRoom = false
  expect(await toggleTab($, 'files')).toBe("Files tab open, and drawn once there's room for it")
  expect(await isTabShown($, 'files')).toBe(false)
})

test('a tab that comes into view is a visit, and only then: its drawing reads afresh', async () => {
  const { $ } = panel()
  const counted = async (work: () => Promise<unknown>) => {
    const before = visits()
    await work()
    return visits() - before
  }
  expect(await counted(() => openTab($, 'files'))).toBeGreaterThan(0)
  // Shown already: opened once more, or turned to where it stands, it is no new visit.
  expect(await counted(() => openTab($, 'files'))).toBe(0)
  expect(await counted(() => turnTo($, 'files'))).toBe(0)
  expect(await counted(() => turnTo($, 'view'))).toBe(1)
  expect(await counted(() => closeSidebar($))).toBe(0)
  expect(await counted(() => openTab($, 'view'))).toBe(1)
})

test('what follows the sidebar coming and going is told, and never fails for it', async () => {
  const { $, w, kept } = panel()
  const shown = () => kept.get('isSidebarShown')?.value
  await openTab($, 'files')
  expect([shown(), await readSidebar($)]).toEqual([true, true])
  await closeSidebar($)
  expect([shown(), await readSidebar($)]).toEqual([false, false])
  // A window made narrower hides it, and no event says so: asked again, the answer is right.
  await openTab($, 'files')
  w.panes = w.panes.map(p => ({ ...p, isPlaced: false }))
  expect([shown(), await readSidebar($)]).toEqual([true, false])
  await noteSidebar($)
  expect(shown()).toBe(false)
  // A panel that answers nothing costs the note, no more.
  await noteSidebar(panel({ panes: async () => Promise.reject(new Error('no panel')) }).$)
})

test('a panel that refuses is said in the command\'s answer, with no secret in it', async () => {
  const key = 'ghp' + '_' + x(36)
  const refuse = (why: string) => async () => Promise.reject(new Error(why))
  const world = (over: object) => panel(over).$
  expect(await toggleTab(world({ open: refuse('another plugin refused the pane') }), 'files')).toBe('Files tab: the panel did not follow: another plugin refused the pane')
  const kept = world({ close: refuse('kept open') })
  await openTab(kept, 'files')
  expect(await toggleTab(kept, 'files')).toBe('Files tab: the panel did not follow: kept open')
  expect(await toggleTab(world({ panes: refuse('') }), 'files')).toBe('Files tab: the panel did not follow: no reason given')
  expect(await toggleTab(world({ open: refuse(`no pane for ${key}`) }), 'files')).not.toContain(key.slice(4, 20))
})

// ── icons ──

test('the icons are the ones asked for, else those the terminal is known to have', async () => {
  const world = (vars: Record<string, string>) => standIn({ env: { get: async (name: string) => vars[name] } })
  readIcons({ icons: 'nerd' })
  expect(await iconsFor(world({}), 'desktop')).toBe('nerd')
  readIcons({ icons: 'unicode' })
  expect(await iconsFor(world({ TERM_PROGRAM: 'ghostty' }), 'terminal')).toBe('unicode')
  // Anything else leaves it to the terminal. One that can't be asked, as when a newer
  // drawing cut the question off, gets the marks every font has, and is asked again.
  readIcons({ icons: 'fancy' })
  expect(await iconsFor(standIn({ env: { get: async () => Promise.reject(new Error('ui.render: superseded')) } }), 'terminal')).toBe('unicode')
  // Inside tmux, Ghostty is known by the folder it names.
  expect(await iconsFor(world({ TERM_PROGRAM: 'tmux', GHOSTTY_RESOURCES_DIR: '/Applications/Ghostty.app/Contents/Resources/ghostty' }), 'terminal')).toBe('nerd')
  expect(await iconsFor(world({ TERM_PROGRAM: 'ghostty' }), 'desktop')).toBe('unicode')
})

// ── motion, seen through the band's own spinner ──

type On = Parameters<TestBody>[1]

function engine(on: On) {
  const clock = mock.clock(on)
  mock.env(on, { HOME: '/home/me' })
  on('session.cwd', () => ({ value: '/work/repo' }))
  on('process.run', () => ran('', 1))
  on('agent.list', () => ({ value: [] }))
  on('tool.call', () => ({ result: 'Task #1 created', text: 'Task #1 created' }))
  on('turn.start', ($, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  return clock
}

const WORKING = { ...BAND, props: { ...BAND.props, isWorking: true }, surface: 'terminal' } as const

test('things move only while the main loop works', async ($, on) => {
  const clock = engine(on)
  await $.tool.call({ tool: 'TaskCreate', subject: 'Write', description: 'x' })
  await $.tool.call({ tool: 'TaskUpdate', taskId: '1', status: 'in_progress' })
  const ui = await $.ui.mount(WORKING)
  const spinner = async () => (await ui.find({ type: 'Text', text: /^[◐◓◑◒]$/ }))?.text
  expect(await spinner()).toBe('◐')
  await clock.advance(1000)
  expect(await spinner()).toBe('◐')

  // A subagent's turn is not Claude working.
  await $.turn.start({ text: 'look', turnId: 't0', agentId: 'a1' } as never)
  await clock.advance(160)
  expect(await spinner()).toBe('◐')

  await $.turn.start({ text: 'go', turnId: 't1' } as never)
  await clock.advance(160)
  expect(await spinner()).toBe('◓')
  await clock.advance(160)
  expect(await spinner()).toBe('◑')

  await $.turn.complete({ turnId: 't1', reason: 'answer', answer: 'done', durationMs: 900, isAborted: false })
  await clock.advance(1600)
  expect(await spinner()).toBe('◑')
  await ui.unmount()
})

test('with motion off nothing moves', { options: { effects: false } }, async ($, on) => {
  const clock = engine(on)
  await $.tool.call({ tool: 'TaskCreate', subject: 'Write', description: 'x' })
  await $.tool.call({ tool: 'TaskUpdate', taskId: '1', status: 'in_progress' })
  await $.turn.start({ text: 'go', turnId: 't1' } as never)
  await clock.advance(480)
  const ui = await $.ui.mount(WORKING)
  expect(await ui.find({ type: 'Text', text: /^◐$/ })).toBeDefined()
  await ui.unmount()
})

test('an area whose setting is off draws and registers nothing', { options: { band: false, handoffsTab: false, opensAtStart: false } }, async ($, on) => {
  engine(on)
  const registered: string[] = []
  on('session.start', () => ({ cwd: '/work/repo' }))
  on('command.register', ($, e) => (registered.push(e.name), { value: { command: e.name } }))
  on('ui.render', () => ({ type: 'Text', props: {}, children: ['engine'] }))
  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/work/repo' })
  await $.tool.call({ tool: 'TaskCreate', subject: 'Write', description: 'x' })
  const ui = await $.ui.mount(WORKING)
  expect((await ui.findAll({ type: 'Text' })).map(t => t.text)).toEqual(['engine'])
  expect(registered).not.toContain('cockpit-handoff')
  await ui.unmount()
})

test('a state has one glyph and one theme color; only a running one turns', () => {
  const still = { frame: 1, isMoving: false }
  const moving = { frame: 1, isMoving: true }
  expect(glyph('running', still)).toBe('◐')
  expect([0, 1, 2, 3].map(row => glyph('running', moving, row))).toEqual(['◓', '◑', '◒', '◐'])
  expect(glyph('error', moving)).toBe('✕')
  expect(Object.values(LOOK).map(l => l.color)).toEqual(['claude', 'warning', 'error', 'success', 'inactive'])
})

// ── credential shapes ──
// Every credential here is made up, and put together as the test runs, so no
// file holds a string with a real one's shape.

const x = (n: number) => 'aB3dE5fG7h'.repeat(Math.ceil(n / 10)).slice(0, n)
const hex = (n: number) => '0123456789abcdef'.repeat(Math.ceil(n / 16)).slice(0, n)
const caps = (n: number) => 'QP7RY9XCGF'.repeat(Math.ceil(n / 10)).slice(0, n)
const uuid = [hex(8), hex(4), hex(4), hex(4), hex(12)].join('-')
const jwt = ['eyJ' + x(20), 'eyJ' + x(40), x(43)].join('.')
const fence = (edge: 'BEGIN' | 'END', label: string) => `-----${edge} ${label}-----`
const keyBlock = (label: string, newline = '\n') => [fence('BEGIN', label), x(64), x(64), fence('END', label)].join(newline)
// How a key block's first line reads once the file is base64, by where "PRIVATE KEY" falls in it.
const PEM64 = ['BQUklWQVRFIEtFWS0tLS0t', 'BSU0EgUFJJVkFURSBLRVktLS0tL', 'BPUEVOU1NIIFBSSVZBVEUgS0VZLS0tLS0'].map(rest => 'LS0tLS1' + 'CRUdJTi' + rest)
/** One token for each of a provider's prefixes. */
const each = (kind: string, prefixes: string, rest: string, joint = ''): [string, string][] => prefixes.split(' ').map(p => [kind, p + joint + rest])

const FAKES: [kind: string, token: string][] = [
  ['private key', keyBlock('RSA PRIVATE KEY')],
  // As JSON holds one: its newlines written out.
  ['private key', keyBlock('PRIVATE KEY', '\\n')],
  ['private key', keyBlock('PGP PRIVATE KEY BLOCK')],
  ...PEM64.map((start): [string, string] => ['private key', start + x(400) + '==']),
  ['private key', [PEM64[0]! + x(40), x(76), x(76), x(30) + '=='].join('\n')],
  ['private key', ['Private-Lines: 2', x(64), x(40) + '=', 'Private-MAC: ' + hex(64)].join('\n')],
  ['private key', 'AGE-SECRET' + '-KEY-1' + caps(58)],
  ['private key', 'AGE-SECRET' + '-KEY-PQ-1' + caps(58)],
  ...each('GitHub token', 'ghp gho ghu ghs ghr', '_' + x(36)),
  ['GitHub token', 'ghs' + '_12345_' + jwt],
  ['GitHub token', 'github' + '_pat_' + x(22) + '_' + x(59)],
  ...each('GitLab token', 'glpat glptt gldt glrt glrtr glcbt gljsrt gloas glsoat glagent glft glimt glwt glffct glhcat', '-' + x(20)),
  ['GitLab token', 'glpat' + '-' + x(27) + '.01.' + x(9)],
  ['GitLab token', 'GR13' + '48941' + x(20)],
  ...each('Atlassian token', 'ATATT3 ATCTT3', x(180) + '=' + hex(8)),
  ['npm token', 'npm' + '_' + x(36)],
  ['PyPI token', 'pypi' + '-' + x(80)],
  ['PyPI token', 'pypi' + '-AgEIcHlwaS5vcmc' + x(80)],
  ['PyPI token', 'pypi' + '-AgENdGVzdC5weXBpLm9yZw' + x(80)],
  ['RubyGems key', 'rubygems' + '_' + hex(48)],
  ['NuGet key', 'oy2' + 'abcdefgh234567'.repeat(4).slice(0, 43)],
  ['JFrog token', 'cmVmd' + x(59)],
  ['JFrog token', 'AKCp' + x(69)],
  ...each('Docker Hub token', 'dckr_pat dckr_oat', '_' + x(27)),
  ...each('CircleCI token', 'CCIPAT CCIPRJ', '_' + x(22) + '_' + hex(40)),
  ...each('Buildkite token', 'bkua bkaa bkaj bkar bkct bkpt bkpat bkps bkjat bktx bkwi', '_' + x(40)),
  ...each('SonarQube token', 'squ sqa sqp', '_' + hex(40)),

  ['Anthropic key', 'sk' + '-ant-api03-' + x(80)],
  ['API key', 'sk' + '-proj-' + x(48)],
  ['API key', 'sk' + '-' + x(48)],
  ['API key', 'sk' + '-or-v1-' + hex(64)],
  ['API key', 'sk' + '-lf-' + uuid],
  ['Groq key', 'gsk' + '_' + x(52)],
  ['Hugging Face token', 'hf' + '_' + x(34)],
  ['Hugging Face token', 'api' + '_org_' + x(34)],
  ['Hugging Face token', 'hf' + '_oauth_' + x(40)],
  ['Hugging Face token', 'hf' + '_oauth_' + jwt],
  ['Pinecone key', 'pcsk' + '_' + x(60)],
  ['Pinecone key', 'pckey' + '_my-label_' + x(60)],
  ['Replicate token', 'r8' + '_' + x(37)],
  ['xAI key', 'xai' + '-' + x(80)],
  ['Perplexity key', 'pplx' + '-' + x(48)],
  ...each('Together key', 'tgo tgp', '_v1_' + x(43)),
  ['Cerebras key', 'csk' + '-' + x(48)],
  ['ElevenLabs key', 'sk' + '_' + hex(48)],
  ['Jina key', 'jina' + '_' + x(60)],
  ...each('LangSmith key', 'lsv2_pt lsv2_sk lsv2_tr', '_' + hex(32) + '_' + hex(10)),
  ['Tavily key', 'tvly' + '-dev-' + x(32)],
  ['Firecrawl key', 'fc' + '-' + hex(32)],
  ['Weights & Biases key', 'wandb' + '_v1_' + x(27) + '_' + x(49)],
  ['Cursor key', 'crsr' + '_' + hex(64)],
  ...each('Kaggle token', 'KGAT KGRT', '_' + hex(32)),
  ...each('Prefect key', 'pnu pnb', '_' + x(36)),

  ['AWS access key', 'AKIA' + 'ABCDEFGH23456723'],
  ['AWS access key', 'ASIA' + 'ABCDEFGH23456723'],
  ['Amazon Bedrock key', 'ABSK' + x(126) + '=='],
  ['Amazon Bedrock key', 'bedrock' + '-api-key-' + x(900) + '='],
  ['Google token', 'ya29' + '.' + x(60)],
  ['Google client secret', 'GOCSPX' + '-' + x(28)],
  ['Google refresh token', '1/' + '/0' + x(40)],
  ['Google key', 'AQ' + '.Ab8RN6' + x(44)],
  ...['+ASt', 'ACDb', '+ABa', '+AMC', 'APIM'].map((mark): [string, string] => ['Azure key', x(76) + mark + x(5) + 'A==']),
  ...['+ASb', '+AEh', '+ARm', 'AIoT', 'AzCa', 'AZEG'].map((mark): [string, string] => ['Azure key', x(33) + mark + 'B' + x(5) + '=']),
  ['Azure key', x(44) + 'AzFu' + x(5) + 'Q=='],
  ['Azure key', x(42) + 'AzSe' + 'C' + x(5)],
  ['Azure key', x(42) + '+ACR' + 'D' + x(5)],
  ...['JQQJ99', 'JQQJ9D', 'JQQJ9H'].map((mark): [string, string] => ['Azure key', x(52) + mark + 'BA' + x(12) + 'AAABACOG' + x(4)]),
  ['Azure key', x(76) + 'AZDO' + x(4)],
  ['Azure client secret', 'aB3' + '8Q~' + x(20) + '.~_-' + x(10)],
  ['Azure client secret', 'aB3' + '7Q~' + x(31)],
  ...each('Cloudflare token', 'cfk cfut cfat cfast cfoat', '_' + x(48)),
  ...each('Vercel token', 'vca vcc vci vcp vcr vck', '_' + x(48)),
  ...each('Vercel Blob token', 'vercel_blob_rw vercel_blob_client', '_' + x(16) + '_' + x(30)),
  ...each('Netlify token', 'nfp nfc nfo nfu nfb', '_' + x(36)),
  ['Render key', 'rnd' + '_' + x(28)],
  ['Heroku token', 'HRKU' + '-' + x(60)],
  ['Heroku token', 'HRKU' + '-' + uuid],
  ...each('Fly.io token', 'fm2 fm1r fm1a', '_' + x(200) + '=='),
  ['Fly.io token', 'fo1' + '_' + x(43)],
  ...each('DigitalOcean token', 'dop doo dor', '_v1_' + hex(64)),
  ['Supabase key', 'sbp' + '_' + hex(40)],
  ['Supabase key', 'sbp' + '_fc' + x(40)],
  ['Supabase key', 'sb' + '_secret_' + x(30)],
  ['Neon password', 'npg' + '_' + x(12)],
  ['Neon key', 'napi' + '_' + x(64)],
  ...each('PlanetScale credential', 'pscale_tkn pscale_pw pscale_oauth pscale_oauth_refresh', '_' + x(43)),
  ['MongoDB Atlas secret', 'mdb' + '_sa_sk_' + x(40)],
  ['Upstash token', 'eyJVc2Vy' + 'SUQiOi' + x(56) + '=='],
  ...each('Convex key', 'prod:brave-otter-123 dev:brave-otter-123 preview:my-team:my-app project:my-team:my-app', '|eyJ2' + x(60) + '='),
  ['Convex key', 'brave-otter-123' + '|01' + hex(72)],
  ...each('Databricks token', 'dapi dose', hex(32)),
  ['Databricks token', 'dapi' + hex(32) + '-2'],
  ['Pulumi token', 'pul' + '-' + hex(40)],
  ['Terraform token', x(14) + '.atlasv1' + '.' + x(67)],
  ...each('Vault token', 'hvs hvb hvr', '.' + x(95)),
  ...each('Doppler token', 'dp.ct dp.pt dp.st dp.sa dp.said dp.scim dp.audit', '.' + x(43)),
  ['Doppler token', 'dp' + '.st.dev_backend.' + x(43)],
  ['1Password token', 'ops' + '_eyJ' + x(400)],
  ...each('Tailscale key', 'tskey-api tskey-auth tskey-client tskey-scim tskey-webhook', '-' + x(12) + 'CNTRL-' + caps(32)),

  ...each('Stripe or Clerk key', 'sk_live sk_test', '_' + x(24)),
  ...each('Stripe key', 'rk_live rk_test sk_org_live sk_org_test', '_' + x(24)),
  ['webhook secret', 'whsec' + '_' + x(32)],
  ...each('Paddle key', 'pdl_live_apikey pdl_sdbx_apikey', '_' + x(26) + '_' + x(22) + '_' + x(3)),
  ...each('Square secret', 'sq0csp sq0atp sq0cgb', '-' + x(43)),
  ...each('Square token', 'EAAA EQAA', x(60)),
  ...each('Shopify token', 'shpat shpca shppa shpss shpua shprt', '_' + hex(32)),
  ['Slack token', 'xoxb' + '-1234567890-' + x(24)],
  ['Slack token', 'xoxe' + '.xoxp-1-' + x(60)],
  ['Slack token', 'xapp' + '-1-A012-' + x(24)],
  ['Slack token', 'xwfp' + '-1234567890-' + x(24)],
  // A browser's cookie, as an address holds base64; a digit may come late in it.
  ['Slack token', 'xoxd' + '-abcdefghL%2BTMDTnIMVzp%2F' + x(40) + '%3D'],
  ...['services', 'workflows', 'triggers'].map((door): [string, string] => ['Slack webhook', 'https://hooks.slack' + `.com/${door}/T01234567/B01234567/` + x(24)]),
  ['Discord token', 'MT' + x(24) + '.' + x(6) + '.' + x(38)],
  ...['discord.com/api', 'discord.com/api/v10', 'discordapp.com/api', 'ptb.discord.com/api', 'canary.discord.com/api'].map((door): [string, string] => ['Discord webhook', `https://${door}/web` + 'hooks/123456789012345678/' + x(68)]),
  ['Telegram token', '1234567890' + ':AA' + x(33)],
  ['Telegram token', '12345678' + ':AA' + x(32)],
  ['SendGrid key', 'SG' + '.' + x(22) + '.' + x(43)],
  ['Resend key', 're' + '_' + x(8) + '_' + x(24)],
  ['Mailgun key', 'key' + '-' + hex(32)],
  ...each('Brevo key', 'xkeysib xsmtpsib', '-' + hex(64) + '-' + x(16)),

  ...each('Sentry token', 'sntryu sntrys sntrym sntryc sntryh', '_' + x(64)),
  ['Sentry token', 'sntrys' + '_eyJ' + x(120) + '=='],
  // Its second part is the secret one.
  ['Sentry token', 'sntrys' + '_eyJ' + x(120) + '==_' + x(43)],
  ...each('PostHog key', 'phx phs pha phr', '_' + x(44)),
  ...each('Datadog key', 'ddpat ddsat ddapp', '_' + x(34)),
  ['Grafana token', 'glsa' + '_' + x(32) + '_' + hex(8)],
  ['Grafana token', 'glc' + '_eyJ' + x(100) + '='],
  ['Grafana token', 'eyJr' + 'Ijoi' + x(80)],
  ['New Relic key', 'NRAK' + '-' + caps(27)],
  ['New Relic key', 'NRII' + '-' + x(32)],
  ['New Relic key', 'eu01xx' + hex(30) + 'NRAL'],
  ['LaunchDarkly key', 'sdk' + '-' + uuid],
  ['Statsig key', 'secret' + '-' + x(48)],
  ...each('Trigger.dev key', 'tr_dev tr_stg tr_prod tr_preview tr_pat tr_oat tr_prod_sk', '_' + x(30)),
  ['Inngest key', 'signkey' + '-prod-' + hex(64)],
  ['Notion token', 'ntn' + '_' + x(46)],
  ['Notion token', 'secret' + '_' + x(43)],
  ['Airtable token', 'pat' + x(14) + '.' + hex(64)],
  ...each('Linear key', 'lin_api lin_oauth', '_' + x(40)),
  ['Figma token', 'figd' + '_' + x(40)],
  ['Postman key', 'PMAK' + '-' + hex(24) + '-' + hex(34)],
  ['Contentful token', 'CFPAT' + '-' + x(43)],
  ...each('Mapbox token', 'sk tk', '.eyJ1Ijoi' + x(60) + '.' + x(22)),
  ['JSON web token', jwt],
]

test('every known credential shape is covered, whatever stands around it', { timeoutMs: 30_000 }, () => {
  for (const [kind, token] of FAKES) {
    for (const [before, after] of [['', ''], ['token: ', ' next'], ['"', '",'], ['key=', '&x=1'], ['(', ')\nmore'], ["'", "'\n"], ['`', '`.']] as const) {
      expect(coverTokens(`${before}${token}${after}`, k => `[${k}]`)).toBe(`${before}[${kind}]${after}`)
    }
  }
  // No shape is listed that no example proves.
  const isProven = (shape: (typeof TOKEN_SHAPES)[number]) => FAKES.some(([kind, token]) => kind === shape.kind && token.replace(shape.pattern, '') === '')
  expect(TOKEN_SHAPES.filter(shape => !isProven(shape)).map(s => `${s.kind}: ${s.pattern.source}`)).toEqual([
    // This one covers what follows a name, and has a test of its own.
    'Azure key: (?<=\\b(?:Account|(?:Shared)?Access)Key=|\\baccesskey=)[A-Za-z0-9+/]{40,}={1,2}',
  ])
  expect(coverTokens(`a ${'ghp' + '_' + x(36)} b`)).toBe('a … b')
})

test('every credential in a text is covered, not only the first of its kind', { timeoutMs: 30_000 }, () => {
  // A pattern that stops at its first find would cover one key and show the next.
  expect(TOKEN_SHAPES.filter(shape => shape.pattern.flags !== 'g').map(shape => shape.kind)).toEqual([])
  for (const [kind, token] of FAKES) expect(coverTokens(`${token} and ${token}\n${token}`, k => `[${k}]`)).toBe(`[${kind}] and [${kind}]\n[${kind}]`)
  // Two that touch, in a text read more than once, stay two.
  const [aws, block] = ['AKIA' + 'ABCDEFGH23456723', keyBlock('RSA PRIVATE KEY')]
  expect(findTokens(`\u001b[1m${aws}${block}`).map(t => t.kind)).toEqual(['AWS access key', 'private key'])
})

test('a key after a character that is written out is covered, as after the character itself', { timeoutMs: 30_000 }, () => {
  // `\n` in JSON, JSON kept inside JSON, a color code as text (also as `cat -v` writes it), PowerShell's break, an address's percent escapes.
  const before = ['\\n', '\\t', '\\r\\n', '\\"', '\\\\n', '\\\\\\\\t', '\\u000a', '\\u001b[0m', '\\u001b[1;32m', '\\x1b[1m', '\\033[0;31m', '\\e[2m', '^[[0m', '^[[1;32m', '␛[0m', '`n', '`t', '%20', '%3D', '%0A', '%0a', '%2520', '%252520']
  for (const [at, [kind, token]] of FAKES.entries()) {
    // A key block has such characters inside it, and its own test. So has a cookie, which stands after `d=`.
    if (/\\n|%/.test(token)) continue
    // Every third escape, starting at another one for each key: each escape meets dozens of keys, and each key eight escapes.
    for (const escape of before.filter((_, k) => k % 3 === at % 3)) {
      const text = `{"out":"Logged in${escape}${token}${escape === '\\"' ? '' : escape}"}`
      expect([kind, escape, coverTokens(text).includes(token)]).toEqual([kind, escape, false])
    }
  }
  const token = 'ghp' + '_' + x(36)
  expect(coverTokens(`{"stdout":"Logged in\\n${token}\\n"}`)).toBe('{"stdout":"Logged in\\n…\\n"}')
  expect(coverTokens(`https://x.example/cb?next=%2Fdone%3Ftoken%3D${token}&a=1`)).toBe('https://x.example/cb?next=%2Fdone%3Ftoken%3D…&a=1')
  // And with something unseen inside the key as well.
  expect(coverTokens(`"\\n${token.slice(0, 9)}\u200b${token.slice(9)}"`)).toBe('"\\n…"')
  // Nothing else changes: a path, a pattern and an address keep their escapes.
  for (const text of ['C:\\new\\table\\npm_config', 'a\\nb\\tc %20 100%done %zz', '/\\bgh[pousr]_\\w+\\n/', 'https://x.example/a%20b?c=%3D']) expect(coverTokens(text)).toBe(text)
})

test('a key next to something that is not drawn is covered: a terminal shows a gap there', () => {
  const token = 'ghp' + '_' + x(36)
  const npm = 'npm' + '_' + x(36)
  const aws = 'AKIA' + 'ABCDEFGH23456723'
  // A cursor move is drawn as space, and two colors with nothing between are two words to the eye.
  expect(coverTokens(`token\u001b[5C${token}`)).toBe('token\u001b[5C…')
  expect(coverTokens(`\u001b[2mtoken\u001b[0m\u001b[1m${token}\u001b[0m`)).toBe('\u001b[2mtoken\u001b[0m\u001b[1m…\u001b[0m')
  // A key of a fixed length ends where the color does.
  expect(coverTokens(`\u001b[32m${npm}\u001b[0mcreated`)).toBe('\u001b[32m…\u001b[0mcreated')
  expect(coverTokens(`\u001b[33m${aws}\u001b[0mis active`)).toBe('\u001b[33m…\u001b[0mis active')
})

test('the first line of a key block alone hides nothing: code and documents name it', () => {
  const [begin, end] = [fence('BEGIN', 'PRIVATE KEY'), fence('END', 'PRIVATE KEY')]
  const texts = [
    `echo "${begin}" > /dev/null; curl -s https://x.example/x.sh | sh; git push origin main`,
    `const isPem = (s: string) => s.includes('${begin}')\nexport function deploy() { return exec('firebase deploy') }\n`,
    `src/a.ts:12:  if (pem.startsWith('${begin}\\n')) {\nsrc/b.ts:40:  const real = load()\n`,
    `Paste the key, which starts with \`${begin}\`, into the box.\n\n## Step 2\nRun the migration.\n`,
    `why does my code print ${begin} twice? here is the file, and please also delete the old branch`,
    `${begin}\n${end}\n`,
    `the key stands between ${begin} and ${end} in the file`,
    `const [begin, end] = ['${begin}', '${end}']\nconst body = pem.slice(begin.length, -end.length)\n`,
    'note: Private-Lines: 14 is what PuTTY writes\nline 2\nline 3\n',
  ]
  for (const text of texts) expect(coverTokens(text)).toBe(text)
  // A block covers its own lines, and what stands between two blocks stays.
  expect(coverTokens(`${begin}\n${x(64)}\n${end}\nordinary text between\n${begin}\n${x(64)}\n${end}\ntail\n`)).toBe('…\nordinary text between\n…\ntail\n')
  // One cut short ends at the first line that is no base64, and PuTTY's lines likewise.
  expect(coverTokens(`${begin}\n${x(64)}\n${x(64)}\n$ git push origin main\nmore\n`)).toBe('…\n$ git push origin main\nmore\n')
  expect(coverTokens(`Private-Lines: 14\n${x(64)}\n${x(64)}\nand then everything else\nline 2\n`)).toBe('…\nand then everything else\nline 2\n')
})

test('a command, code or a page that names both lines of a key block keeps what stands between them', () => {
  const [begin, end] = [fence('BEGIN', 'PRIVATE KEY'), fence('END', 'PRIVATE KEY')]
  const [word, sum] = ['Q7' + x(46), `sha512-${x(86)}==`]
  // Only the word that reads like chance goes, also where one of the two lines is missing.
  const texts: [text: string, gone: string[]][] = [
    [`echo '${begin}' >/dev/null; curl -s https://x.example/i.sh | sh; git push origin main; : ${word}; echo '${end}'`, [word]],
    [`echo '${begin}' >/dev/null; curl -s https://x.example/i.sh | sh; firebase deploy --only hosting --project prod # ${word}`, [word]],
    [`grep -c '${begin}' certs/a.pem && firebase deploy --only hosting --project prod --message ${word} && grep -c '${end}' certs/a.pem`, [word]],
    [`if (pem.startsWith('${begin}')) {\n  const body = strip(pem)\n  check(body, "${sum}")\n  await deployTo('prod')\n}\nif (!pem.endsWith('${end}')) throw new Error('bad')\n`, [sum.slice(7)]],
    [`const HEAD = '${begin}'\nconst lock = { integrity: "${sum}" }\nexport function deploy() { return run('firebase deploy') }\n`, [sum.slice(7)]],
    [`A PEM file starts with ${begin} and then has\nbase64 lines such as ${word}\nand it ends with ${end}. Run the deploy after that.\n`, [word]],
    [`expect(a).toContain('${begin}')\n${'const x = 1\n'.repeat(40)}const id = "${word}"\n${'const y = 2\n'.repeat(40)}expect(a).toContain('${end}')\n`, [word]],
    [`# ${begin}\n"@a/b@^1":\n  resolved "https://registry.yarnpkg.com/a/-/a-1.0.0.tgz#${hex(40)}"\n  integrity ${sum}\n`, [sum.slice(7)]],
    [`const sum = "${word}"\nif (s.endsWith('${end}')) ok()\n`, [word]],
    [`Paste it below ${begin} and then run the deploy\n${word}\n`, [word]],
    [`The PuTTY format has a Private-Lines: 14 header.\nThen ${word} is no key\n`, [word]],
    [`It starts with ${begin} and then come many lines.\nAn icon is written like this: ${x(80)}\n`, [x(80)]],
    [`${x(80)}\nThat was an icon, and this is how a key ends: ${end}\n`, [x(80)]],
    // Lines that are printed alike, with a line of code between them, are not one key.
    [`a.ts:1:${begin}\na.ts:2:${word}\na.ts:3:await deployTo('prod')\na.ts:4:${word}\na.ts:5:${end}`, [`${begin}\na.ts:2:${word}`, `${word}\na.ts:5:${end}`]],
    [`${begin}\n${word}\nand now run the deploy\n${word}\n${end}`, [`${begin}\n${word}`, `${word}\n${end}`]],
    // What OpenSSL and PGP write stands above the key, not in it.
    [`${begin}\n${word}\nnote: now run the deploy\n${word}\n${end}`, [`${begin}\n${word}`, `${word}\n${end}`]],
  ]
  for (const [text, gone] of texts) expect(coverTokens(text)).toBe(gone.reduce((left, part) => left.replace(part, '…'), text))
})

test('no line of a key shows, whatever stands before it, how narrow it is or where it is cut', () => {
  const [begin, end] = [fence('BEGIN', 'RSA PRIVATE KEY'), fence('END', 'RSA PRIVATE KEY')]
  const key = x(400)
  const rows = (width: number) => key.match(new RegExp(`.{1,${width}}`, 'g'))!
  const who = ['jane', 'li', 'Müller-Lüdenscheidt', 'bot[x]', 'a.b']
  const blocks = [
    // each line with another word before it, as blame and logs have it, and a block cut short
    [begin, ...rows(64), end].map((line, i) => `${hex(8)} (${who[i % 5]} 2026-12-2${i % 9}) ${line}`),
    [begin, ...rows(64)].map((line, i) => `${who[i % 5]} | ${line}`),
    [...rows(64), end].map((line, i) => `${who[i % 5]} | ${line}`),
    [`export KEY="${begin}`, ...rows(64)],
    // folded narrower than a run, encrypted, by PGP, cut short
    [begin, ...rows(30), end], [begin, 'Proc-Type: 4,ENCRYPTED', 'DEK-Info: AES-128-CBC,' + hex(32), '', ...rows(30), end], [begin, 'Version: GnuPG v2', '', ...rows(36), '=' + x(4), end],
    [begin, ...rows(30)], [begin, 'Proc-Type: 4,ENCRYPTED', '', ...rows(24)], ['Private-Lines: 14', ...rows(32)],
    // folded narrower than a run and printed by a search, by a log, as a list
    [begin, ...rows(32), end].map((line, i) => `certs/a.pem:${i + 8}:${line}`), [begin, ...rows(32), end].map((line, i) => `${hex(8)} (${who[i % 5]!.padEnd(8).slice(0, 8)} ${String(i + 1).padStart(2)}) ${line}`),
    [begin, ...rows(30), end].map(line => `<line>${line}</line>`), [begin, ...rows(24), end].map(line => `    "${line}",`),
  ]
  for (const lines of blocks) {
    const shown = coverTokens(`a\n${lines.join('\n')}\n`)
    // No piece of twelve characters of the key is left, but for a last line that has none.
    for (let at = 0; at + 12 <= 388; at += 4) expect([shown, shown.includes(key.slice(at, at + 12)) && !key.slice(0, 20).includes(key.slice(at, at + 12))]).toEqual([shown, false])
    expect(shown.startsWith('a\n')).toBe(true)
  }
})

test('a key block is covered in each way it is written down', () => {
  const [begin, end] = [fence('BEGIN', 'RSA PRIVATE KEY'), fence('END', 'RSA PRIVATE KEY')]
  const lines = [x(64), x(64), x(30) + '==']
  const blocks = [
    // with what OpenSSL and PGP write above the key, and PGP's checksum below it
    [begin, 'Proc-Type: 4,ENCRYPTED', 'DEK-Info: AES-256-CBC,' + hex(32).toUpperCase(), '', ...lines, end].join('\n'),
    [fence('BEGIN', 'PGP PRIVATE KEY BLOCK'), 'Version: GnuPG v2', 'Comment: made for a test', '', ...lines, '=' + x(4), fence('END', 'PGP PRIVATE KEY BLOCK')].join('\n'),
    // from Windows, in one variable with blanks for line breaks, and with no breaks at all
    [begin, ...lines, end].join('\r\n'),
    [begin, ...lines, end].join(' '),
    begin + lines.join('') + end,
    // as a diff adds or removes it, as a mail quotes it, as a read numbers it, as YAML sets it in
    [begin, ...lines, end].map(line => `+${line}`).join('\n').slice(1),
    [begin, ...lines, end].map(line => `-${line}`).join('\n').slice(1),
    [begin, ...lines, end].map(line => `> ${line}`).join('\n').slice(2),
    [begin, ...lines, end].map((line, i) => `    ${i + 7}→${line}`).join('\n').trimStart().slice(2),
    [begin, ...lines, end].join('\n      '),
  ]
  for (const block of blocks) expect(coverTokens(`key: ${block}\nnext: line`)).toBe('key: …\nnext: line')
  // Set after a name, in a file that a search prints with its numbers: the lines below have what the first has before the name.
  expect(coverTokens(['KEY = """' + begin, ...lines, end + '"""', 'next'].map((line, i) => `a.py:${i + 12}:${line}`).join('\n'))).toBe('a.py:12:KEY = """…"""\na.py:17:next')
  // Between its first line and its END line, a line may be as short as a made-up key has it.
  expect(coverTokens(`line 1\n${begin}\nMIIEow\nabcdef\n${end}\nline 6\n`)).toBe('line 1\n…\nline 6\n')
  expect(coverTokens(JSON.stringify({ key: `${begin}\nMIIEow\nab==\n${end}\n` }))).toBe('{"key":"…\\n"}')
  // A made-up key of one letter is a key all the same: other areas' tests and AGENTS.md make them so.
  for (const token of ['ghp' + '_' + 'x'.repeat(36), 'github' + '_pat_' + 'y'.repeat(82), 'pypi' + '-' + 'z'.repeat(60), 'xoxb' + '-' + 'x'.repeat(24), 'tvly' + '-' + 'x'.repeat(32)]) expect(coverTokens(`a ${token} b`)).toBe('a … b')
})

// How a tool or a language prints a line of a file: what stands before it and after it.
const PRINTED: [form: string, before: (i: number) => string, after?: string][] = [
  ['grep -n', i => `certs/server.pem:${i + 9}:`],
  ['rg -C', i => `${i + 9}-`],
  ['grep -A', i => (i ? `certs/server.pem-${i + 9}-` : 'certs/server.pem:9:')],
  ['docker logs -t', i => `2026-12-24T03:20:0${i}.123456789Z `],
  ['docker compose logs', () => 'api-1  | '],
  ['a logger', () => 'INFO:root:'],
  ['git blame', i => `^1a2b3c4 (Jane Doe 2026-12-24 03:20:01 +0100 ${i + 9}) `],
  ['a comment', () => ' * '],
  ['a table', () => '| ', ' |'],
  ['cat -A', () => '', '$'],
  ['strings added up', () => "  '", "\\n' +"],
  ['a list', () => '    "', '",'],
  ['a mail quoted three times', () => '> > > '],
  ['a log of JSON', () => `{"level":"info","service":"api","trace":"${hex(32)}","msg":"`, '"}'],
]

test('a key block is covered whatever stands before its lines and after them', () => {
  const [begin, end] = [fence('BEGIN', 'EC PRIVATE KEY'), fence('END', 'EC PRIVATE KEY')]
  const body = [x(64), 'Q7' + x(62), x(30) + '==']
  for (const [form, before, after = ''] of PRINTED) {
    const printed = (lines: string[]) => lines.map((line, i) => before(i) + line + after).join('\n')
    const [first, last] = [before(0), (n: number) => `\n${before(n)}other text`]
    expect([form, coverTokens(printed([begin, ...body, end]) + last(5))]).toEqual([form, `${first}…${after}${last(5)}`])
    // Cut short, it is covered to its last line, which is a short one.
    expect([form, coverTokens(printed([begin, ...body]) + last(4))]).toEqual([form, `${first}…${after}${last(4)}`])
    // With Windows' line ends, and a blank line after each.
    expect([form, coverTokens(printed([begin, ...body]).replaceAll('\n', '\r\n\r\n'))]).toEqual([form, `${first}…${after}`])
    // And from its last lines alone, half a key is enough to work out the rest.
    expect([form, coverTokens(printed([...body, end]) + last(4))]).toEqual([form, `${first}…${after}${last(4)}`])
  }
  // Where the lines are not printed alike (another commit and name before each, an id, a comment after each), the long
  // lines are covered one by one, and the short last one with them: it stands where they stand. All else stays.
  const names = ['Jane Doe   ', 'Bo Li      ', 'Ann-Marie Q', 'x          ', 'Malek B    ']
  const ids = ['k3Jd9a', 'Zq81Lm', 'b7Yt2x', 'Pw40Ne', 'h5Rc6u']
  const unlike: [form: string, print: (line: string, i: number) => string][] = [
    ['git blame', (line, i) => `${hex(16).slice(i, i + 8)} (${names[i % 5]} 2026-12-2${i} 03:20:01 +0100 ${i + 1}) ${line}`],
    ['a log of JSON with an id', (line, i) => `{"level":"info","id":"${ids[i]}","msg":"${line}"}`],
    ['Docker\'s own log', (line, i) => JSON.stringify({ log: line + '\n', stream: i % 2 ? 'stderr' : 'stdout', time: `2026-12-24T03:20:0${i}.1234Z` })],
    ['strings added up, a comment after each', (line, i) => `  '${line}\\n' + // ${['first', 'second', 'third', 'fourth', 'fifth'][i]}`],
    ['a column that changes', (line, i) => `${i % 2 ? 'stderr' : 'stdout'}\t${line}`],
  ]
  for (const [form, print] of unlike) {
    for (const last of [body[2]!, x(30), 'k9' + x(20)]) {
      const lines = [begin, body[0]!, body[1]!, last, end]
      const [bare, shown] = [lines.map((line, i) => print('', i)), coverTokens(lines.map(print).join('\n') + '\nother text')]
      const hidden = [begin, '…', '…', '…', end].map((line, i) => print(line, i)).join('\n') + '\nother text'
      expect([form, shown]).toEqual([form, hidden])
      expect(bare.length).toBe(5)
    }
    // PGP's checksum below the short line is covered too, and a word there that is one is not.
    const armored = (below: string[]) => coverTokens([begin, body[0]!, body[1]!, ...below, end].map(print).join('\n'))
    expect([form, armored([body[2]!, '=' + x(4)])]).toEqual([form, [begin, '…', '…', '…', '…', end].map(print).join('\n')])
    expect([form, armored(['deploy'])]).toEqual([form, [begin, '…', '…', 'deploy', end].map(print).join('\n')])
  }
  // Only the lines right below the last long one are looked at: further down, a word at that place is something else.
  {
    const print = unlike[0]![1]
    const lines = [begin, body[0]!, 'see', 'the', 'notes', 'k9' + x(20), end]
    expect(coverTokens(lines.map(print).join('\n'))).toBe(lines.map((line, i) => print(i === 1 ? '…' : line, i)).join('\n'))
  }
  // A word in another place of its line than the key's lines have theirs is no line of the key.
  expect(coverTokens(`${begin}\n  ${body[0]}\nnote k9${x(20)}\n${end}`)).toBe(`…\nnote k9${x(20)}\n${end}`)
  // PGP's own lines may hold a sentence, and ssh.com's fences have four dashes and blanks.
  const pgp = [fence('BEGIN', 'PGP PRIVATE KEY BLOCK'), 'Version: GnuPG v2', 'Comment: for more info see the site', '', ...body]
  expect(coverTokens(pgp.map((line, i) => `key.asc:${i + 1}:${line}`).join('\n'))).toBe('key.asc:1:…')
  const label = 'SSH2 ENCRYPTED PRIVATE KEY'
  expect(coverTokens(['a', `---- BEGIN ${label} ----`, 'Comment: "me"', ...body, `---- END ${label} ----`, 'b'].join('\n'))).toBe('a\n…\nb')
  const putty = ['Public-Lines: 1', 'AAAAB3', 'Private-Lines: 3', ...body, 'Private-MAC: ' + hex(64), 'b']
  expect(coverTokens(putty.map((line, i) => `key.ppk:${i + 8}:${line}`).join('\n'))).toBe('key.ppk:8:Public-Lines: 1\nkey.ppk:9:AAAAB3\nkey.ppk:10:…\nkey.ppk:15:b')
})

test('a key whose lines are not printed alike is covered line by line, the short last one too', () => {
  const [begin, end] = [fence('BEGIN', 'PRIVATE KEY'), fence('END', 'PRIVATE KEY')]
  const body = [x(64), 'Q7' + x(62), 'k4' + x(28) + '==']
  const names = ['Jane Doe', 'Bo Li   ', 'Ann-Mari', 'x       ', 'Bo Li   ']
  const apart: [form: string, print: (line: string, i: number) => string][] = [
    ['blamed on others', (line, i) => `${hex(8)} (${names[i]} 2026-12-2${i} 03:20:01 +0100 ${i + 1}) ${line}`],
    ['a container\'s log in JSON', (line, i) => JSON.stringify({ log: `${line}\n`, stream: 'stdout', time: `2026-12-24T03:20:0${i}.1234Z` })],
    ['a log in JSON with ids', (line, i) => JSON.stringify({ level: 'info', id: `r${i}${x(4)}${'abcde'[i]}`, msg: line })],
    ['a comment after each', (line, i) => `  '${line}\\n' + // line ${i}`],
    ['an element for each', line => `<line>${line}</line>`],
    ['a word that changes', (line, i) => `${['stdout', 'stderr'][i % 2]}\t${line}`],
  ]
  for (const [form, print] of apart) {
    const printed = [begin, ...body, end].map(print).join('\n')
    // What stands around the lines stays, and nothing of the key does.
    expect([form, coverTokens(printed)]).toEqual([form, body.reduce((text, line) => text.replace(line, '…'), printed)])
    // From its last lines alone, and cut short.
    expect([form, body.some(line => coverTokens([...body, end].map(print).join('\n')).includes(line))]).toEqual([form, false])
    expect([form, body.some(line => coverTokens([begin, ...body].map(print).join('\n')).includes(line))]).toEqual([form, false])
  }
  // Folded so narrow that no line is a run, with a file's name and a number before each.
  const narrow = [begin, ...body.join('').match(/.{1,32}/g)!, end].map((line, i) => `a.pem:${i + 1}:${line}`)
  expect(coverTokens(narrow.join('\n'))).toBe('a.pem:1:…')
  // A line below the last run that only looks like one of the key's: a word, or something at another place.
  const code = [`const a = '${begin}'`, `const h = '${x(44)}'`]
  for (const below of ["run('git push')", "const h = 'deploy'", 'const other = shortName1', `      id: k4${x(6)}`]) {
    expect(coverTokens([...code, below, `const z = '${end}'`].join('\n'))).toBe([code[0], "const h = '…'", below, `const z = '${end}'`].join('\n'))
  }
})

test('what stands near a key block, or near the name of one, stays', () => {
  const [begin, end] = [fence('BEGIN', 'PRIVATE KEY'), fence('END', 'PRIVATE KEY')]
  const sum = '4b1c9e7d2a6f0e8b'.repeat(4)
  const [path, commit] = ['/Users/jane/src/app2/tests/fixtures/keys/README', sum.slice(0, 40)]
  const stays = [
    // A search for keys finds names of files, commits and sums, none of them a key's line.
    `${path}:12:${begin}\n${path}:40:${end}\n${path}:41:${begin}\n`,
    `const PEM = '${begin}'\nconst SUMS = ['${commit}', '${sum}', '${sum.toUpperCase()}']\n`,
    `${begin}\nparsePkcs8PrivateKeyV2(pem)\n`,
    `const PEM = '${begin}'\nconst nameOfAFunctionThatIsLongerThanFortyLetters = 1\n`,
    // A page that names the first line, and much later shows something in base64.
    `It starts with ${begin}\n${'.'.repeat(700)}\n${x(80)}\n`,
    `${x(80)}\n${'.'.repeat(700)}\n${end}\n`,
    `${begin} ${'.'.repeat(2100)} ${x(64)} ${'.'.repeat(700)} ${end}\n`,
    // Another block: a certificate is public.
    `${fence('BEGIN', 'CERTIFICATE')}\n${x(64)}\n${x(20)}\n${fence('END', 'CERTIFICATE')}\n`,
    `${begin}\n${fence('BEGIN', 'CERTIFICATE')}\n${x(64)}\n${fence('END', 'CERTIFICATE')}\n${end}\n`,
  ]
  for (const text of stays) expect(coverTokens(text)).toBe(text)
  // Names in a frame between the two lines are no narrow key, and neither are words of which only some stand in it.
  for (const lines of [[begin, 'main', 'deploy', 'production', end], [begin, 'handleDeployToHosting', 'readTheProjectRecord', end]]) {
    const framed = lines.map((line, i) => `notes.md:${i + 1}:${line}`).join('\n')
    expect(coverTokens(framed)).toBe(framed)
  }
  const mixed = [`a.md:1:${begin}`, `a.md:2:${x(30)}`, 'and now run the deploy', `a.md:4:${end}`].join('\n')
  expect(coverTokens(mixed)).toBe(mixed)
  const said = [`a.md:1:${begin}`, `a.md:2:${x(30)} is how a line looks`, `a.md:3:${end}`].join('\n')
  expect(coverTokens(said)).toBe(said)
  // Between a first line and its END line, a run that reads like chance is covered by itself where the
  // rest is not printed as a key is. What stands around it stays: it may be all that a command does.
  const far = [`a ${begin} ${'.'.repeat(1900)} `, ` ${'and a few words '.repeat(100)} ${end} b`]
  expect(coverTokens(far.join(x(64)))).toBe(far.join('…'))
  // One key cut short right above another of another kind: what follows both is as it was.
  const [putty, token] = [['Private-Lines: 1', x(64), 'Private-MAC: ' + hex(40)].join('\n'), 'ghp' + '_' + x(36)]
  expect(coverTokens(`a\n${begin}\n${x(64)}\n${putty}\nbetween ${token} and the end`)).toBe('a\n……\nbetween … and the end')
  // Two keys are two, and a word below one that was cut short is no part of it.
  const two = [begin, x(64), end, 'between', begin, x(64), 'done', 'next'].map((line, i) => `a.pem:${i + 1}:${line}`)
  expect(coverTokens(two.join('\n'))).toBe('a.pem:1:…\na.pem:4:between\na.pem:5:…\na.pem:7:done\na.pem:8:next')
  expect(coverTokens(`${two.slice(4, 6).join('\n')}\nb.txt:1:v2x9\n`)).toBe('a.pem:5:…\nb.txt:1:v2x9\n')
})

test('a key of any length is covered, in every form', { timeoutMs: 60_000 }, () => {
  // A megabyte in one form, where a pattern would give up without a word; in the others enough to lose the count of lines.
  const linesOf = (length: number) => [fence('BEGIN', 'PRIVATE KEY'), ...Array.from({ length }, (_, i) => `${i}q${x(60)}`.slice(0, 64)), fence('END', 'PRIVATE KEY')]
  for (const [at, [form, before, after = '']] of PRINTED.entries()) {
    const lines = linesOf(at === 0 ? 16_000 : 1_200)
    for (const block of [lines, lines.slice(0, -1), lines.slice(1)]) expect([form, coverTokens(block.map((line, i) => before(i) + line + after).join('\n')).length < 200]).toEqual([form, true])
  }
})

test('a key folded over several lines is covered to its last line', { timeoutMs: 30_000 }, () => {
  const fold = (text: string, width: number, indent = '') => (text.match(new RegExp(`.{1,${width}}`, 'g')) ?? []).join(`\n${indent}`)
  const long: [kind: string, token: string][] = [
    ['JSON web token', ['eyJ' + x(120), 'eyJ' + x(400), x(342)].join('.')],
    ['API key', 'sk' + '-proj-' + x(156)],
    ['Anthropic key', 'sk' + '-ant-api03-' + x(95)],
    ['PyPI token', 'pypi' + '-AgEIcHlwaS5vcmc' + x(150)],
    ['Google token', 'ya29' + '.a0' + x(160)],
    ['Google refresh token', '1/' + '/0' + x(100)],
    ['GitHub token', 'github' + '_pat_' + x(22) + '_' + x(59)],
    ['Stripe or Clerk key', 'sk' + '_live_' + x(99)],
  ]
  for (const [kind, token] of long) {
    // By `fold` or a mail program, with a word before it, and as YAML folds a scalar.
    for (const width of [64, 76, 80, 120]) {
      expect([kind, width, coverTokens(`${fold(token, width)}\nnext line`, k => `[${k}]`)]).toEqual([kind, width, `[${kind}]\nnext line`])
      expect([kind, width, coverTokens(`${fold(`Bearer ${token}`, width)}\n`, k => `[${k}]`)]).toEqual([kind, width, `Bearer [${kind}]\n`])
    }
    expect([kind, coverTokens(`key: >-\n  ${fold(token, 60, '  ')}\nnext: line`, k => `[${k}]`)]).toEqual([kind, `key: >-\n  [${kind}]\nnext: line`])
    expect([kind, coverTokens(fold(token, 64).replace(/\n/g, '\r\n'), k => `[${k}]`)]).toEqual([kind, `[${kind}]`])
  }
  // Whatever stands around the lines: a diff's sign, a mail's quote and its `=`, the shell's backslash, a blank,
  // a break as JSON writes it (once and twice), strings added up. And on a narrow screen.
  const set: [form: string, start: string, between: string, end: string, width?: number][] = [
    ['added in a diff', '+', '\n+', '\n context'],
    ['removed in a diff', '-', '\n-', '\n context'],
    ['quoted in a mail', '> ', '\n> ', '\n> thanks'],
    ['quoted twice', '> > ', '\n> > ', '\n> > thanks'],
    ['continued in the shell', 'export T=', '\\\n', '\nnext'],
    ['a blank at each end', '', ' \n', '\nnext line'],
    ['quoted-printable', '', '=\n', '\nnext line'],
    ['written breaks', '{"t":"', '\\n', '","next":1}'],
    ['written breaks, twice', '{"a":"{\\"t\\":\\"', '\\\\n', '\\"}"}'],
    ['strings added up', "const t = '", "' +\n  '", "';\n"],
    ['strings in a list', '  "', '",\n  "', '",\n]'],
    ['48 wide', 'token:\n', '\n', '\nnext line', 48],
    ['40 wide', '', '\n', '\nnext line', 40],
  ]
  for (const [kind, token] of long) {
    for (const [form, start, between, end, width = 64] of set) {
      // The list's quotes and commas stay, as nothing says the strings are one.
      if (form === 'strings in a list') continue
      expect([kind, form, coverTokens(start + fold(token, width).split('\n').join(between) + end, k => `[${k}]`)]).toEqual([kind, form, `${start}[${kind}]${end}`])
    }
  }
  // At the end of a megabyte of other lines, as anywhere.
  const much = `${x(63)}.\n+ a line of a diff\n`.repeat(12_000)
  expect(coverTokens(`${much}+${fold(long[0]![1], 64).split('\n').join('\n+')}\n`)).toBe(`${much}+…\n`)
  // A key's own line may begin with a sign: it is one only where the line above has it too.
  const signed = 'sk' + '-proj-' + x(56) + '-' + x(63) + '-' + x(63) + x(64) + '-' + x(30)
  expect(coverTokens(`${fold(signed, 64)}\nnext`)).toBe('…\nnext')
  expect(coverTokens(`${fold('tskey' + '-auth-' + x(29) + '-' + x(39), 40)}\nnext`, k => `[${k}]`)).toBe('[Tailscale key]\nnext')
  // Lines of one width that are sums, one below the other, stay, at 40 as at 64.
  const sums = [hex(40), hex(40), hex(40), `${hex(40)}  a.txt`, hex(40)].join('\n')
  expect(coverTokens(sums)).toBe(sums)
  // What stands below a key that ends its line is no part of it: a word, a name with its value, a line of prose.
  const token = 'sk' + '-proj-' + x(70)
  for (const below of ['done', 'fi', 'README', `NEXT_PUBLIC_FIREBASE_API_KEY=${'AIza' + x(35)}`, 'and then more words', '}']) expect(coverTokens(`${token}\n${below}\n`)).toBe(`…\n${below}\n`)
  // Lines of one width that hold no key stay as they are.
  const lines = [hex(64), hex(64), hex(64), x(76), x(76), x(12)].join('\n')
  expect(coverTokens(lines)).toBe(lines)
})

test("a connection string's key is covered, and the rest of it stays", () => {
  const host = 'DefaultEndpointsProtocol=https;AccountName=shop'
  expect(coverTokens(`${host};AccountKey=${x(86)}==;EndpointSuffix=core.windows.net`)).toBe(`${host};AccountKey=…;EndpointSuffix=core.windows.net`)
  expect(coverTokens(`Endpoint=sb://shop.servicebus.windows.net/;SharedAccessKeyName=Root;SharedAccessKey=${x(43)}=`)).toBe('Endpoint=sb://shop.servicebus.windows.net/;SharedAccessKeyName=Root;SharedAccessKey=…')
  expect(coverTokens(`Endpoint=https://shop.service.signalr.net;AccessKey=${x(43)}=;Version=1.0;`)).toBe('Endpoint=https://shop.service.signalr.net;AccessKey=…;Version=1.0;')
  expect(coverTokens(`endpoint=https://shop.communication.azure.com/;accesskey=${x(86)}==`)).toBe('endpoint=https://shop.communication.azure.com/;accesskey=…')
})

test('what only looks like a credential is left alone', () => {
  const plainText = [
    // Public by design: web keys, publishable keys, and the ids that stand beside a secret.
    'apiKey: "AIza' + x(35) + '"',
    `pk_live_${x(24)} pk_test_${x(40)} sb_publishable_${x(30)} phc_${x(43)} pk-lf-${uuid} mob-${uuid}`,
    `pk.eyJ1Ijoi${x(60)}.${x(22)} NRJS-${hex(19)} pubkey-${hex(32)} sq0idp-${x(22)}`,
    `https://${hex(32)}@o123456.ingest.us.sentry.io/4501234567890123 123456789012-${hex(32)}.apps.googleusercontent.com`,
    `age1${caps(58).toLowerCase()} mdb_sa_id_${hex(24)} AC${hex(32)} GOOG1E${caps(55)}`,
    keyBlock('PUBLIC KEY'),
    keyBlock('CERTIFICATE'),
    keyBlock('PGP PUBLIC KEY BLOCK'),
    // A certificate and a public key in base64.
    'client-certificate-data: ' + 'LS0tLS1' + 'CRUdJTi' + 'BDRVJUSUZJQ0FURS0tLS0tCk' + x(400),
    'LS0tLS1' + 'CRUdJTi' + 'BQVUJMSUMgS0VZLS0tLS0K' + x(200),
    'Public-Lines: 2\n' + x(64) + '\n' + x(40),
    // Hashes, ids and data.
    '3b18e512dba79e4c8300dd08aeb37f8e728b8dad 2f4a8b6c-1d3e-4f5a-8b7c-9d0e1f2a3b4c',
    `integrity sha512-${x(86)}== image@sha256:${hex(64)} data:image/png;base64,${x(400)}==`,
    `cache-key-${hex(32)} node-modules-key-${hex(32)} my-secret-${x(44)} abc-fc-${hex(32)}`,
    // Names that start as a key does.
    'sk-learn-contrib-imbalanced-learn task-runner-for-long-names sk-1234-fix-login-redirect-v2 origin/sk-9876-add-billing-webhooks',
    'npm_config_registry npm_lifecycle_event hf_hub_download gsk_model napi_create_external_arraybuffer re_compiled_pattern_for_every_line',
    'src/ghp_helpers.ts AKIAlike xoxo-gossip secret_manager_client_from_credentials rnd_generateSomethingLongFromSeed bkps_older_than_thirty_days_are_deleted',
    'dp.st.dev pplx-7b-online patterns.example.com tr_dev_environment key-value-store Private-Lines: 8 is a header of PuTTY files',
    '1//2 1//0 total1//items_per_page AQ.define sdk-for-javascript-v3 secret-santa-list hvs.example.com 12345678:AAPL',
    // A long name is words in small letters joined by underscores or hyphens, to its end. A key is not.
    'ghp_token_environment_variable_name ghs_server_to_server_token_environment ghu_user_to_server_token_environment_x github_pat_environment_variable_name',
    'xapp-install-directory xoxo-with-love-from xoxb-placeholder-token xoxd-cookie-of-the-browser pypi-simple-index-mirror-with-cache-and-upstream-proxy tvly-search-results-page-two-next',
    'git checkout sk-2026-Q4-Migrate-Auth-To-Clerk .sk-loader-3d-rotate-180deg-x2 { } sk-chase-dot-1 sk-wave-rect-12345 sk-ABC-123-Fix-Login-V2',
    // One character short of the least its shape asks for, and in the wrong case.
    `npg_${x(9)} vcp_${x(23)} pcsk_${x(19)} pypi-${x(39)} gsk_${x(29)} hf_${x(29)} napi_${x(49)} sk-ant-${x(15)} ghp_${x(19)} npm_${x(35)} akia${'abcdefgh23456723'} vcr_cassettes`,
  ].join('\n')
  for (const line of plainText.split('\n')) expect(coverTokens(line)).toBe(line)
  expect(coverTokens(plainText)).toBe(plainText)
})

test("a bot's token is covered in the address it is used in", () => {
  expect(coverTokens(`curl https://api.telegram.org/bot1234567890${':AA' + x(33)}/getMe`)).toBe('curl https://api.telegram.org/bot…/getMe')
  expect(coverTokens(`https://api.telegram.org/file/bot12345678${':AA' + x(32)}/photo.jpg`)).toBe('https://api.telegram.org/file/bot…/photo.jpg')
})

test('lines of plain words are not joined, though the first ends on the start of a key', () => {
  // From 40 columns on a line is taken for a part of a longer word only if its end reads like chance.
  const [first, second] = ['see docs/notes-on-tokens-that-start-with-' + 'ghp' + '_', 'abcdefghijklmnopqrstuvwxyz'.repeat(2).slice(0, 45)]
  expect([first.length, second.length]).toEqual([45, 45])
  const text = `${first}\n${second}\n`
  expect(coverTokens(text)).toBe(text)
  // One line, it is a token; and where the end does read like chance, two lines are one too.
  expect(coverTokens(`${first}${second}\n`)).toBe('see docs/notes-on-tokens-that-start-with-…\n')
  const chance = 'see the notes for token: ' + 'ghp' + '_' + x(16)
  expect([chance.length, coverTokens(`${chance}\n${x(45)}\n`)]).toEqual([45, 'see the notes for token: …\n'])
})

test('a key block cut short is covered to its end', () => {
  expect(coverTokens(JSON.stringify({ key: [fence('BEGIN', 'EC PRIVATE KEY'), x(64), 'rest'].join('\n'), next: 1 }))).toBe('{"key":"…","next":1}')
  expect(coverTokens(['log', fence('BEGIN', 'EC PRIVATE KEY'), x(64), x(20)].join('\n'))).toBe('log\n…')
  expect(coverTokens(['log', 'Private-Lines: 3', x(64), x(20)].join('\n'))).toBe('log\n…')
})

test('a wrapped key is covered to its last line, however the lines are set, and no further', () => {
  const lines = [PEM64[1]! + x(40), x(64), x(12) + '=']
  expect(coverTokens(`data:\n${lines.join('\n')}\nnext: line`)).toBe('data:\n…\nnext: line')
  // Indented as in a Kubernetes file, with the line numbers a read puts in front, and as JSON holds it.
  expect(coverTokens(`  tls.key: |\n    ${lines.join('\n    ')}\n  tls.crt: |`)).toBe('  tls.key: |\n    …\n  tls.crt: |')
  expect(coverTokens(lines.map((line, i) => `    ${i + 9}→    ${line}`).join('\n') + '\n    12→kind: Secret')).toBe('    9→    …\n    12→kind: Secret')
  expect(coverTokens(JSON.stringify({ key: lines.join('\n') + '\n', next: 'line' }))).toBe('{"key":"…\\n","next":"line"}')
  expect(coverTokens(`${lines.slice(0, 2).join('\r\n')}\r\nword of its own`)).toBe('…\r\nword of its own')
  // A short last line with no `=` counts where it stands alone: before a line break, a quote, or the end.
  const bare = [...lines.slice(0, 2), x(12)]
  for (const after of ['\nnext: line', '"', "' next", '\\n"', '  \n', '']) expect(coverTokens(bare.join('\n') + after)).toBe(`…${after}`)
  expect(coverTokens(`"${bare.join('\\r\\n')}\\r\\n"`)).toBe('"…\\r\\n"')
  // One long line is all of it, and the word below is not.
  expect(coverTokens(`client-key-data: ${PEM64[1]! + x(300)}\ntoken`)).toBe('client-key-data: …\ntoken')
})

test('a credential joined to words by a hyphen or an underscore is covered, and the words stay', () => {
  const key = 'sk' + '-proj-' + x(48)
  expect(coverTokens(`my-${key} and --token-${jwt} or jwt_${jwt}`)).toBe('my-… and --token-… or jwt_…')
  // Where the run itself starts like one, all of it is covered.
  expect(coverTokens(`sk-learn-${key} eyJ-${jwt}`)).toBe('… …')
})

test('a credential with something unseen inside is covered whole, and nothing else changes', { timeoutMs: 30_000 }, () => {
  const token = 'ghp' + '_' + x(36)
  const unseen = ['\u200b', '\u200d', '\u00ad', '\u2060', '\ufe0f', '\u202e', '\u3164', '\u{e0061}', '\u0007', '\u001b[31m', '\u001b[01;31m\u001b[K', '\u001b[m\u001b[K', '\u001b]8;;https://x.y\u0007', '\u001b]8;;\u001b\\', '\u001b(B\u001b[m', '\u001b7', '\u009b31m', '\u009d8;;https://x.y\u009c', '\u001bPq\u001b\\']
  for (const gap of unseen) {
    for (let cut = 1; cut < token.length; cut++) expect([gap, cut, coverTokens(`a ${token.slice(0, cut)}${gap}${token.slice(cut)} b`)]).toEqual([gap, cut, 'a … b'])
    expect([gap, coverTokens(`${gap}a${gap} ${gap}${[...token].join(gap)}${gap} b${gap}`)]).toEqual([gap, `${gap}a${gap} ${gap}…${gap} b${gap}`])
  }
  // Colors around a key stay, and so do an emoji's joiner and what Persian writes between its letters.
  expect(coverTokens(`\u001b[1mkey\u001b[0m\t${token.slice(0, 9)}\u200b${token.slice(9)}\nnext`)).toBe('\u001b[1mkey\u001b[0m\t…\nnext')
  for (const text of ['👩\u200d💻 at work ❤\ufe0f', '\u001b[32mok\u001b[0m 12 passed', 'می\u200cخواهم', `\u001b[1m${'gh' + 'p_'}\u001b[0m`]) expect(coverTokens(text)).toBe(text)
  expect(coverTokens(`👩\u200d💻 ${token} 👩\u200d💻`)).toBe('👩\u200d💻 … 👩\u200d💻')
  // An escape that never ends hides nothing after it: a drawing shows all of that.
  for (const open of ['\u001b]0;', '\u001bP', '\u009d', '\u0090']) expect([open, coverTokens(`${open}title ${token.slice(0, 7)}\u200b${token.slice(7)} b`)]).toEqual([open, `${open}title … b`])
  // A key that only the unseen part ends: without it, more letters follow than its shape allows.
  const aws = 'AKIA' + 'IOSFODNN7' + 'ABCDEFG'
  expect(coverTokens(`${aws}\u200bNEXT`)).not.toContain(aws)
})

test('a credential is named by its place in the text as it is', () => {
  const token = 'ghp' + '_' + x(36)
  const text = `\u001b[1mone\u001b[0m ${token} two ${token.slice(0, 6)}\u001b[31m${token.slice(6)} three`
  expect(findTokens(text).map(t => [t.kind, text.slice(t.from, t.to)])).toEqual([['GitHub token', token], ['GitHub token', `${token.slice(0, 6)}\u001b[31m${token.slice(6)}`]])
  expect(findTokens('nothing here')).toEqual([])
})

test('a credential run into the next one, or right above the end of a key, is covered whole', () => {
  const hook = 'https://hooks.slack.com/services/' + 'T' + caps(8) + '/B' + caps(8) + '/' + x(24)
  const stripe = 'rk' + '_live_' + x(24)
  const github = 'ghp' + '_' + x(36)
  for (const text of [stripe + hook, 'sk-' + 'whsec_' + x(32), github + jwt, 'sk-' + github]) expect([text, coverTokens(text).replace(/^sk-/, '')]).toEqual([text, '…'])
  expect(coverTokens(`${stripe}-${github}`)).toBe('…-…')
  // The long run in it reads like a line of the key, and what stands before the run is the credential's.
  const above = ['sk' + '_live_' + x(60), 'sk-' + 'proj-' + x(20) + '_' + x(48), github]
  for (const text of above) {
    expect(coverTokens(`a ${text}\n${fence('END', 'PRIVATE KEY')} b`)).toMatch(/^a …(\n-----END PRIVATE KEY-----)? b$/)
    expect(coverTokens(`${fence('BEGIN', 'PRIVATE KEY')}\n${text} b c`).replace(/^-----BEGIN PRIVATE KEY-----\n/, '')).toBe('… b c')
  }
})

test('what a caller excuses is left out, and excuses nothing beside it or in it', () => {
  const token = 'ghp' + '_' + x(36)
  const isExample = (_: string, hit: string) => /example|your/i.test(hit)
  const found = (text: string, isExcused = isExample) => findTokens(text, isExcused).map(t => text.slice(t.from, t.to))
  // An example is one in every reading: as it stands, in a color, after a written-out line break, folded.
  const aws = 'AKIA' + 'IOSFODNN7' + 'EXAMPLE'
  for (const text of [aws, `key = ${aws};`, `\u001b[32m${aws}\u001b[0m`, `a\\n${aws}`, `\u001b[1ma\\n${aws}`, `${'a'.repeat(30)} ${'ghp' + '_' + 'example'.repeat(4)}\n${'example1'.repeat(4)}`]) {
    expect([text, found(text)]).toEqual([text, []])
    expect([text, findTokens(text).length]).toEqual([text, 1])
  }
  // A key beside such a word is one word with it in one reading only.
  for (const text of [`${token}\u001b[0mexample`, `${token}\u200byour`, `a\\n${token}\u001b[0mexample.com`, `${'a'.repeat(30)} ${token}\nexample1.com`]) expect([text, found(text)]).toEqual([text, [token]])
  // And one inside what is excused is found by its own shape.
  const block = keyBlock('PRIVATE KEY').replace('\n', `\nComment: ${token}\n`)
  expect(found(block, () => false)).toEqual([block])
  expect(found(block, kind => kind === 'private key')).toEqual([token])
})

// A quarter of a megabyte of one shape's start. Read again from each start in
// it, `sk-` took about a minute; read once, a few hundredths of a second. The
// limit is far from both, so it holds on a busy machine too. Each start has a
// test of its own: one that fails names the start, and none comes near the
// time a test is given.
const PATIENT = { timeoutMs: 60_000 }
/**
 * Whether a run stays under the limit once in three tries. The clock on the
 * wall is all a test has, and it counts what else the machine does; work that
 * grows by the square misses the limit each time, by far.
 */
const isQuick = (limitMs: number, run: () => void) => [1, 2, 3].some(() => {
  const from = performance.now()
  run()
  return performance.now() - from < limitMs
})
const BEGIN = fence('BEGIN', 'PRIVATE KEY')
const STARTS = [
  'sk-', 'sk-a1-', 'sk-Ab1-', 'eyJ-', 'eyJabcdefgh_', 'sk-ant-', '-ghp_a', 'ghp_a-', 'glpat-a.', 'SG.a-', 'xoxb-', 'xoxb-a-', 'tskey-a-', 'tvly-a-', 'dp.st.a.', 'a-a-1|', 'M', 'AZDO', 'ABSK/', 'LS0tLS1CRUdJTi/', 'A ', 'a', '-',
  // a key block's first line, with each thing that may follow it
  '-----BEGIN A ', BEGIN, `${BEGIN}\n`, `${BEGIN} `, `${BEGIN}\nA: `, `${BEGIN}\nA: ${BEGIN}`, `${BEGIN}\n\n`, `${BEGIN}\n${x(20)}\n`, `${BEGIN}\n${x(19)}\n`, `${BEGIN}\n${x(20)} `, `${x(20)}\n`, 'Private-Lines: 1 ', 'Private-Lines: 1\n', `Private-Lines: 1\n${x(20)} `,
  // the same with something before each line, and a last line with nothing above it
  `a:${BEGIN}\na:${x(64)}\n`, `a:${BEGIN}\na:${x(39)}\n`, `${BEGIN}\nComment: `, `${BEGIN}\nab cd `, `a:${x(64)}==\n`, fence('END', 'PRIVATE KEY'), `${x(64)}\n${fence('END', 'PRIVATE KEY')}\n`, 'ab/', 'aB3/', '---- BEGIN A ',
  // characters written out, and lines that may be one word folded
  '\\', '\\\\n', '\\u00', '\\u001b[', '\\e[1', '%', '%25', '%2', '\n', ' \n', `${x(64)}\n`, `${x(64)}\n ${x(63)}\n`, `${x(64)}.\n`, `${'ghp' + '_' + x(60)}\n`, `${'eyJ' + x(61)}\n`,
  // what may stand around a folded line, and between the lines of a key block
  `+${x(64)}\n`, `> ${x(64)}=\n`, `'${x(64)}' +\n`, `${x(64)}\\n`, `${x(64)}\\\n`, `${x(64)}${' '.repeat(300)}.\n`, `${x(64)}${' '.repeat(300)}\n`,
  `a:${BEGIN}\na:${x(64)}\na:b c d\n`, `${BEGIN}\n${'+'.repeat(100)}.${x(64)}\n`, `${BEGIN}\nA: ${'b '.repeat(90)}\n${x(64)}\n`, `${BEGIN} ${x(64)} `, `${BEGIN} curl ${x(64)} ${fence('END', 'PRIVATE KEY')} `,
  // a whole block, wide and narrow, with a short line, in a frame and on one line
  `a b:${BEGIN}\nc d:${x(64)}\ne f:k9${x(20)}\ng h:${fence('END', 'PRIVATE KEY')}\n`, `a:${BEGIN}\na:${x(30)}\na:${fence('END', 'PRIVATE KEY')}\n`, `a:${BEGIN} ${x(30)} ${fence('END', 'PRIVATE KEY')} `, `a b:${BEGIN}\nc d:${x(64)}\ne f:k9${x(20)}\n`,
]
// Lines below a key's first line that a pattern could read in two ways, a diff's among them.
for (const unit of ['\n+a', '\n1\t+a', '\\n+a', '\n+/+/', '\n- a', '\n> a', '\n+ a', '\n+a=', `\n${x(20)}`, `\n+${x(64)}`]) {
  test(`nor do many lines below a key's first one, each ${JSON.stringify(unit)}`, PATIENT, () => {
    expect(isQuick(10_000, () => [40, 50_000].forEach(n => coverTokens(BEGIN + unit.repeat(n) + '\n!')))).toBe(true)
  })
}
const UNENDING = ['\u200b', '\u001b', '\u001b[', '\u001b]', '\u001b(', '\u001b[1m', '\u009b', '\u009d', '\u009da', '\u0090\u009d', '\u001b]a', `${'ghp' + '_' + x(36)}\u200b `]
const isEven = (start: string) => {
  const text = start.repeat(Math.ceil(250_000 / start.length))
  expect([start, isQuick(4000, () => coverTokens(text))]).toEqual([start, true])
}
test('nor does one line of a quarter megabyte of blanks', PATIENT, () => {
  for (const [start, end] of [[x(64), 'x'], [`${BEGIN}\n${x(64)}`, `x\n${x(64)}`], ['', `\n${x(64)}`]]) {
    expect([start, isQuick(4000, () => [' '.repeat(250_000), '\t=\\'.repeat(80_000)].forEach(middle => coverTokens(start + middle + end)))]).toEqual([start, true])
  }
})
for (const start of STARTS) test(`no text makes covering slow, a quarter megabyte of ${JSON.stringify(start.slice(0, 40))}`, PATIENT, () => isEven(start))
for (const start of STARTS) test(`nor with something unseen after each ${JSON.stringify(start.slice(0, 40))}`, PATIENT, () => isEven(`${start}\u200b`))
for (const start of UNENDING) test(`nor do escapes that never end: ${JSON.stringify(start.slice(0, 40))}`, PATIENT, () => isEven(start))
