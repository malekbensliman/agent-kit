// The redactor's later rules, each from a fault that reviews and blind cases
// found. The tables are written by hand: what goes in, and every byte that must
// come out. Every credential here is made up and put together as the test
// runs, so no file holds a string with a real one's shape.
import { expect, test } from 'claude-code/testing'

import { HIDDEN, hiddenMessage, hitsInWords, isSecretName, redactMessage, redactText } from '../hooks/gate/redact'
import { findTokens } from '../hooks/shared/secrets'

// A value nobody would take for a word, twenty characters long.
const S = 'q7' + 'Wz9LkT2vXb' + '4RmN8sJd'
const ABC = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
/** Base64 that repeats nowhere, of any length. */
const made = (n: number) => Array.from({ length: n }, (_, i) => ABC[(i * 37 + ((i * i) % 61) * 5 + (i >> 5)) % 64]).join('')
const base64 = (text: string) => {
  let out = ''
  for (let i = 0; i < text.length; i += 3) {
    const [a, b, c] = [text.charCodeAt(i), text.charCodeAt(i + 1), text.charCodeAt(i + 2)]
    out += ABC[a >> 2]! + ABC[((a & 3) << 4) | ((b || 0) >> 4)]! + (Number.isNaN(b) ? '=' : ABC[((b & 15) << 2) | ((c || 0) >> 6)]!) + (Number.isNaN(c) ? '=' : ABC[c & 63]!)
  }
  return out
}
const GH = 'ghp' + '_' + 'Ab3dEf6hIj9kLm2nOp5qRs8tUv1wXy4zAb7c'
const fence = (edge: 'BEGIN' | 'END', label: string) => `-----${edge} ${label}-----`

const mark = (what: string) => `[${what} hidden by the cockpit]`
const V = mark('value')
const P = mark('password')
/** The name the shared search gives a credential, as its list is today and as it will be. */
const kindOf = (token: string) => findTokens(token)[0]?.kind ?? 'no shape'

type Row = [text: string, out: string]
const goes = (rows: Row[]) => {
  for (const [text, out] of rows) expect(redactText(text).text, text.replaceAll(S, '<S>').slice(0, 80)).toBe(out)
}
const stays = (texts: string[]) => {
  for (const text of texts) expect(redactText(text).text, text.slice(0, 80)).toBe(text)
}

test('fault 14: a name in the plural holds secrets, and only a number under it is a count', () => {
  goes([
    [`SERVICE_TOKENS=${S},${S}x`, `SERVICE_TOKENS=${V}`],
    [`API_TOKENS="${S},${S}x"`, `API_TOKENS="${V}"`],
    [`{"refresh_tokens": "${S}", "max_tokens": 1024, "usage": {"input_tokens": 12}}`, `{"refresh_tokens": "${V}", "max_tokens": 1024, "usage": {"input_tokens": 12}}`],
    [`ACCESS_TOKENS: ${S}`, `ACCESS_TOKENS: ${V}`],
    [`MAX_BOT_TOKEN=${S}`, `MAX_BOT_TOKEN=${V}`],
    [`NUM_SECRET_KEY="${S}"`, `NUM_SECRET_KEY="${V}"`],
  ])
  stays([
    'MAX_TOKENS=4096',
    '"max_tokens": 128000',
    'input_tokens: 1532',
    'usage: input_tokens=1532, output_tokens=200',
    'TOKENS_PER_MINUTE=1000',
    'client.create(max_tokens=4096)',
    'MAX_TOKENS=8k',
    'max_tokens: int = 4096',
    'CLAUDE_CODE_MAX_OUTPUT_TOKENS=32000',
    'TOKEN_EXPIRY_SECONDS=3600',
    'MAX_API_KEYS=5',
    'tokens = text.split()',
  ])
  expect(isSecretName('SERVICE_TOKENS')).toBe(true)
})

test('fault 15: a password everybody knows is harmless on this machine only', () => {
  goes([
    ['DATABASE_URL=postgres://postgres:postgres@db.prod.acme.com:5432/app', `DATABASE_URL=postgres://postgres:${P}@db.prod.acme.com:5432/app`],
    ['postgres://root:admin@10.0.0.5/app', `postgres://root:${P}@10.0.0.5/app`],
    ['mysql://app:demo@db.acme.com/app', `mysql://app:${P}@db.acme.com/app`],
    ['GRAFANA_URL=https://admin:admin@grafana.acme.com/', `GRAFANA_URL=https://admin:${P}@grafana.acme.com/`],
  ])
  stays([
    'postgres://postgres:postgres@localhost:5432/app',
    'postgres://postgres:postgres@db:5432/app',
    'postgres://admin:admin@db.example.com/app',
    // What stands in for a password is none, wherever it points.
    'postgres://user:password@db.prod.acme.com/app',
    'postgres://app:<password>@db.acme.com/app',
    'postgres://app:$DB_PASSWORD@db.acme.com/app',
    'POSTGRES_PASSWORD=postgres',
  ])
})

test('fault 16: a value is not excused by how it looks', () => {
  goes([
    // A passphrase in words, under a variable's name in capitals.
    ['DB_PASSWORD="Correct Horse Battery"', `DB_PASSWORD="${V}"`],
    ['DB_PASSWORD: "Correct Horse Battery"', `DB_PASSWORD: "${V}"`],
    ["password = 'Velvet Harbor Lantern Quartz'", `password = '${V}'`],
    // It ends in a word, and is no placeholder: placeholders are words alone.
    ['API_TOKEN=k3j4h5-9d8f7x2-token', `API_TOKEN=${V}`],
    ['API_KEY=your-9dK2xQ7', `API_KEY=${V}`],
    // A storage key that is no path is somebody's secret key.
    [`S3_KEY=${S}${S}`, `S3_KEY=${V}`],
    [`BLOB_KEY=${made(86)}==`, `BLOB_KEY=${V}`],
    ['S3_KEY=wJalrXUtnFEMI/K7MDENG/bPxRfiCYq8Zt4Ln2Vc', `S3_KEY=${V}`],
  ])
  stays([
    // A label is one where labels are kept: JSON and YAML, under a name not in capitals.
    '  "password": "Password",',
    '  "forgot_password": "Forgot your password?",',
    '  "token_expired": "Your session has expired. Sign in again.",',
    '  "api_key": "API key",',
    'password_hint: Enter your password',
    'API_TOKEN=my-api-token',
    'API_TOKEN=your_token_here',
    'SECRET_KEY=<your key here>',
    'API_KEY=sample-api-key',
    'PASSWORD=xxxxxxxx',
    'S3_KEY=uploads/2026/report.pdf',
    'BLOB_KEY=avatars/me.png',
    'OBJECT_KEY=report-2024',
    'S3_BUCKET=kiosk-uploads',
  ])
})

test('fault 17: a value glued to something filled in is hidden with it; a reference alone stays', () => {
  goes([
    [`3\tPASSWORD=\${X:-a}${S}`, `3\tPASSWORD=${V}`],
    [`4\tAPI_TOKEN=$(printf x)${S}`, `4\tAPI_TOKEN=${V}`],
    [`export TOKEN=$(echo $(cat f))${S} && run`, `export TOKEN=${V} && run`],
    [`docker run -e PASSWORD=\${X:-a}${S} app`, `docker run -e PASSWORD=${V} app`],
  ])
  stays(['DB_PASSWORD=${DB_PASSWORD:-}', 'SESSION_SECRET=$(openssl rand -hex 32)', 'TOKEN=$(cat ~/.token) && curl -H "x" https://a.b', 'API_KEY=${A}_${B}'])
})

test("fault 17: a flag's value runs to the next space, whatever stands inside it", () => {
  goes([
    [`mysqldump --user=app --password=Ab)cd-${S} --host=db`, `mysqldump --user=app --password=${V} --host=db`],
    [`mysqladmin --password=Ab"cd"-${S} --host=db2 status`, `mysqladmin --password=${V} --host=db2 status`],
    [`job --password="two words ${S}" --x`, `job --password="${V}" --x`],
    // What closes the words around the flag is not the value's.
    [`(run --token=${S})`, `(run --token=${V})`],
    [`"args": "--user x --password=${S}",`, `"args": "--user x --password=${V}",`],
    [`['--api-key=${S}', 'x']`, `['--api-key=${V}', 'x']`],
    [`redis-cli -h cache --pass ${S} ping`, `redis-cli -h cache --pass ${V} ping`],
  ])
  stays(['"uv build && uv publish --token \\"$PYPI_TOKEN\\"",', '"cmd": "deploy --token $TOKEN",', 'tool --password=$(cat f) --token $TOKEN --password then', 'tool --token-file /run/secrets/token', 'cmd --password --verbose'])
})

test('fault 19: a value already covered and a value in ANSI-C quotes keep what is around them', () => {
  goes([
    [`api_key=SecretStr('**********') webhook_secret=SecretStr('') jwt_secret='${S}' debug=False`, `api_key=SecretStr('**********') webhook_secret=SecretStr('') jwt_secret='${V}' debug=False`],
    [`declare -x API_TOKEN=$'Tk\\t${S}'\ndeclare -x PWD="/work/app"`, `declare -x API_TOKEN=$'${V}'\ndeclare -x PWD="/work/app"`],
    [`export DB_PASSWORD=$'Tw0\\n${S}'\nexport PWD=/work/app`, `export DB_PASSWORD=$'${V}'\nexport PWD=/work/app`],
  ])
})

// Each way tool output writes a value under a secret's name.
const FORMS: Record<string, (value: string) => Row> = {
  'NAME=value': v => [`KUBECONFIG_SECRET=${v}\nLOG=info\n`, `KUBECONFIG_SECRET=${V}\nLOG=info\n`],
  'export NAME="value"': v => [`export KUBE_SECRET="${v}"\nLOG=info\n`, `export KUBE_SECRET="${V}"\nLOG=info\n`],
  'name: value': v => [`kube_secret: ${v}\nlog: info\n`, `kube_secret: ${V}\nlog: info\n`],
  'name: "value"': v => [`kube_secret: "${v}"\nlog: info\n`, `kube_secret: "${V}"\nlog: info\n`],
  '"name": "value"': v => [`{"kube_secret": "${v}", "log": "info"}\n`, `{"kube_secret": "${V}", "log": "info"}\n`],
  'JSON in a string': v => [`{"env": "{\\"kube_secret\\": \\"${v}\\"}", "log": "info"}\n`, `{"env": "{\\"kube_secret\\": \\"${V}\\"}", "log": "info"}\n`],
  "name = 'value'": v => [`const kubeSecret = '${v}'\nconst log = 'info'\n`, `const kubeSecret = '${V}'\nconst log = 'info'\n`],
  '{ name: value }': v => [`config { token: ${v} }\n`, `config { token: ${V} }\n`],
  '-e NAME=value': v => [`docker run -e KUBE_SECRET=${v} app\n`, `docker run -e KUBE_SECRET=${V} app\n`],
  '--flag=value': v => [`job --client-secret=${v} --log info\n`, `job --client-secret=${V} --log info\n`],
  '--flag value': v => [`job --client-secret ${v} --log info\n`, `job --client-secret ${V} --log info\n`],
}

test('fault 20: no value is too long to hide, in any way it is written', () => {
  for (const n of [60, 1100, 9000, 70_000]) {
    for (const [form, row] of Object.entries(FORMS)) {
      const [text, out] = row(made(n))
      expect(redactText(text).text === out, `${form} at ${n}`).toBe(true)
    }
  }
})

test('fault 21: a YAML block under a secret name is hidden to where its indentation ends', () => {
  goes([
    [`kube_secret: |\n  ${S}\n  ${S}\n\n  ${S}\nlog: info\n`, `kube_secret: |\n  ${V}\nlog: info\n`],
    [`- api_key: |-\n    ${S}\n  other: 1`, `- api_key: |-\n    ${V}\n  other: 1`],
    [`stringData:\n  password: >\n    ${S}\n    ${S}\n  user: me\n`, `stringData:\n  password: >\n    ${V}\n  user: me\n`],
    // As a file read with line numbers shows it.
    [`5\t  token: >-\n6\t    ${S}\n7\t    ${S}\n8\t  log: info\n`, `5\t  token: >-\n6\t    ${V}\n8\t  log: info\n`],
    // To the text's end, when nothing follows.
    [`client_secret: |2\n    ${S}\n    ${S}`, `client_secret: |2\n    ${V}`],
  ])
  stays([
    'password: |\n  changeme\nlog: info',
    'token: >-\n  ${{ secrets.DEPLOY_TOKEN }}\nlog: info',
    'password: |\nnext: 1',
    `description: |\n  ${S}\n  ${S}\n`,
  ])
  const long = made(70_000).replace(/(.{76})/g, '$1\n').split('\n').map(line => `  ${line}`).join('\n')
  expect(redactText(`kube_secret: |\n${long}\nlog: info\n`).text).toBe(`kube_secret: |\n  ${V}\nlog: info\n`)
})

test('fault 21: a quoted value over several lines is hidden to its quote', () => {
  const wrapped = made(5000).replace(/(.{76})/g, '$1\n')
  goes([
    [`KUBE_SECRET="${S}\n${S}\n${S}"\nLOG=info\n`, `KUBE_SECRET="${V}"\nLOG=info\n`],
    [`KUBE_SECRET="${wrapped}"\nLOG=info\n`, `KUBE_SECRET="${V}"\nLOG=info\n`],
    [`api_token: '${S}\n  ${S}'\nlog: info\n`, `api_token: '${V}'\nlog: info\n`],
    // Cut off before the quote closed: the lines of the value go, and what follows them stays.
    [`KUBE_SECRET="${S}${S}\n${S}${S}\n${S}=\nLOG=info\n`, `KUBE_SECRET="${V}\nLOG=info\n`],
  ])
  // JSON's strings end on their line: a quote left open there takes nothing below with it.
  stays([`{"a": "TOKEN=\\"${S}", "b": 1}\n"c": "x\\"y"`])
  expect(redactText(`  "password": "${S}\n  "user": "me"\n`).text).toBe(`  "password": "${V}\n  "user": "me"\n`)
})

test('fault 23: a key or a value split by a color code or an unseen character is still found', () => {
  const kind = kindOf(GH)
  goes([
    // `grep --color=always ghp_` paints the letters it found.
    [`\u001b[1;31mghp_\u001b[0m${GH.slice(4)} tail`, `\u001b[1;31m${mark(kind)} tail`],
    [`${GH.slice(0, 10)}\u200b${GH.slice(10)} tail`, `${mark(kind)} tail`],
    [`API_KEY=\u001b[32m${S}\u001b[0m\nB=1`, `API_KEY=${V}\nB=1`],
    [`DB_\u001b[1mPASSWORD\u001b[0m=${S}\nB=1`, `DB_\u001b[1mPASSWORD\u001b[0m=${V}\nB=1`],
  ])
  stays(['\u001b[32mplain\u001b[0m text', 'caf\u00e9 \u200d\u2764\ufe0f PASSWORD=changeme'])
  // The same through a row, as a tool's result reaches the model.
  const row = { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: `a\n\u001b[31mghp_\u001b[m${GH.slice(4)}\nb` }] }
  const { message, hits } = redactMessage(row)
  expect(message.content).toEqual([{ type: 'tool_result', tool_use_id: 't1', content: `a\n\u001b[31m${mark(kind)}\nb` }])
  expect(hits).toEqual([{ kind }])
})

test('fault 18: a kind is called what the shared list calls it', () => {
  for (const token of [GH, 'sk' + '-proj-' + made(48).replace(/[+/]/g, 'x'), 'sk' + '_live_' + made(24).replace(/[+/]/g, 'x'), ['eyJ' + S, 'eyJ' + S + S, S + S].join('.')]) {
    const kind = kindOf(token)
    expect(kind === 'no shape', token.slice(0, 8)).toBe(false)
    const out = redactText(`before ${token} after`)
    expect(out.text, kind).toBe(`before ${mark(kind)} after`)
    expect(out.hits).toEqual([{ kind }])
  }
})

const part = (json: string) => base64(json).replace(/=+$/, '').replaceAll('+', '-').replaceAll('/', '_')
const HEAD = { alg: 'HS256', typ: 'JWT' }
/** A JSON web token with these claims, written as an object or as the JSON itself. */
const webToken = (claims: object | string, head: object = HEAD) => [part(JSON.stringify(head)), part(typeof claims === 'string' ? claims : JSON.stringify(claims)), S + S + 'x7Q'].join('.')
const supabase = (role: string, more: object = {}) => ({ iss: 'supabase', ref: 'abcdefghijklmnopqrst', role, iat: 1700000000, exp: 2015360000, ...more })

test("fault 26: Supabase's anon key stays wherever it stands, by its own claims", () => {
  const anon = webToken(supabase('anon'))
  const local = webToken({ ...supabase('anon'), iss: 'supabase-demo' })
  stays([
    `SUPABASE_ANON_KEY=${anon}`,
    `1\tNEXT_PUBLIC_SUPABASE_ANON_KEY=${anon}`,
    `const key = "${anon}"`,
    `"supabaseAnonKey": "${anon}"`,
    `anon key: ${anon}`,
    `SUPABASE_ANON_KEY=${local}`,
    // Painted by grep, it is the same key.
    `\u001b[31meyJ\u001b[0m${anon.slice(3)}`,
  ])
})

test('fault 26: a token is not public because its name is', () => {
  const service = webToken(supabase('service_role'))
  const kind = kindOf(service)
  const hidden = mark(kind)
  goes([
    [`SUPABASE_SERVICE_ROLE_KEY=${service}`, `SUPABASE_SERVICE_ROLE_KEY=${hidden}`],
    [`NEXT_PUBLIC_SUPABASE_KEY=${service}`, `NEXT_PUBLIC_SUPABASE_KEY=${hidden}`],
    [`NEXT_PUBLIC_SUPABASE_ANON_KEY=${service}`, `NEXT_PUBLIC_SUPABASE_ANON_KEY=${hidden}`],
    [`NEXT_PUBLIC_API_JWT="${service}"`, `NEXT_PUBLIC_API_JWT="${hidden}"`],
    [`VITE_SUPABASE_KEY="${service}"`, `VITE_SUPABASE_KEY="${hidden}"`],
    [`  VITE_SESSION: ${service}`, `  VITE_SESSION: ${hidden}`],
    [`EXPO_PUBLIC_KEY: ${service}`, `EXPO_PUBLIC_KEY: ${hidden}`],
    [`REACT_APP_TOKEN=${service}`, `REACT_APP_TOKEN=${hidden}`],
    [`"publicKey": "${service}"`, `"publicKey": "${hidden}"`],
    [`anon key: ${service}`, `anon key: ${hidden}`],
    [`Authorization: Bearer ${service}`, `Authorization: Bearer ${hidden}`],
    [`MY_NEXT_PUBLIC_X=1 TOKEN=${service}`, `MY_NEXT_PUBLIC_X=1 TOKEN=${hidden}`],
  ])
  // Any other credential under a public name goes as well, and what has no shape stays: the name gives nothing away.
  goes([[`NEXT_PUBLIC_GITHUB=${GH}`, `NEXT_PUBLIC_GITHUB=${mark(kindOf(GH))}`]])
  stays([`NEXT_PUBLIC_API_KEY=${S}`, `VITE_SECRET_LABEL=${S}`])
})

test('fault 26: only a top-level role of anon, issued by Supabase, makes a token public', () => {
  const impostors: [why: string, token: string][] = [
    ['the word anon inside another claim', webToken(supabase('service_role', { note: '"role":"anon"' }))],
    ['a nested role', webToken(supabase('service_role', { app: { role: 'anon' } }))],
    ['the role twice, the last one counts', webToken('{"role":"anon","iss":"supabase","role":"service_role"}')],
    ['anon by another issuer', webToken({ iss: 'https://login.example', role: 'anon', sub: 'me@example.com' })],
    ['anon with no issuer', webToken({ role: 'anon', sub: 'me' })],
    ['an issuer that only starts like it', webToken({ iss: 'supabase-prod', role: 'anon' })],
    ['a role that starts with anon', webToken(supabase('anonymous_admin'))],
    ['roles, not role', webToken({ iss: 'supabase', roles: ['anon', 'admin'] })],
    ['a role in a list', webToken({ iss: 'supabase', role: ['anon'] })],
    ['anon only in the header', webToken(supabase('service_role'), { ...HEAD, role: 'anon', iss: 'supabase' })],
    ['a user signed in through Supabase', webToken({ iss: 'https://abcdefghijklmnopqrst.supabase.co/auth/v1', role: 'authenticated', sub: '8f1c' })],
    ['claims that are cut off', webToken('{"iss":"supabase","role":"anon"')],
    ['claims too long to be the key', webToken(supabase('anon', { pad: 'p'.repeat(3000) }))],
    ['claims that are not plain letters', webToken('{"iss":"supabase","role":"anon","n":"\u00e9"}')],
  ]
  for (const [why, token] of impostors) {
    const hidden = mark(kindOf(token))
    for (const name of ['KEY', 'NEXT_PUBLIC_KEY', 'SUPABASE_ANON_KEY']) expect(redactText(`${name}=${token}`).text, `${why}, under ${name}`).toBe(`${name}=${hidden}`)
    expect(redactText(`const key = "${token}"`).text, why).toBe(`const key = "${hidden}"`)
  }
})

// ── one search for keys: what the shared search sees, the redactor hides ──

const KEY_LINES = [fence('BEGIN', 'PRIVATE KEY'), made(64), made(64).split('').reverse().join(''), made(64).slice(7) + made(7), made(30) + '==', fence('END', 'PRIVATE KEY')]
const PK = mark('private key')
/** No line of the key is left, in any part long enough to tell. */
const hidesKey = (text: string, what: string) => {
  const out = redactText(text)
  for (const line of KEY_LINES.slice(1, 5)) expect(out.text.includes(line.slice(4, 24)), what).toBe(false)
  expect(out.hits.some(hit => hit.kind === 'private key'), what).toBe(true)
  return out.text
}

test('one search: a private key is hidden with something in front of each line', () => {
  const ways: [what: string, text: string][] = [
    ['grep -n', KEY_LINES.map((l, i) => `certs/server.pem:${i + 12}:${l}`).join('\n')],
    ['grep -H', KEY_LINES.map(l => `certs/server.pem:${l}`).join('\n')],
    // A key block is judged by its lines: a word that fillers are made of, between them, excuses nothing.
    ['a file named for an example', KEY_LINES.map(l => `examples/your.pem:${l}`).join('\n')],
    ['docker logs', KEY_LINES.map((l, i) => `2026-12-24T03:20:0${i}.123Z ${l}`).join('\n')],
    ['compose logs', KEY_LINES.map(l => `api-1  | ${l}`).join('\n')],
    ['a comment sign', KEY_LINES.map(l => `# ${l}`).join('\n')],
    ['git blame', KEY_LINES.map((l, i) => `^1a2b3c4 (Jane Doe 2026-12-24 03:20:01 +0100 ${i + 1}) ${l}`).join('\n')],
    ['strings added up', KEY_LINES.map(l => `  '${l}\\n'`).join(' +\n')],
    ['a list of lines', JSON.stringify(KEY_LINES, null, 2)],
    ['cut short, grep in front', KEY_LINES.slice(0, 4).map((l, i) => `certs/server.pem:${i + 1}:${l}`).join('\n')],
  ]
  for (const [what, text] of ways) {
    // Two words below, since one short word under a key that is cut short may be its last line.
    const out = hidesKey(`before\n${text}\nafter it`, what)
    expect(out.startsWith('before\n') && out.endsWith('\nafter it'), what).toBe(true)
  }
  expect(redactText(`before\n${KEY_LINES.map(l => `# ${l}`).join('\n')}\nafter`).text).toBe(`before\n# ${PK}\nafter`)
})

test('one search: a key after a written-out break, inside a color and folded over lines', () => {
  const kind = kindOf(GH)
  goes([
    // JSON writes a line break as two characters, and an address a blank as three.
    [`{"log":"token\\n${GH}\\nnext"}`, `{"log":"token\\n${mark(kind)}\\nnext"}`],
    [`https://x.acme.dev/?q=a%20${GH}%20b`, `https://x.acme.dev/?q=a%20${mark(kind)}%20b`],
    [`"\\u001b[32m${GH}\\u001b[0m"`, `"\\u001b[32m${mark(kind)}\\u001b[0m"`],
    [`\u001b[1;31mghp_\u001b[0m${GH.slice(4)} tail`, `\u001b[1;31m${mark(kind)} tail`],
  ])
  // `fold -w 64` on a long token: lines of one width, and a shorter one last.
  const token = webToken(supabase('service_role', { pad: made(60).replace(/[+/]/g, 'x') }))
  const folded = token.replace(/(.{64})/g, '$1\n')
  const out = redactText(`refresh with\n${folded}\ndone`)
  expect(out.text).toBe(`refresh with\n${mark(kindOf(token))}\ndone`)
  // A key block whose lines were run together by a written-out break.
  hidesKey(`{"key":"${KEY_LINES.join('\\n')}\\n"}`, 'JSON')
})

test('one search: the end of a key with no first line, down to its last short line', () => {
  goes([
    [`ok\n${made(64)}\n${made(20)}==\n${fence('END', 'RSA PRIVATE KEY')}\nnext`, `ok\n${PK}\nnext`],
    [`certs/server.pem:27:${made(64)}\ncerts/server.pem:28:${fence('END', 'PRIVATE KEY')}\n`, `certs/server.pem:27:${PK}\n`],
    // `tail -2`: one short line is all there is, and it is the key's.
    [`${made(25)}\n${fence('END', 'RSA PRIVATE KEY')}\n`, `${PK}\n`],
    [`ok\nQ8==\n${fence('END', 'PRIVATE KEY')}\n`, `ok\n${PK}\n`],
    [`\u001b[31m${made(25)}\n${fence('END', 'RSA PRIVATE KEY')}\u001b[0m\n`, `\u001b[31m${PK}\u001b[0m\n`],
  ])
  // A word above an END line is a word.
  stays([`value\n${fence('END', 'RSA PRIVATE KEY')}\n`, `done\n${fence('END', 'PRIVATE KEY')}`, `x\n${fence('END', 'PRIVATE KEY')}`])
})

test('one search: a file that only names a private key is read to its end', () => {
  const B = fence('BEGIN', 'PRIVATE KEY')
  const E = fence('END', 'PRIVATE KEY')
  const rest = 'export const port = 8080\nconst label = "the long result in the terminal"\n'.repeat(40)
  stays([
    `if (!pem.startsWith('${B}')) throw new Error('not a key')\n${rest}`,
    `Paste everything from \`${B}\` on.\n\nThen run the tests again.\n${rest}`,
    `const FENCE = /${B}[\\s\\S]*?${E}/g\n${rest}`,
    `${B}\n...\n${E}\n${rest}`,
    `It starts with ${B} and so on.\n${'Nothing here is a key, and all of it stays readable.\n'.repeat(4)}It ends with ${E}.\n${rest}`,
  ])
  // And a credential further down such a file is still found.
  expect(redactText(`check('${B}')\n${rest}TOKEN=${GH}\n`).text).toBe(`check('${B}')\n${rest}TOKEN=${mark(kindOf(GH))}\n`)
})

test('one search: a credential that touches a key is hidden whole, not only where the key reaches', () => {
  const stripe = 'sk' + '_live_' + made(48).replace(/[+/]/g, 'x')
  const openai = 'sk' + '-proj-' + made(18).replace(/[+/]/g, 'x') + '-' + made(44).replace(/[+/]/g, 'x')
  for (const token of [stripe, openai, GH + made(8).replace(/[+/]/g, 'x')]) {
    // `tail` of a file of variables: a key on the line above the end of a private key.
    const out = redactText(`API=${token}\n${made(64)}\n${fence('END', 'PRIVATE KEY')}\nnext`).text
    expect(out.startsWith('API=['), out.slice(0, 60)).toBe(true)
    expect(out.endsWith(']\nnext')).toBe(true)
    for (const piece of [token.slice(0, 12), token.slice(8, 24), token.slice(-16)]) expect(out.includes(piece), piece).toBe(false)
  }
})

test('one search: a real key is no example because of the word after it', () => {
  const kind = mark(kindOf(GH))
  goes([
    // A color's end or a sign that draws nothing, and then a word that fillers are made of: the key is whole without it.
    [`${GH}\u001b[0mexample`, `${kind}\u001b[0mexample`],
    [`token ${GH}\u200byour-thing next`, `token ${kind}\u200byour-thing next`],
    [`\u001b[31m${GH}\u001b[0mplaceholder`, `\u001b[31m${kind}\u001b[0mplaceholder`],
    // A long line that ends in a key, above a line that could go on with it.
    [`curl -sS https://api.acme.dev/v1/things -H "Accept: application/json" -H X-Token:${GH}\nexample1.com\n`, `curl -sS https://api.acme.dev/v1/things -H "Accept: application/json" -H X-Token:${kind}\nexample1.com\n`],
  ])
  // What is filler by itself stays, under a color too.
  stays([`\u001b[31mghp_${'x'.repeat(36)}\u001b[0m`, `ghp_your${'_token_here'.repeat(3)}`, `\u001b[1mxoxb-your-token-goes-here\u001b[0m`])
})

test("one search: names and values are read again without what isn't drawn", () => {
  const unseen = ['\u001b[1;32m', '\u001b[m', '\u009b31m', '\u001b]8;;https://example.com\u0007', '\u001b]0;title\u001b\\', '\u009d0;title\u009c', '\u001b(B', '\u200b', '\u00ad', '\ufeff', '\u0007', '\u2060']
  for (const u of unseen) {
    expect(redactText(`DB_${u}PASSWORD${u}=${S}\nB=1`).text, JSON.stringify(u)).toBe(`DB_${u}PASSWORD${u}=${V}\nB=1`)
  }
  // An open string escape draws what follows it, so nothing after it is skipped.
  expect(redactText(`\u001b]0;x PASS\u200bWORD=${S}\nB=1`).text).toBe(`\u001b]0;x PASS\u200bWORD=${V}\nB=1`)
})

test('weighed and taken: credentials in the other ways tools write them', () => {
  goes([
    // JSON writes a slash with a backslash.
    [`"url":"mysql:\\/\\/kiosk:${S}@db.acme.com\\/app"`, `"url":"mysql:\\/\\/kiosk:${P}@db.acme.com\\/app"`],
    // A password with an `@` in it runs to the last one before the host.
    [`postgres://app:p@ss!w0rd-${S}@db.acme.com/x`, `postgres://app:${P}@db.acme.com/x`],
    // Docker's login is a name and a password in base64.
    [`"auths": {"ghcr.io": {"auth": "${base64(`malek:${S}`)}"}}`, `"auths": {"ghcr.io": {"auth": "${V}"}}`],
    [`http.https://github.com/.extraheader=AUTHORIZATION: basic ${base64(`x-access-token:${S}`)}`, `http.https://github.com/.extraheader=AUTHORIZATION: basic ${mark('token')}`],
    // The private half of a key written as JSON.
    [`{"kty": "RSA", "n": "${S}${S}", "e": "AQAB", "d": "${S}${S}", "p": "${S}x${S}"}`, `{"kty": "RSA", "n": "${S}${S}", "e": "AQAB", "d": "${V}", "p": "${V}"}`],
    // The end of a key with no beginning.
    [`ok\n${made(64)}\n${made(20)}==\n${fence('END', 'RSA PRIVATE KEY')}\nnext`, `ok\n${mark('private key')}\nnext`],
    [`7\t${made(64)}\n8\t${fence('END', 'PRIVATE KEY')}\n`, `7\t${mark('private key')}\n`],
    // What a command line carries.
    [`+ curl -sS -u admin:${S} https://grafana.acme.dev/api`, `+ curl -sS -u admin:${P} https://grafana.acme.dev/api`],
    [`+ docker login -u kiosk -p ${S} ghcr.io`, `+ docker login -u kiosk -p ${P} ghcr.io`],
    // A variable written as two lines, and one between tags.
    [`        - name: SESSION_SECRET\n          value: ${S}\n        - name: LOG_LEVEL\n          value: info`, `        - name: SESSION_SECRET\n          value: ${V}\n        - name: LOG_LEVEL\n          value: info`],
    [`      <password>${S}</password>`, `      <password>${V}</password>`],
  ])
  stays([
    // Bytes that are no login.
    `"auth": "${base64(`\u0000\u0001\u0002binary\u00ff\u00fe${S}`)}"`,
    // `d` and `p` say nothing outside a key.
    `{"d": "${S}${S}", "p": "${S}x${S}"}`,
    'curl -u "$USER:$PASS" https://x.y',
    '<password>changeme</password>',
    `<name>${S}</name>`,
    `- name: LOG_FORMAT\n  value: ${S}`,
    `${fence('END', 'CERTIFICATE')}`,
  ])
})

// Fault 25: a limit in milliseconds turns red by itself on a busy Mac. So time is
// compared with time: a text and one four times as long. Even growth makes that
// four times, growth by the square sixteen, and ten stands between. Another
// program can only make a reading slower, so the best of each length is kept
// over up to ten rounds, the best of three in each, and one even round proves
// it; growth by the square fails all ten.
const ROUNDS = 10
/** Whether reading four times the text takes less than ten times as long. The floor keeps a reading too short to time from deciding. */
const growsEvenly = (textOf: (length: number) => string, length: number): { isEven: boolean; said: string } => {
  const [small, large] = [textOf(length), textOf(length * 4)]
  const timed = (text: string) => {
    const from = performance.now()
    redactText(text)
    return performance.now() - from
  }
  // Once unmeasured: the first reading of anything is slow, and a slow small one would make any growth look even.
  timed(small)
  const { isEven, least, most } = measured(() => timed(small), () => timed(large))
  return { isEven, said: isEven ? '' : `${least.toFixed(1)} ms for ${small.length} characters, ${most.toFixed(1)} ms for ${large.length}` }
}
/** The rule itself, over any two readings: the best of each is kept, and one round under ten times proves it. */
function measured(small: () => number, large: () => number): { isEven: boolean; least: number; most: number } {
  let [least, most] = [Infinity, Infinity]
  for (let round = 0; round < ROUNDS; round++) {
    for (let k = 0; k < 3; k++) least = Math.min(least, small())
    for (let k = 0; k < 3; k++) most = Math.min(most, large())
    if (most < Math.max(least, FLOOR) * 10) return { isEven: true, least, most }
  }
  return { isEven: false, least, most }
}
const FLOOR = 0.5
const repeated = (unit: string) => (length: number) => unit.repeat(Math.ceil(length / unit.length))

// A careless search starts again at each opening and takes the square of their
// number. Each is a test of its own.
const OPENINGS = [
  'T_KEY=\\"a" ',
  "T_KEY='a ",
  'T_KEY=a(',
  '--password=a',
  '--token "a ',
  '{T_KEY:(a ',
  '"kty": "d": ',
  `${fence('END', 'PRIVATE KEY')} `,
  `${fence('BEGIN', 'PRIVATE KEY')} `,
  `a\n${fence('END', 'PRIVATE KEY')}\n`,
  'name: A_KEY value: ',
  '<password>a',
  'curl -u a:',
  'a_key: |\n ',
  ' a_key: >\n  b_key: >\n',
  '\u001b[1mT_KEY="a',
  'sk-',
  '-eyJ',
  'eyJ.',
]
for (const opening of OPENINGS) {
  test(`openings that never close are read in even time: ${JSON.stringify(opening)}`, { timeoutMs: 60_000 }, () => {
    const { isEven, said } = growsEvenly(repeated(opening), 32_000)
    expect(isEven, said).toBe(true)
  })
}

// Fault 29: this test timed real work, and its floor made it turn with the machine's speed. The rule
// is held against readings that are counted, so that no machine's load or speed has a say.
test('the measure itself: a reading that grows by the square is told from an even one', () => {
  const reading = (steps: (n: number) => number, noise: number[]) => {
    let call = 0
    return (n: number) => () => steps(n) * (1 + (noise[call++ % noise.length] ?? 0))
  }
  // Each step a microsecond: 700 and 2,800 units, as a text and one four times as long.
  const even = reading(n => n / 1000, [0])
  const square = reading(n => (n * n) / 1_000_000, [0])
  expect(measured(even(700), even(2800)).isEven).toBe(true)
  expect(measured(square(700), square(2800)).isEven).toBe(false)
  // Another program makes single readings slower, up to twenty times here; the best of each still decides.
  const busy = [19, 0, 7, 3, 0, 12]
  expect(measured(reading(n => n / 1000, busy)(700), reading(n => n / 1000, busy)(2800)).isEven).toBe(true)
  expect(measured(reading(n => (n * n) / 1_000_000, busy)(700), reading(n => (n * n) / 1_000_000, busy)(2800)).isEven).toBe(false)
  // Under the floor a reading is too short to decide, and says "even": the texts timed above are long enough to be over it.
  expect(measured(() => 0.001, () => 0.016).isEven).toBe(true)
  expect(measured(() => FLOOR, () => FLOOR * 16).isEven).toBe(false)
})

test('a megabyte of brackets that never close is read once', { timeoutMs: 60_000 }, () => {
  // The machine's own search for a bracket is quick, so its square shows late.
  const brackets = (length: number) => `run -e X_KEY=${'$(a'.repeat(length / 6)}${'${a'.repeat(length / 6)}`
  expect(redactText(`${brackets(1_050_000)}\nB=1`).text).toBe(`run -e X_KEY=${V}\nB=1`)
  const { isEven, said } = growsEvenly(brackets, 262_500)
  expect(isEven, said).toBe(true)
})

// A pattern that repeats inside a repeat can keep the engine busy for longer than a hook is given, or
// make it give up and find nothing without saying so. Either way the output would go on unread.
for (const below of ['\n+a', '\n1\t+a', '\\n+a', '\n+aB3dE5fG7h', '\n  ']) {
  test(`short lines below a key's first line are read in even time: ${JSON.stringify(below)}`, { timeoutMs: 60_000 }, () => {
    const lines = (length: number) => fence('BEGIN', 'PRIVATE KEY') + below.repeat(Math.ceil(length / below.length))
    for (const count of [40, 50_000]) expect(redactText(`${fence('BEGIN', 'PRIVATE KEY')}${below.repeat(count)}\nTOKEN=${GH}\n`).text.endsWith(`\nTOKEN=${mark(kindOf(GH))}\n`), String(count)).toBe(true)
    const { isEven, said } = growsEvenly(lines, 40_000)
    expect(isEven, said).toBe(true)
  })
}

test('a password and a key at the end of four megabytes are still hidden', { timeoutMs: 60_000 }, () => {
  const rows = (i: number) => [`2026-12-24T03:20:${i % 60}Z info request ${i} GET /api/v1/things/${i * 31} 200 ${i % 97}ms`, `  const value${i} = await fetchThing(id, { retries: ${i % 5} }) // https://example.com/docs#x${i}`, `    {"id": ${i}, "name": "thing-${i}", "ok": true}`, `PATH=/usr/bin LOG_LEVEL=debug PORT=${3000 + (i % 100)}`][i % 4]!
  const output: string[] = []
  for (let i = 0, size = 0; size < 4 * 1024 * 1024; i++) size += output.push(rows(i)) && rows(i).length + 1
  const end = [`DB_PASSWORD=${S}`, `found ${GH} here`]
  const hidden = [`DB_PASSWORD=${V}`, `found ${mark(kindOf(GH))} here`]
  for (const [between, megabytes] of [['\n', 1], ['\n', 4], [' ', 4]] as const) {
    const body = output.slice(0, Math.ceil((output.length * megabytes) / 4)).join(between)
    const out = redactText(body + between + end.join(between) + between).text
    expect(out.length, `${megabytes} MB joined by ${JSON.stringify(between)}`).toBe(body.length + between.length * 3 + hidden[0]!.length + hidden[1]!.length)
    expect(out.endsWith(between + hidden.join(between) + between), `${megabytes} MB joined by ${JSON.stringify(between)}`).toBe(true)
  }
})

test('a value of 400,000 characters under a secret name is hidden whole', { timeoutMs: 60_000 }, () => {
  const value = made(400_000)
  for (const form of ['NAME=value', '"name": "value"', '--flag=value']) {
    const [text, out] = FORMS[form]!(value)
    expect(redactText(text).text === out, form).toBe(true)
  }
})

// ── The review of 27cdbc5: eleven findings, each with what must go and its neighbours that must stay ──

test('review 1: a removed line of a diff is hidden as an added one is', () => {
  goes([
    [`@@ -1,2 +1,2 @@\n API_URL=https://api.acme.com\n-DB_PASSWORD=${S}\n+DB_PASSWORD=${S}x\n`, `@@ -1,2 +1,2 @@\n API_URL=https://api.acme.com\n-DB_PASSWORD=${V}\n+DB_PASSWORD=${V}\n`],
    [`-DB_PASSWORD=${S}`, `-DB_PASSWORD=${V}`],
    [`-password: ${S}`, `-password: ${V}`],
    [`-DB_PASSWORD="${S}"`, `-DB_PASSWORD="${V}"`],
    [`    12\t-DB_PASSWORD=${S}`, `    12\t-DB_PASSWORD=${V}`],
    // git's word diff: the marks that close each word stay.
    [`[-DB_PASSWORD=${S}-]{+DB_PASSWORD=${S}x+}`, `[-DB_PASSWORD=${V}-]{+DB_PASSWORD=${V}+}`],
  ])
  stays([`-DB_PASSWORD_FILE=/run/secrets/db`, `-password: string`, `x --db-password-file=/run/secrets/db`, `- name: build`])
})

test('review 2: a variable written as a name and a value is hidden in JSON, in either order, and as attributes', () => {
  goes([
    [`{"name":"DB_PASSWORD","value":"${S}"}`, `{"name":"DB_PASSWORD","value":"${V}"}`],
    [`  {\n    "name": "DB_PASSWORD",\n    "value": "${S}"\n  }`, `  {\n    "name": "DB_PASSWORD",\n    "value": "${V}"\n  }`],
    [`{"value": "${S}", "name": "DB_PASSWORD"}`, `{"value": "${V}", "name": "DB_PASSWORD"}`],
    [`{"key": "API_TOKEN", "value": "${S}"}`, `{"key": "API_TOKEN", "value": "${V}"}`],
    // Inside a JSON string, where each quote has a backslash before it.
    [`"env": "{\\"name\\":\\"DB_PASSWORD\\",\\"value\\":\\"${S}\\"}"`, `"env": "{\\"name\\":\\"DB_PASSWORD\\",\\"value\\":\\"${V}\\"}"`],
    // A value that says `value` itself is found at its own place.
    [`{"value": "value${S}", "name": "DB_PASSWORD"}`, `{"value": "${V}", "name": "DB_PASSWORD"}`],
    [`        - value: ${S}\n          name: DB_PASSWORD\n`, `        - value: ${V}\n          name: DB_PASSWORD\n`],
    [`<add key="Password" value="${S}" />`, `<add key="Password" value="${V}" />`],
    [`<property name="db.password" value="${S}"/>`, `<property name="db.password" value="${V}"/>`],
  ])
  stays([
    `{"name":"LOG_LEVEL","value":"${S}"}`,
    `{"name":"DB_PASSWORD","valueFrom":{"secretKeyRef":{"name":"db","key":"password"}}}`,
    `{"name": "DB_PASSWORD_FILE", "value": "/run/secrets/db"}`,
    `{"name": "DB_PASSWORD", "value": "$DB_PASSWORD"}`,
    `        - value: 3600\n          name: TOKEN_TTL\n`,
    `<property name="timeout" value="${S}"/>`,
  ])
})

test('review 3 and fault 28: a value that reads like chance is no name in code, whatever the spacing and wherever it stands', () => {
  goes([
    [`[client]\nuser = root\npassword = ${S}\n`, `[client]\nuser = root\npassword = ${V}\n`],
    [`db.password = ${S}`, `db.password = ${V}`],
    [`secret_access_key = ${S}${S}`, `secret_access_key = ${V}`],
    [`DB_PASSWORD = ${S}`, `DB_PASSWORD = ${V}`],
    ['password = Zebra9Lagoon', `password = ${V}`],
    ['password = k3j4h5x9d8f7q2', `password = ${V}`],
    [`2026-12-25 10:00:01 INFO auth ok user=deploy password: ${S}`, `2026-12-25 10:00:01 INFO auth ok user=deploy password: ${V}`],
    [`2026-12-25 10:00:01 INFO connecting, password = ${S}`, `2026-12-25 10:00:01 INFO connecting, password = ${V}`],
    // Fault 28: after a comma the name is no call's argument when it is an environment's, or its value is chance.
    [`ran {"a": 1}, DB_PASSWORD=${S} more words`, `ran {"a": 1}, DB_PASSWORD=${V} more words`],
    [`ran {"a": 1}, DB_PASSWORD=correct-horse more words`, `ran {"a": 1}, DB_PASSWORD=${V} more words`],
    [`ran (x), password=${S} more words`, `ran (x), password=${V} more words`],
    [`connect(host="h", password=${S})`, `connect(host="h", password=${V})`],
  ])
  stays([
    'password = oauthPassword',
    'password = DEFAULT_PASSWORD_V2',
    'token = sha256_hash',
    'api_key = settings_api_key_v2',
    'secret = encodedSecret',
    'password = getPass()',
    'connect(host="h", password=pw)',
    'connect(host="h", password=db_password_v2)',
    'fix: token: handle refresh',
    'TypeError: token: expected string, got undefined',
    'see the note on password: oauth2Password is read from the vault',
    'DB_PASSWORD=arn:aws:secretsmanager:us-east-1:123456789012:secret:db-AbCdEf',
  ])
})

test('review 4: a secret header in a quoted argument, and an Authorization header of any scheme', () => {
  const T = mark('token')
  goes([
    [`+ curl -H 'X-Api-Key: ${S}' https://x`, `+ curl -H 'X-Api-Key: ${V}' https://x`],
    [`curl -s -H "X-Auth-Token: ${S}" https://x`, `curl -s -H "X-Auth-Token: ${V}" https://x`],
    [`curl --header="apikey: ${S}"`, `curl --header="apikey: ${V}"`],
    [`curl --header 'X-API-Key:${S}'`, `curl --header 'X-API-Key:${V}'`],
    [`"cmd": "curl -H \\"X-Api-Key: ${S}\\" https://x"`, `"cmd": "curl -H \\"X-Api-Key: ${V}\\" https://x"`],
    [`curl -H "Authorization: ${S}" https://x`, `curl -H "Authorization: ${T}" https://x`],
    [`> Authorization: ${S}`, `> Authorization: ${T}`],
    [`Authorization: ApiKey ${S}`, `Authorization: ApiKey ${T}`],
    [`Proxy-Authorization: Basic ${S.slice(0, 11)}=`, `Proxy-Authorization: Basic ${T}`],
    [`Authorization: Bearer ${S.slice(0, 14)}`, `Authorization: Bearer ${T}`],
    // To the next blank, whatever signs stand in it; what closes the words around it stays.
    [`> Authorization: ${S.slice(0, 6)}!${S.slice(6)}$x`, `> Authorization: ${T}`],
    [`(Authorization: Token ${S}), then`, `(Authorization: Token ${T}), then`],
    // A quote of the other kind inside the value doesn't end it, and SQL's doubled quote doesn't either.
    [`curl -H "X-Api-Key: ${S.slice(0, 6)}'${S.slice(6)}" https://x`, `curl -H "X-Api-Key: ${V}" https://x`],
  ])
  stays([
    `curl -H 'Content-Type: application/json' https://x`,
    `curl -H "X-API-Key: $API_KEY" https://x`,
    `curl -H 'X-Api-Key: <your key>' https://x`,
    `curl -H 'Idempotency-Key: ${S}' https://x`,
    'Authorization: Bearer <token>',
    'Authorization: Bearer YOUR_API_KEY',
    'Authorization: required for this endpoint',
    '  headers: { Authorization: `Bearer ${apiToken}` },',
    'curl -H "Authorization: Bearer $(gcloud auth print-access-token)" https://x',
    'curl -H "Authorization: $apiKey2" https://x',
    'Bearer authentication_required_for_this_endpoint',
  ])
})

test("review 5: a package's version is no secret, whatever the package is called", () => {
  stays([
    '    "jsonwebtoken": "^9.0.2",',
    '    "js-tokens": "^4.0.0",',
    '    "gpt-tokenizer": "~2.1.1",',
    '    "csrf-token": "1.0.0-beta.2",',
    '    "password-validator": "workspace:*",',
    '    "secret-stack": "latest",',
    'tiktoken = "0.5.1"',
    'tokenizers = ">=0.19,<0.20"',
    'tokenizers: 0.15.0',
  ])
  goes([
    [`    "csrf-token": "${S}",`, `    "csrf-token": "${V}",`],
    // A number alone can be a password.
    ['DB_PASSWORD=12345678', `DB_PASSWORD=${V}`],
    [`TOKENIZER_SECRET=${S}`, `TOKENIZER_SECRET=${V}`],
  ])
  expect(['jsonwebtoken', 'tiktoken', 'tokenizers', 'gpt-tokenizer', 'TOKENIZERS_PARALLELISM'].filter(isSecretName)).toEqual([])
  expect(['authToken', 'csrf-token', 'dbpassword', 'DB_PW'].filter(n => !isSecretName(n))).toEqual([])
})

test('review 6: a token that pages through a list stays, so Claude can ask for the next page', () => {
  const page = 'CiAKGjBpNDd2Nmp2Zml2cXRwYjBpOXA'
  stays([
    `  "nextPageToken": "${page}",`,
    `next_page_token: ${page}`,
    `    "NextToken": "${page}"`,
    `"continuationToken": "${page}"`,
    `"pageToken": "${page}"`,
    `"nextSyncToken": "${page}"`,
    `gcloud run services list --page-token ${page}`,
    `aws s3api list-objects-v2 --starting-token=${page}`,
  ])
  goes([
    [`"accessToken": "${S}"`, `"accessToken": "${V}"`],
    [`"nextToken": {"accessToken": "${S}"}`, `"nextToken": {"accessToken": "${V}"}`],
    [`cli --token ${S}`, `cli --token ${V}`],
  ])
})

test('review 7: a default inside ${…} and a JSX expression are left whole', () => {
  stays([
    '      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD:-postgres}',
    'DB_PASSWORD=${DB_PASSWORD:-changeme}',
    'echo "${JWT_SECRET:-dev-secret}"',
    ': "${API_TOKEN:?set API_TOKEN}"',
    '<Provider apiKey={apiKey} token={token}>',
    '<Input password={password} onChange={set} />',
    '  <Auth secret={process.env.NEXT_PUBLIC_X} />',
    '  apiKey={apiKey}',
    '<Auth token={cond ? a : {b}} other={1} />',
  ])
  goes([
    [`<Auth secret={"${S}"} />`, `<Auth secret={"${V}"} />`],
    [`<Auth secret={ '${S}' } />`, `<Auth secret={ '${V}' } />`],
    [`<Auth secret="${S}" />`, `<Auth secret="${V}" />`],
    // Fault 17 still holds: a value glued to something filled in is one word.
    [`PASSWORD=\${X:-a}${S}`, `PASSWORD=${V}`],
  ])
})

test('review 8: the name of a secret in a secret manager is no secret', () => {
  stays([
    '  - variable: STRIPE_SECRET_KEY\n    secret: stripe-secret-key-prod\n',
    '  - variable: API_KEY\n    secret: myApiKeySecret\n',
    `  - variable: API_KEY\n    secret: ${S}\n`,
    '  secret: db-password-prod',
    'gcloud run deploy api --set-secrets=DB_PASSWORD=db-password:latest,API_KEY=api-key:2',
    'gcloud run deploy api --set-secrets DB_PASSWORD=db-password:latest',
    '  --update-secrets STRIPE_KEY=stripe-key-live:latest \\',
    'gcloud run deploy api --set-secrets="DB_PASSWORD=db-password:latest"',
    'gcloud secrets versions access latest --secret=db-url-prod',
  ])
  goes([
    [`  secret: ${S}`, `  secret: ${V}`],
    [`  - variable: API_KEY\n    value: x\n  client_secret: ${S}\n`, `  - variable: API_KEY\n    value: x\n  client_secret: ${V}\n`],
    [`gcloud run deploy api --set-env-vars=DB_PASSWORD=${S}`, `gcloud run deploy api --set-env-vars=DB_PASSWORD=${V}`],
    [`gcloud run deploy api --set-secrets=A=a:1 --set-env-vars DB_PASSWORD=${S}`, `gcloud run deploy api --set-secrets=A=a:1 --set-env-vars DB_PASSWORD=${V}`],
    [`oathtool --secret=${S}`, `oathtool --secret=${V}`],
    [`gcloud x --client-secret=${S}`, `gcloud x --client-secret=${V}`],
  ])
})

test('review 9: ordinary output under the names pass, token and password is left as it is', () => {
  stays([
    '  pass: 12 fail: 0',
    'tests/auth.test.ts: pass: 12 fail: 0',
    'PASS: tests/unit.sh',
    'PASS: test_login\nPASSED tests/test_token.py::test_refresh',
    'fix: token: handle refresh',
    'README.md:12:password: see the vault',
    '        password: the password for the account, at least 8 chars\n        api_key: key used to sign requests (see docs)',
    '  "password": "Passwort",\n  "token": "Zugangstoken",',
    '  "password": "Contraseña",',
    '  "password": "パスワード",',
    "  { type: 'keyword', token: 'while' },",
    '    token = "IDENT"',
    "  token: 'color.primary.500',",
    'token: Token::Ident("x")',
    '  const auth = { token: `Bearer ${token}` }',
    '  apiKey: `key-${id}`,',
    'SECRET_KEY=replace-with-a-long-random-string\nJWT_SECRET=dev-secret-do-not-use',
    '    url = "/verify?token=%(token)s"',
    'GET /reset?token=:token',
    "Environment:\n  DB_PASSWORD:  <set to the key 'password' in secret 'db'>  Optional: false",
  ])
  goes([
    [`config/prod.yml:12:  password: ${S}`, `config/prod.yml:12:  password: ${V}`],
    [`deploy.log:password: ${S}`, `deploy.log:password: ${V}`],
    [`  pass: ${S}`, `  pass: ${V}`],
    // A passphrase is words too, and none of them a sentence's.
    ['  password: velvet harbor lantern quartz', `  password: ${V}`],
    [`SMTP_PASS=12 fail`, `SMTP_PASS=${V}`],
    [`  "password": "sunshine",`, `  "password": "${V}",`],
    [`  { token: '${S}' },`, `  { token: '${V}' },`],
    [`  password: 'while'`, `  password: '${V}'`],
    ['  token: `' + S + '`,', '  token: `' + V + '`,'],
    [`DB_PASSWORD="Correct Horse Battery"`, `DB_PASSWORD="${V}"`],
  ])
})

test('review 10: a netrc file, npm\'s _auth, SQL that sets a password, and DB_PW', () => {
  const P = mark('password')
  const login = base64(`deploy:${S}`)
  goes([
    [`machine api.acme.com login deploy password ${S}`, `machine api.acme.com login deploy password ${P}`],
    [`machine api.acme.com\n  login deploy\n  password ${S}\n`, `machine api.acme.com\n  login deploy\n  password ${P}\n`],
    [`default login anonymous password ${S}`, `default login anonymous password ${P}`],
    [`//registry.acme.com/:_auth=${login}`, `//registry.acme.com/:_auth=${V}`],
    [`_auth = ${login}`, `_auth = ${V}`],
    [`ALTER USER app WITH PASSWORD '${S}';`, `ALTER USER app WITH PASSWORD '${P}';`],
    [`CREATE ROLE app LOGIN PASSWORD '${S}';`, `CREATE ROLE app LOGIN PASSWORD '${P}';`],
    [`CREATE USER 'app'@'%' IDENTIFIED BY '${S}';`, `CREATE USER 'app'@'%' IDENTIFIED BY '${P}';`],
    [`ALTER USER app WITH PASSWORD '${S.slice(0, 2)}''${S.slice(2)}';`, `ALTER USER app WITH PASSWORD '${P}';`],
    [`DB_PW=${S}`, `DB_PW=${V}`],
  ])
  stays([
    'the login and password fields are required',
    'machine api.acme.com login deploy password <password>',
    `basic_auth=${login}`,
    "ALTER USER app WITH PASSWORD '<password>';",
    'PW=1',
  ])
})

test('the password of a .pgpass line is hidden, alone', () => {
  goes([
    [`db.acme.com:5432:app:me:${S}`, `db.acme.com:5432:app:me:${P}`],
    [`*:*:*:me:${S}\nlocalhost:6432:my-db:me:hunter2\r\n`, `*:*:*:me:${P}\nlocalhost:6432:my-db:me:${P}\r\n`],
    [` 1→db.acme.com:5432:app:me:${S}`, ` 1→db.acme.com:5432:app:me:${P}`],
    [`/home/me/.pgpass:3:db.acme.com:5432:*:me:${S}`, `/home/me/.pgpass:3:db.acme.com:5432:*:me:${P}`],
    [`+/var/run/postgresql:5432:app:me:${S}`, `+/var/run/postgresql:5432:app:me:${P}`],
    [`fe80\\:\\:1:5432:app:me:a\\:${S}`, `fe80\\:\\:1:5432:app:me:${P}`],
    // A host that ends as a file does, a password of several words, and grep's own `.pgpass:3:` before hex-like names.
    [`db.acme.sh:5432:app:me:${S}\ndb.acme.rs:*:app:me:${S}`, `db.acme.sh:5432:app:me:${P}\ndb.acme.rs:*:app:me:${P}`],
    ['db.acme.com:5432:app:me:two words 9 \t', `db.acme.com:5432:app:me:${P} \t`],
    [`.pgpass:3:db:5432:db:cafe:${S}\n.pgpass:db.acme.sh:7001:app:me:${S}`, `.pgpass:3:db:5432:db:cafe:${P}\n.pgpass:db.acme.sh:7001:app:me:${P}`],
    [`# old: \n#db.acme.com:5432:app:me:${S}`, `# old: \n#db.acme.com:5432:app:me:${P}`],
    [`db.acme.com:5432:app:me:${S.repeat(400)}`, `db.acme.com:5432:app:me:${P}`],
    [`db:5432:cafe:dad:${S}\ndb:5432:cafe:dad:beef9`, `db:5432:cafe:dad:${P}\ndb:5432:cafe:dad:${P}`],
  ])
  stays([
    '# hostname:port:database:username:password',
    '*:*:*:postgres:postgres',
    'db:5432:app:me:PASSWORD',
    'db:5432:app:me:$PW',
    'src/a.ts:12:5:error:TS2322',
    'src/a.ts:1204:foo:bar:bazqux12',
    'config.yml:1204:image:repo:tag123',
    'worker:8080:api:get:the job took 12 ms',
    '0.0.0.0:5432:5432',
    '2001:1234:db8:85a3:0:0:8a2e:370',
    '`me@[IPv6:2001:0db8:85a3:0000:0000:8a2e:0370:7334]`,',
    '`me@[IPv6:2001:0db8:85a3:0000:0000:8a2e:0370:7334]`, // an address',
    'arn:aws:rds:us-east-1:123456789012:db:mine9',
    'root:x:0:0:root:/root:/bin/bash',
  ])
  expect(hitsInWords(redactText(`a:5432:b:c:${S}\nd:5432:b:c:${S}`).hits)).toBe('2 passwords in pgpass files')
})

for (const unit of ['a:5432:b:c:', '*:*:*:*:', 'a:5432:b:c:d9x4 \n', '\\:', 'pgpass:', ' #']) {
  test(`.pgpass lines are read in even time: ${JSON.stringify(unit)}`, { timeoutMs: 60_000 }, () => {
    const { isEven, said } = growsEvenly(repeated(unit), 32_000)
    expect(isEven, said).toBe(true)
  })
}

test('review 11: text inside a tool result is read at any depth, and a failure passes pictures only', () => {
  const secret = `DB_PASSWORD=${S}`
  const hiddenText = `DB_PASSWORD=${V}`
  const image = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBOR' } }
  const inResult = (...content: unknown[]) => ({ role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content }] })
  expect(redactMessage(inResult({ type: 'search_result', source: 'x', title: 't', content: [{ type: 'text', text: secret }] })).message).toEqual(
    inResult({ type: 'search_result', source: 'x', title: 't', content: [{ type: 'text', text: hiddenText }] }),
  )
  // A document may be dropped and not changed, so one with a secret goes on as text.
  expect(redactMessage(inResult({ type: 'document', source: { type: 'text', media_type: 'text/plain', data: secret } }, image)).message).toEqual(inResult({ type: 'text', text: hiddenText }, image))
  expect(redactMessage(inResult({ type: 'document', source: { type: 'content', content: [{ type: 'text', text: secret }] } })).message).toEqual(inResult({ type: 'text', text: hiddenText }))
  expect(redactMessage(inResult({ type: 'resource', resource: { uri: 'file:///x', text: secret } })).message).toEqual(inResult({ type: 'resource', resource: { uri: 'file:///x', text: hiddenText } }))
  // With nothing to hide each of them is the very same row.
  const clean = inResult({ type: 'document', source: { type: 'text', media_type: 'text/plain', data: 'build ok' } }, { type: 'search_result', content: [{ type: 'text', text: 'ok' }] }, image)
  expect(redactMessage(clean).message).toBe(clean)
  const failed = hiddenMessage({ role: 'user', content: [{ type: 'text', text: secret }, image, { type: 'document', source: { type: 'text', data: secret } }, { type: 'search_result', content: [{ type: 'text', text: secret }] }, { type: 'tool_result', tool_use_id: 't', content: [{ type: 'text', text: secret }] }] })
  expect(failed.content).toEqual([{ type: 'text', text: HIDDEN }, image, { type: 'text', text: HIDDEN }, { type: 'text', text: HIDDEN }, { type: 'tool_result', tool_use_id: 't', content: HIDDEN }])
  expect(JSON.stringify(failed)).not.toContain(S)
})

for (const opening of ['"name": "A_KEY", "value": "a', '"value": "aaaa", "name": ', 'name="a_key" value="a', '-H "X-Api-Key: a', 'machine a login b password ', "WITH PASSWORD 'a", 'authorization: a ', ' a_key={a', ', A_KEY=a ', 'gcloud --set-secrets=A_KEY=a,', 'a b_key: c ', '_auth=aaaaaaaaaaaa ']) {
  test(`the review's rules read openings that never close in even time: ${JSON.stringify(opening)}`, { timeoutMs: 60_000 }, () => {
    const { isEven, said } = growsEvenly(repeated(opening), 32_000)
    expect(isEven, said).toBe(true)
  })
}

// "Test with the secret at the end of 1 MB and of 4 MB": a pattern that gives up in a long text finds nothing, without a word.
test("the review's forms are still found at the end of one megabyte and of four", { timeoutMs: 60_000 }, () => {
  const near = ['{"name": "LOG_LEVEL", "value": "info"},', '-H "Accept: text/plain" login as password reset', '  secret: db-password-prod', 'authorization: none   ', "WITH a b c d e 'x'", '-API_URL=https://api.acme.com name="a" value="b"'].join('\n') + '\n'
  const forms: Row[] = [
    [`-DB_PASSWORD=${S}`, `-DB_PASSWORD=${V}`],
    [`{"name": "DB_PASSWORD",\n "value": "${S}"}`, `{"name": "DB_PASSWORD",\n "value": "${V}"}`],
    [`{"value": "${S}", "name": "DB_PASSWORD"}`, `{"value": "${V}", "name": "DB_PASSWORD"}`],
    [`<add key="Password" value="${S}" />`, `<add key="Password" value="${V}" />`],
    [`password = ${S}`, `password = ${V}`],
    [`curl -H 'X-Api-Key: ${S}' https://x`, `curl -H 'X-Api-Key: ${V}' https://x`],
    [`> Authorization: ${S}`, `> Authorization: ${mark('token')}`],
    [`machine a.b login me password ${S}`, `machine a.b login me password ${P}`],
    [`ALTER USER app WITH PASSWORD '${S}';`, `ALTER USER app WITH PASSWORD '${P}';`],
  ]
  const tail = forms.map(f => f[0]).join('\n')
  const want = forms.map(f => f[1]).join('\n')
  for (const size of [1_000_000, 4_000_000]) {
    const filler = near.repeat(Math.ceil(size / near.length))
    const out = redactText(filler + tail).text
    expect(out.length, String(size)).toBe(filler.length + want.length)
    expect(out.slice(filler.length), String(size)).toBe(want)
  }
})

test("review, held against fault 20: no value is too long to hide in the review's forms", () => {
  for (const length of [60, 5000, 70_000]) {
    const long = made(length).replaceAll('+', 'a').replaceAll('/', 'b')
    goes([
      [`{"name": "KUBE_SECRET", "value": "${long}"}`, `{"name": "KUBE_SECRET", "value": "${V}"}`],
      [`{"value": "${long}", "name": "KUBE_SECRET"}`, `{"value": "${V}", "name": "KUBE_SECRET"}`],
      [`- name: KUBE_SECRET\n  value: ${long}\n`, `- name: KUBE_SECRET\n  value: ${V}\n`],
      [`- value: ${long}\n  name: KUBE_SECRET\n`, `- value: ${V}\n  name: KUBE_SECRET\n`],
      [`<add key="KubeSecret" value="${long}" />`, `<add key="KubeSecret" value="${V}" />`],
      [`<kubeSecret>${long}</kubeSecret>`, `<kubeSecret>${V}</kubeSecret>`],
      [`curl -H 'X-Api-Key: ${long}' https://x`, `curl -H 'X-Api-Key: ${V}' https://x`],
      [`> Authorization: ${long}`, `> Authorization: ${mark('token')}`],
      [`machine a.b login me password ${long}`, `machine a.b login me password ${P}`],
      [`ALTER USER app WITH PASSWORD '${long}';`, `ALTER USER app WITH PASSWORD '${P}';`],
      [`_auth=${base64('me:' + long)}`, `_auth=${V}`],
      [`log line, password: ${long}`, `log line, password: ${V}`],
      [`-KUBE_SECRET=${long}`, `-KUBE_SECRET=${V}`],
    ])
  }
})

// ── Known fault 30: the review's fixes excused real secrets. An excuse is shown by the value or by the place
// it stands in, never by the name or by one word at its start. ──
const Z = 'Zebra9' + 'Lagoon'

test('fault 30a: a default inside ${…} is judged like any value', () => {
  goes([
    [`DATABASE_PASSWORD: \${DATABASE_PASSWORD:-${S}}`, `DATABASE_PASSWORD: \${DATABASE_PASSWORD:-${V}}`],
    [`export PW="\${DB_PASSWORD:-${Z}}"`, `export PW="\${DB_PASSWORD:-${V}}"`],
    [`: "\${API_TOKEN:=${S}}"`, `: "\${API_TOKEN:=${V}}"`],
    [`x=\${API_TOKEN-${S}}`, `x=\${API_TOKEN-${V}}`],
    ['DB_PASSWORD=${DB_PASSWORD:-devpass}', `DB_PASSWORD=\${DB_PASSWORD:-${V}}`],
    [`echo \${DB_PASSWORD:-two words ${Z}} done`, `echo \${DB_PASSWORD:-${V}} done`],
  ])
  stays(['PORT=${PORT:-8080}', 'PASSWORD=${DB_PASSWORD:-changeme}', '${DB_PASSWORD:?set DB_PASSWORD first}', 'A=${DB_PASSWORD:-$OTHER_PASSWORD}', 'A=${DB_PASSWORD:-}', `A=\${LOG_LEVEL:-${S}}`])
})

test('fault 30b: in braces only code is an excuse', () => {
  goes([
    [`Driver={ODBC Driver 18};Server=db;Uid=sa;Pwd={${Z}};`, `Driver={ODBC Driver 18};Server=db;Uid=sa;Pwd={${V}};`],
    [`Server=db;Uid=sa;Pwd={ab+cd/${Z}==};`, `Server=db;Uid=sa;Pwd={${V}};`],
    [`Server=db;Uid=sa;Pwd=${Z};`, `Server=db;Uid=sa;Pwd=${V};`],
    [`DB_PASSWORD={${S}}`, `DB_PASSWORD={${V}}`],
    [`password={${Z}!x}`, `password={${V}}`],
    [`<Login password={"${Z}"} />`, `<Login password={"${V}"} />`],
  ])
  stays(['<Login password={password} />', '<Auth token={user.token} onChange={setToken} />', 'apiKey={process.env.API_KEY}', '<Auth token={ok ? a : b} secret={...rest} />', 'DB_PASSWORD={db_password}', 'PWD=/Users/me/src', 'cd "$PWD"'])
})

test('fault 30c: a prefix that names no file hides what reads like chance, and leaves a sentence', () => {
  goes([
    [`Makefile:DB_PASSWORD=${S}`, `Makefile:DB_PASSWORD=${V}`],
    [`Dockerfile:ENV API_TOKEN=${S}`, `Dockerfile:ENV API_TOKEN=${V}`],
    [`env:12:DB_PASSWORD=${S}`, `env:12:DB_PASSWORD=${V}`],
    [`config:password: ${Z}`, `config:password: ${V}`],
    [`web-1  | password: ${Z}`, `web-1  | password: ${V}`],
    [`web-1  | password = ${Z}`, `web-1  | password = ${V}`],
    [`config:password: "sunshine"`, `config:password: "${V}"`],
  ])
  stays(['arn:aws:secretsmanager:us-east-1:123456789012:secret:prod/db-AbCdEf', 'fix: token: handle refresh', 'TypeError: token: expected string, got undefined', 'web-1  | token: expected 2 arguments'])
})

test('fault 30d to 30h: PASS after an equals sign, one capitalized word, a passphrase, a variable in capitals, dotted runs', () => {
  goes([
    ['SMTP_PASS=84619273', `SMTP_PASS=${V}`],
    ['PASS=84619273', `PASS=${V}`],
    ["PASS='84619273'", `PASS='${V}'`],
    [`PASS=x/${Z}`, `PASS=${V}`],
    ['db_password: Sunshine', `db_password: ${V}`],
    ['admin_password: Welcome', `admin_password: ${V}`],
    ['"password": "Sunshine"', `"password": "${V}"`],
    ['db_passphrase: correct horse battery staple', `db_passphrase: ${V}`],
    ['passphrase: the horse is a battery staple.', `passphrase: ${V}`],
    ['"passphrase": "Correct horse battery staple"', `"passphrase": "${V}"`],
    ['db_password: correct horse battery staple', `db_password: ${V}`],
    [`SYNC_TOKEN=${S}`, `SYNC_TOKEN=${V}`],
    [`START_TOKEN=${S}`, `START_TOKEN=${V}`],
    [`NEXT_PAGE_TOKEN=${S}`, `NEXT_PAGE_TOKEN=${V}`],
    ['auth_token: k3f9x2q8.w7e6r5t4.z1c4v5b6', `auth_token: ${V}`],
    ['token: abc12def34.ghi56jkl78.mno90pqr', `token: ${V}`],
  ])
  stays([
    'PASS: 12, FAIL: 0',
    'PASS  src/a.test.ts',
    'PASS: src/a.test.ts',
    'password: Passwort',
    '"password": "Mot de passe"',
    'password: Contraseña',
    'password: String',
    'api_key: SecretStr',
    'password: the one you were given by mail.',
    'token: A token is needed to call the API',
    `"nextSyncToken": "${S}"`,
    `next_page_token: ${S}`,
    'token: secrets.github.token',
    'token: inputs.token',
    'token: config.authToken',
  ])
})

test('fault 30i: an escaped quote inside a JSON value does not end it', () => {
  goes([
    ['{"db_password": "ab9\\"cdEfgh12345"}', `{"db_password": "${V}"}`],
    ['{"name": "DB_PASSWORD", "value": "ab9\\"cdEfgh12345"}', `{"name": "DB_PASSWORD", "value": "${V}"}`],
    ['{"value": "ab9\\"cdEfgh12345", "name": "DB_PASSWORD"}', `{"value": "${V}", "name": "DB_PASSWORD"}`],
  ])
  // What starts like a stand-in and goes on as chance is a value.
  goes([
    [`API_KEY=dev-${S}`, `API_KEY=${V}`],
    [`DB_PASSWORD=test-${Z}`, `DB_PASSWORD=${V}`],
    [`DB_PASSWORD=use${Z}`, `DB_PASSWORD=${V}`],
  ])
  stays(['API_KEY=your-api-key', 'SECRET_KEY=change-me', 'API_KEY=test-key', 'API_KEY=insert-your-key-here'])
})

test("the line for the person names the review's kinds in words that read, one and several", () => {
  const text = [`machine a.b login me password ${S}`, `machine c.d login me password ${S}x`, `ALTER USER a WITH PASSWORD '${S}';`, `ALTER USER b WITH PASSWORD '${S}y';`, `> Authorization: ${S}`, `> Authorization: ApiKey ${S}z`].join('\n')
  expect(hitsInWords(redactText(text).hits)).toBe('2 passwords in netrc files, 2 passwords in SQL, 2 authorization headers')
  expect(hitsInWords(redactText(text.split('\n').filter((_, k) => k % 2 === 0).join('\n')).hits)).toBe('1 password in a netrc file, 1 password in SQL, 1 authorization header')
})

// ── cookies ──

test('a cookie that signs somebody in is hidden, and the others beside it stay', () => {
  goes([
    [`Cookie: session=${S}; theme=dark; _ga=GA1.2.1234567890.1700000000`, `Cookie: session=${V}; theme=dark; _ga=GA1.2.1234567890.1700000000`],
    [`< set-cookie: sid=s%3A${S}.${S}; Path=/; Max-Age=3600; HttpOnly`, `< set-cookie: sid=${V}; Path=/; Max-Age=3600; HttpOnly`],
    [`Set-Cookie: a=1; Expires=Wed, 21 Oct 2026 07:28:00 GMT, sid=${S}`, `Set-Cookie: a=1; Expires=Wed, 21 Oct 2026 07:28:00 GMT, sid=${V}`],
    [`curl -H 'Cookie: sid=${S}' https://x.com`, `curl -H 'Cookie: sid=${V}' https://x.com`],
    [`{"cookie": "theme=dark; JSESSIONID=${S}", "accept": "*/*"}`, `{"cookie": "theme=dark; JSESSIONID=${V}", "accept": "*/*"}`],
    [`{"headers": "{\\"cookie\\": \\"sid=${S}\\"}"}`, `{"headers": "{\\"cookie\\": \\"sid=${V}\\"}"}`],
    [`'set-cookie': [\n  'a=1; Path=/',\n  'sid=${S}; Secure'\n]`, `'set-cookie': [\n  'a=1; Path=/',\n  'sid=${V}; Secure'\n]`],
    [` 1→"set-cookie": [\n 2→  "a=1",\n 3→  "sid=${S}"\n`, ` 1→"set-cookie": [\n 2→  "a=1",\n 3→  "sid=${V}"\n`],
    [`Cookie: sid="${S}"; b=2`, `Cookie: sid="${V}"; b=2`],
    [`{"name": "Cookie", "value": "sid=${S}"}`, `{"name": "Cookie", "value": "sid=${V}"}`],
    [`[ 'cookie', 'sid=${S}', 'accept', '*/*' ]`, `[ 'cookie', 'sid=${V}', 'accept', '*/*' ]`],
    [`{ name: 'Cookie', value: 'sid=${S}' }`, `{ name: 'Cookie', value: 'sid=${V}' }`],
    [`{"value": "visitor=${S}", "name": "Set-Cookie"}`, `{"value": "visitor=${V}", "name": "Set-Cookie"}`],
    [`{\n  'value': 'sid=${S}',\n  'name': 'cookie'\n}`, `{\n  'value': 'sid=${V}',\n  'name': 'cookie'\n}`],
    [`Cookie: prefs={"cookie":1}; sid=${S}`, `Cookie: prefs={"cookie":1}; sid=${V}`],
    [`Cookie: consent={"cookie":true,"x":1}; sid=${S}`, `Cookie: consent={"cookie":true,"x":1}; sid=${V}`],
    // Several headers on one line, and a file called `cookie` before one: none is passed over.
    [`[{"value":"a=1","name":"Set-Cookie"},{"value":"visitor=${S}; Path=/","name":"Set-Cookie"}]`, `[{"value":"a=1","name":"Set-Cookie"},{"value":"visitor=${V}; Path=/","name":"Set-Cookie"}]`],
    [`[{"cookie":"a=1 b"},{"cookie":"visitor=${S}; b=2"}]`, `[{"cookie":"a=1 b"},{"cookie":"visitor=${V}; b=2"}]`],
    [`tmp/cookie:12:Cookie: sid=${S}; b=2`, `tmp/cookie:12:Cookie: sid=${V}; b=2`],
    ['Cookie: session:web=48213377; a:b=1', `Cookie: session:web=${V}; a:b=1`],
    // A name with a colon or a slash in it, and a value with a comma.
    [`Cookie: a0:session=${S}; sid=${S}`, `Cookie: a0:session=${V}; sid=${V}`],
    [`Cookie: theme=dark; user/x=${S}`, `Cookie: theme=dark; user/x=${V}`],
    [`Cookie: visitor=abc,${S.slice(0, 12)}; b=2`, `Cookie: visitor=${V}; b=2`],
    // One cookie written against the rules hides none of those after it.
    [`Cookie: name=John Smith; sid=${S}`, `Cookie: name=John Smith; sid=${V}`],
    [`Cookie: prefs={"a":1}; sid=${S}`, `Cookie: prefs={"a":1}; sid=${V}`],
    [`Cookie: a b=1; sid=${S}`, `Cookie: a b=1; sid=${V}`],
    [`Cookie: theme=dark;; sid=${S}`, `Cookie: theme=dark;; sid=${V}`],
    [`Cookie: sid=abc,${S}; b=2`, `Cookie: sid=${V}; b=2`],
    // A name that says nothing: the value has to read like chance. One that says session: a digit is enough.
    [`Cookie: visitor=${S}; sessionid=abc123`, `Cookie: visitor=${V}; sessionid=${V}`],
    [`Cookie: sid=${S.repeat(400)}; b=2\nHost: a.com`, `Cookie: sid=${V}; b=2\nHost: a.com`],
  ])
  stays([
    'Cookie: theme=dark; lang=en-US; _fbp=fb.1.1700000000000.1234567890',
    'Set-Cookie: seen=1; Max-Age=31536000; Domain=.a1b2c3.example.com; Path=/; SameSite=Lax',
    'Set-Cookie: sid=; Max-Age=0; Path=/',
    'set-cookie: logged_in=yes; path=/',
    'Cookie: session=<your-session>',
    'Cookie: sid=$SID',
    'cookie: `sid=${jar["sid9"]}`',
    "headers: { cookie: 'session=' + token9 }",
    'cookie: req.headers.cookie',
    'Vary: Cookie, Accept-Encoding',
    'c={cookie:a=b.d};if(sessionValue===normalizedCandidate)break;(auth=auth?encodeURIComponent(auth):q)',
    `{"vary": ["Cookie", "Accept"]}`,
    'function({cookie:t,auth:n=defaultFromSomewhere}){}',
    "app.use(session({ cookie: { maxAge: 1 } })); const sid = 'x'",
    'Cookie: the header a browser sends back, to keep a session',
  ])
  expect(hitsInWords(redactText(`Cookie: sid=${S}; csrf=${S}`).hits)).toBe('the values of sid and csrf')
})

for (const unit of ['cookie:', 'cookie: a=', 'cookie:a=b;', 'cookie: "a=1", ', 'cookie: [ ', 'Set-Cookie: expires=Wed, ', 'cookie: a=b c', 'cookie: a=b c;', 'cookie: a=b,', '"cookie", ', 'cookie value: "a', '"value": "a=b", "name": "cookie", ', 'cookie: a b=;', 'cookie:a;', 'cookie:a=b c;', 'a:cookie:', 'cookie:a={"cookie":1}; ']) {
  test(`cookies are read in even time: ${JSON.stringify(unit)}`, { timeoutMs: 60_000 }, () => {
    const { isEven, said } = growsEvenly(repeated(unit), 32_000)
    expect(isEven, said).toBe(true)
  })
}

// ── fault 34 ──

const HEX = 'c0ffee1234' + '5678deadbe'

test('fault 34: a key with words after it is hidden, alone', () => {
  goes([
    [`api_token: ${S} (rotate this)`, `api_token: ${V} (rotate this)`],
    [`secret = ${S} || fallback`, `secret = ${V} || fallback`],
    [`const token = ${S} ?? other`, `const token = ${V} ?? other`],
    [`password: ${Z} then restart the server`, `password: ${V}`],
    [`API_TOKEN=${S} # rotated last week`, `API_TOKEN=${V} # rotated last week`],
  ])
  // A name with words after it is code, as it was.
  stays(['token = await getToken({ req, secret })', 'secret = fallback || other', 'api_token: see the vault (rotate this)', 'const token = oauth2Client (x)'])
})

test('fault 34: a header with no scheme gives its first word away, and a scheme is a known word', () => {
  const T = mark('token')
  goes([
    [`Authorization: ${HEX} https://api.acme.com/v1`, `Authorization: ${T} https://api.acme.com/v1`],
    [`authorization: ${HEX} (expires tomorrow)`, `authorization: ${T} (expires tomorrow)`],
    [`Authorization: ${S} next`, `Authorization: ${T} next`],
    [`Authorization: Token ${S}`, `Authorization: Token ${T}`],
    [`authorization: bearer ${S} next`, `authorization: bearer ${T} next`],
    [`Authorization: ApiKey ${S}`, `Authorization: ApiKey ${T}`],
    [`Authorization: AWS4-HMAC-SHA256 ${S}`, `Authorization: AWS4-HMAC-SHA256 ${T}`],
    [`Authorization: Signature ${S}`, `Authorization: Signature ${T}`],
    // A scheme nobody listed that reads like a key goes, and so does the key after it.
    [`Authorization: X9-Sch3me-K7 ${S}`, `Authorization: ${T} ${T}`],
    [`> Authorization: ${S}\n> Accept: */*`, `> Authorization: ${T}\n> Accept: */*`],
  ])
  stays(['authorization: required for every call', 'Authorization: see the documentation below', 'Authorization: Bearer ${apiToken}', 'authorization: Bearer <token>', 'Authorization: Basic'])
  const hits = redactText(`Authorization: Basic ${S}\nAuthorization: ${HEX} x`).hits
  expect(hits).toEqual([{ kind: 'basic auth credential' }, { kind: 'authorization header' }])
})

test('fault 34: what real files hold under a secret-sounding name is left as it is', () => {
  stays([
    // A pattern written out.
    'const PUSH_KEY = /^(push|remote|branch)\\./i',
    "const URL_PASSWORD = /(\\b[a-z][a-z0-9+.-]*:\\/\\/[^\\s/:@]*):[^\\s/@]+@/gi",
    'const WEB_TOKEN = /^eyJ[\\w-]+\\.(eyJ[\\w-]+)\\.[\\w-]+$/',
    'const NOT_SECRET_PART = /^TOKENI[SZ]|^(?:JSONWEBTOKEN|TIKTOKEN)$/',
    "on('prompt.autocomplete', { token: /^#/ }, hook)",
    // Types.
    '  const secrets: [string, LeftOutWhy][] = []',
    '  secrets: readonly string[]',
    "  const token: Token & { kind: 'op' } = { kind: 'op', op }",
    'secrets: Map<string, Secret> = new Map()',
    'token: Annotated[str, Depends(oauth2_scheme)]',
    'password: str | None = None',
    '/** Source token: "github_webhook" | "trigger_fire" */',
    "  token: 'open' | 'close'",
    // A count.
    'agent w=49 tokens=1000: {"kind":""}',
    'usage: input tokens=9600, output tokens=120',
    // Prose with a name or a flag set as code right after the colon.
    '- Prompts can hold secrets: `coverTokens`, then `plain()`, before a prompt’s words',
    'anything that looks like a secret: `.env` and `.env.*` (but `.env.example`)',
    '- Flags that carry a secret: `--token`, `--password`, `--secret`',
    'token: `--token` or `GITHUB_TOKEN`',
    'password: `.env.local` holds it',
    'secret: `getSecret()`',
    'the key: `src/keys/dev.pem`',
    // Prose that goes on with something that is no word.
    '* pass: the gate answers exactly what next(e) answered. ask: one ask that',
    'secret-lookalikes: info not held: .env/pyvenv.cfg (looks like a secret)',
    "  secret: 'looks like a secret',",
    // What looks for secrets, or keeps them, holds none under its own name.
    '"secretScan": "no known key found, 53 files"',
    'secret_manager: google',
    'SECRET_STORE=vault',
    '"secretScan": "clean",',
    'secrets_list: db-password, api-key, session',
  ])
  // Plain words only: a word that reads like chance under such a name is a secret all the same.
  goes([
    [`secret_store: ${S}`, `secret_store: ${V}`],
    [`SECRETS_LIST=${S},${S}x`, `SECRETS_LIST=${V}`],
    [`"secretScan": "found ${S} in a.ts"`, `"secretScan": "${V}"`],
  ])
  // What is a value in the same places still goes.
  goes([
    [`const API_KEY = /${S}/`, `const API_KEY = ${V}`],
    [`  secrets: ${S}`, `  secrets: ${V}`],
    [`the token: \`${S}\` goes in the header`, `the token: \`${V}\` goes in the header`],
    // In backticks only a name, a flag, a file or a call is excused.
    ['- password: `Sup3r-Secret!`', `- password: \`${V}\``],
    ['DB_PASSWORD: `hunter2abc`', `DB_PASSWORD: \`${V}\``],
    [`Password: \`${Z}\``, `Password: \`${V}\``],
    [`tokens=${S}: x`, `tokens=${V}`],
    ['password: velvet harbor lantern quartz', `password: ${V}`],
  ])
})

test('fault 34: its own notes stay as they are', () => {
  stays([
    `POSTGRES_PASSWORD=${V}`,
    `export GITHUB_TOKEN=${mark('GitHub token')}`,
    `postgres://me:${P}@db.example.com/x`,
    `Authorization: Bearer ${mark('token')}`,
    `"password": "${V}"`,
    `api_token: ${V} (rotate this)`,
    `- name: SESSION_SECRET\n  value: ${V}`,
    `deploy --token ${V} now`,
    `mysql -u root -p${P} app`,
    `curl -u admin:${P} https://x.example`,
    `machine api.acme.dev login me password ${P}`,
    `--password=${V} --token ${V}`,
    `x, A_KEY=${V} more`,
    `\u001b[1mDB_PASSWORD\u001b[0m=${V}`,
  ])
  // A second pass over its own output changes nothing.
  const once = redactText(`A_TOKEN=${S} b\npassword: ${Z} then go\nAuthorization: ${HEX} x\n- name: API_KEY\n  value: ${S}\n`).text
  expect(redactText(once).text).toBe(once)
})

test('fault 34: a name and its value on two lines, read by hand as the pattern read them', () => {
  goes([
    [`- name: SESSION_SECRET\n  value: ${S}\n- name: LOG\n  value: info`, `- name: SESSION_SECRET\n  value: ${V}\n- name: LOG\n  value: info`],
    [`  name: "API_KEY"\n  value: "${S} two"  \nnext`, `  name: "API_KEY"\n  value: "${V}"  \nnext`],
    [`- value: ${S}\n  name: SESSION_SECRET\n`, `- value: ${V}\n  name: SESSION_SECRET\n`],
    [`12\t  value: '${S}'\n13\t  name: DB_PASSWORD`, `12\t  value: '${V}'\n13\t  name: DB_PASSWORD`],
    [`name: A_TOKEN\nvalue: ${made(9000)}\n`, `name: A_TOKEN\nvalue: ${V}\n`],
  ])
  stays([`name: A_TOKEN\nvalue: it's ${S}`, `name: A_TOKEN\nvalue: "${S}" and more`, 'name: A_TOKEN\nvalue: abc', `name: LOG_FORMAT\nvalue: ${S}`, `x value: ${S}\nname: LOG_FORMAT`])
})

// Every pattern that held an unbounded piece and an end of line, on a text made to make it start over. Past ten
// seconds the engine drops the hook, and the output reaches Claude as it was.
const STARTS_OVER: [name: string, unit: string, head?: string, tail?: string][] = [
  ['value: and a name, on one line', 'name: X_TOKEN value: abcd ', 'value: ', '"\nname: DB_PASSWORD\n'],
  ['value: blanks then a quote', ' ', 'value: ', '"\nname: DB_PASSWORD\n'],
  ['value: words then a quote', 'a ', 'value: ', '"\nname: DB_PASSWORD\n'],
  ['value: repeated above a name', 'value: ', '', '\nname: DB_PASSWORD\n'],
  ['lines of a name and an open value', 'name: A_TOKEN\nvalue: "a b \n'],
  ['a name, blanks, and no end of line', `name: A_TOKEN${' '.repeat(300)}x\n`],
  ['authorization: repeated', 'authorization: '],
  ['authorization: in one word', 'authorization:a'],
  ['authorization: and a scheme', 'authorization: bearer '],
  ['a type and blanks before no equals sign', `a_key: a${' '.repeat(4000)}b\n`],
  ['a type of many words', `a_key: ${'a '.repeat(2000)}\n`],
  ['words that open like prose', `a_key: ${'the a '.repeat(650)}\n`],
  ['a pattern that never closes', 'a_key = /a(b'],
  ['a code span after a colon', 'a secret: `a '],
  ['a union that goes on', 'token: "a" | '],
  ['defaults that never close', '${A_KEY:-a'],
  ['a header in an argument that never closes', ' -H "X-Api-Key: a'],
]
for (const [name, unit, head = '', tail = ''] of STARTS_OVER) {
  test(`fault 34: read in even time: ${name}`, { timeoutMs: 60_000 }, () => {
    const { isEven, said } = growsEvenly(length => head + unit.repeat(Math.ceil(length / unit.length)) + tail, 32_000)
    expect(isEven, said).toBe(true)
  })
}

// A cost that is bounded for each value, and was the square of four thousand for each: brackets, commas or
// blanks before an end, matched by a pattern that started anew at every one of them.
const COSTLY: [name: string, text: string][] = [
  ['a flag and brackets that close nothing', `--password=a${')'.repeat(4000)} `.repeat(60)],
  ['a flag and commas before more', `--password=a${','.repeat(4000)}x `.repeat(60)],
  ['an authorization header and brackets', `authorization: a${')'.repeat(4000)} `.repeat(60)],
  ['a header whose value holds a long run of blanks', ` -H "X-Api-Key: a${' '.repeat(120_000)}b" `],
  ['braces and blanks', `a_key={${' '.repeat(500)}b c} `.repeat(470)],
  ['defaults that never close', '${A_KEY:-a'.repeat(24_000)],
]
for (const [name, text] of COSTLY) {
  test(`fault 34: a quarter megabyte is read well inside a hook's ten seconds: ${name}`, { timeoutMs: 60_000 }, () => {
    // Another program can only make a reading slower: the best of up to three counts.
    let best = Infinity
    for (let k = 0; k < 3 && best >= 3000; k++) {
      const from = performance.now()
      redactText(text)
      best = Math.min(best, performance.now() - from)
    }
    expect(best).toBeLessThan(3000)
  })
}

test('fault 34: what closes the words around a value is taken off as before, read from the end', () => {
  goes([
    [`(--token=${S})`, `(--token=${V})`],
    [`"--token=${S}",`, `"--token=${V}",`],
    [`run --password=${S}\\\\" next`, `run --password=${V}\\\\" next`],
    [`((--token=${S}))`, `((--token=${V}))`],
    [`--password=ab)cd-${S}`, `--password=${V}`],
    [`--password=ab"cd"-${S}`, `--password=${V}`],
    [`curl -H "X-Api-Key: ${S}   " https://x.example`, `curl -H "X-Api-Key: ${V}   " https://x.example`],
    [`<Api apiKey={ "${S}"  } />`, `<Api apiKey={ "${V}"  } />`],
    [`DB_PASSWORD={${S}   }`, `DB_PASSWORD={${V}   }`],
  ])
  // A manual's own words for a netrc file are no password; a password there is.
  stays(['// ~/.netrc: `machine … login … password VALUE`, on one line or three.'])
  goes([[`machine api.acme.dev login me password ${S}`, `machine api.acme.dev login me password ${P}`]])
})

test('fault 34: a quarter megabyte of `value:` on one line is read in well under the ten seconds a hook has', { timeoutMs: 60_000 }, () => {
  const text = `value: ${'name: X_TOKEN value: abcd '.repeat(9600)}"\nname: DB_PASSWORD\nTOKEN=${GH}\n`
  // Twenty-two seconds before; a tenth of a second now. Five leave room for a busy Mac and none for the square,
  // and another program can only make a reading slower: the best of up to three counts.
  let best = Infinity
  let out = ''
  for (let k = 0; k < 3 && best >= 5000; k++) {
    const from = performance.now()
    out = redactText(text).text
    best = Math.min(best, performance.now() - from)
  }
  expect(best).toBeLessThan(5000)
  expect(out.endsWith(`\nTOKEN=${mark(kindOf(GH))}\n`)).toBe(true)
})

// ── the review of cd51922 ──

test('review of cd51922: a sentence under a secret\'s name keeps its words and loses the secret in it', () => {
  goes([
    [`db_password: the one is ${S}`, `db_password: the one is ${V}`],
    [`password: it is now ${S}, please rotate`, `password: it is now ${V}, please rotate`],
    // Where the value is no sentence to begin with, all of it goes, as before.
    [`api_key: use ${S} for staging`, `api_key: ${V}`],
    [`password: same as before (${S})`, `password: same as before (${V})`],
    [`password: the old one was ${S} and the new one is x${S}.`, `password: the old one was ${V} and the new one is ${V}.`],
    [`secret = ${S} || fallback`, `secret = ${V} || fallback`],
  ])
  stays(['password: must be at least 8 characters', 'api_key: read from the environment', 'token: the one that GitHub mints for each job', 'secret: ask your team lead for it', 'password: the one in the vault, see oauthClient for it'])
})

test('review of cd51922: a value beside its name is found in a diff, a list and a grep', () => {
  goes([
    [`+          - value: ${S}\n+            name: DB_PASSWORD`, `+          - value: ${V}\n+            name: DB_PASSWORD`],
    [`-            value: ${S}\n-            name: API_TOKEN`, `-            value: ${V}\n-            name: API_TOKEN`],
    [`  - value: ${S}\n    name: DB_PASSWORD`, `  - value: ${V}\n    name: DB_PASSWORD`],
    [`deploy.yaml-12-  value: ${S}\ndeploy.yaml-13-  name: DB_PASSWORD`, `deploy.yaml-12-  value: ${V}\ndeploy.yaml-13-  name: DB_PASSWORD`],
    [`deploy.yaml:12:  name: DB_PASSWORD\ndeploy.yaml:13:  value: "${S}"`, `deploy.yaml:12:  name: DB_PASSWORD\ndeploy.yaml:13:  value: "${V}"`],
    [`+ name: DB_PASSWORD\n+ value: ${S}`, `+ name: DB_PASSWORD\n+ value: ${V}`],
    [`+        - name: SESSION_SECRET\n+          value: ${S}\n context`, `+        - name: SESSION_SECRET\n+          value: ${V}\n context`],
  ])
  stays(['+ value: production\n+ name: NODE_ENV', '  - value: "8080"\n    name: PORT', `see value: ${S}\n+ name: DB_PASSWORD`, `+ value: ${S}\n+ name: LOG_FORMAT`])
})

test('review of cd51922: a note is one the redactor prints itself, and a key in brackets is a key', () => {
  goes([
    [`[${GH} hidden by the cockpit]`, `[${mark(kindOf(GH))} hidden by the cockpit]`],
    [`password=[${S} hidden by the cockpit]`, `password=[${V} hidden by the cockpit]`],
    [`DB_PASSWORD="[my ${S} hidden by the cockpit]"`, `DB_PASSWORD="[my ${V} hidden by the cockpit]"`],
    [`TOKEN=${GH}${V}`, `TOKEN=${mark(kindOf(GH))}${V}`],
  ])
  stays(['token=[GitHub token hidden by the cockpit]', `DB_PASSWORD=${V}`, `x ${mark('private key')} y`, `mysql -u root -p${P} app`])
})

for (const unit of ['authorization:.', 'authorization:a.', 'authorization:a', 'authorization: a.', '+ value: a\n+ name: A_KEY\n', 'a-1-value: b\n', 'password: it is aB3dE5fG7h, ', 'A_KEY=[value hidden by the cockpit]', '[a hidden by the cockpit] A_KEY=', 'password: `a` ', 'secret_store: a b ']) {
  test(`review of cd51922: read in even time: ${JSON.stringify(unit)}`, { timeoutMs: 60_000 }, () => {
    const { isEven, said } = growsEvenly(repeated(unit), 32_000)
    expect(isEven, said).toBe(true)
  })
}

test("review of cd51922: a quarter megabyte of a header's name in one word is read well inside a hook's ten seconds", { timeoutMs: 60_000 }, () => {
  for (const unit of ['authorization:.', 'authorization:a.']) {
    const text = `${unit.repeat(16_000)}\nTOKEN=${GH}\n`
    // Six and a half seconds before. Another program can only make a reading slower: the best of up to three counts.
    let best = Infinity
    let out = ''
    for (let k = 0; k < 3 && best >= 3000; k++) {
      const from = performance.now()
      out = redactText(text).text
      best = Math.min(best, performance.now() - from)
    }
    expect(best, unit).toBeLessThan(3000)
    expect(out.endsWith(`\nTOKEN=${mark(kindOf(GH))}\n`), unit).toBe(true)
  }
})

// ── what real sessions showed: prose and code under a secret's name ──

test('the words between two code spans or two quoted words are prose, and a value in quotes is a value', () => {
  stays([
    'It hides `Authorization:`, `X-Api-Key:` and similar headers to their own closing quote; `Bearer` too',
    "`Unexpected token:` lets only a parser's words through (`punc`, `name`)",
    'A line that starts with "password:" must be the last one before "end of file"',
    "the keys 'token:' and also the ones behind 'secret:' are read",
  ])
  goes([
    [`password: \`${S}\``, `password: \`${V}\``],
    [`password: "${S}"`, `password: "${V}"`],
    [`"password": " ${S}"`, `"password": "${V}"`],
  ])
})

test('a file of code before a colon says where something stands, not what is secret', () => {
  stays([
    'secrets.ts: `sk-ant-`',
    'password_reset.py: E501 line too long (121 > 100)',
    '{"hooks/gate/secrets.ts": "what a secret is", "tests/test_password.py": "passed"}',
    'src/auth/token.go: undefined: parseClaims',
  ])
  goes([
    [`src/token.ts:12:const API_TOKEN = '${S}'`, `src/token.ts:12:const API_TOKEN = '${V}'`],
    [`secrets.yaml: password: ${S}`, `secrets.yaml: password: ${V}`],
    // A setting's path is no file.
    [`auth.token: ${S}\njwt.secret: ${S}\nspring.datasource.password: ${S}`, `auth.token: ${V}\njwt.secret: ${V}\nspring.datasource.password: ${V}`],
    // Kubernetes keeps whole files under their names.
    [`data:\n  credentials.json: ${S}\n  password.txt: ${S}`, `data:\n  credentials.json: ${V}\n  password.txt: ${V}`],
    [`{"stringData":{"password.txt":"${S}"}}`, `{"stringData":{"password.txt":"${V}"}}`],
  ])
})

test('a command, a message or an object under a secret\'s name keeps its words and loses what reads like chance', () => {
  stays([
    'To get the token: `gh auth token`',
    'Set the password: `mise run db:password`',
    'a bad token: `gh: Bad credentials (HTTP 401)`',
    'a bad token: `{"error":{"code":"forbidden","message":"Not authorized"}}`',
    'It hides no more than the secret: `API_KEY= npm start` keeps the rest',
    "apiKey: { type: 'string', pattern: '^sk_(live|test)_[A-Za-z0-9]{24,}' }",
  ])
  goes([
    [`the password: \`${S} for staging\``, `the password: \`${V} for staging\``],
    [`the token: \`curl -H "X-Api-Key: ${S}" x.example.com\``, `the token: \`curl -H "X-Api-Key: ${V}" x.example.com\``],
    [`logins: { admin: '${S}' }\npasswords: { admin: '${S}' }`, `logins: { admin: '${S}' }\npasswords: { admin: '${V}' }`],
  ])
})

test("behind a password's name in the middle of a line, a word that reads like chance goes, and an id that is named stays", () => {
  goes([[`the password: it was ${S} before, now ask Ana`, `the password: it was ${V} before, now ask Ana`]])
  stays([
    'Forgot password: reset it with commit 8d2c7b1af3e94c0d8d2c7b1af3e94c0d8d2c7b1a please',
    'login failed for bob password: wrong, session 3f9a1c2e-7b4d-4e21-9c55-0a1b2c3d4e5f closed',
    'the password: see below, then the port is 5432 and the host db.example.com',
    'the host password: rotated on sync-x7k2m9q4ba-uc.a.run.app by the job',
  ])
})

test('a file that holds one secret is hidden as grep and head show it', () => {
  goes([
    [`/run/secrets/db_password:${S}`, `/run/secrets/db_password:${V}`],
    [`config/password.txt:1:${S}\nconfig/name.txt:1:${S}`, `config/password.txt:1:${V}\nconfig/name.txt:1:${S}`],
    [`password.txt:${S}`, `password.txt:${V}`],
    [`certs/server.key:${S}`, `certs/server.key:${V}`],
    [`deploy/secrets/stripe:${S}`, `deploy/secrets/stripe:${V}`],
    [`==> secrets/api_key <==\n${S}\n\n==> secrets/readme <==\nAsk the team lead\n`, `==> secrets/api_key <==\n${V}\n\n==> secrets/readme <==\nAsk the team lead\n`],
  ])
  stays(['scripts/secret-scan.sh:12', 'hooks/gate/secrets.ts:129:const', 'docs/passwords.md:see-the-vault'])
})

for (const unit of ['a/', 'a/a:', 'password: it was a ', 'password: `a b` ', '`password:` a ', 'x: { a: 1 } token: { a: 1 }\n']) {
  test(`what real sessions showed, read in even time: ${JSON.stringify(unit)}`, { timeoutMs: 60_000 }, () => {
    const { isEven, said } = growsEvenly(repeated(unit), 32_000)
    expect(isEven, said).toBe(true)
  })
}

test('a password behind sshpass -p and redis-cli -a is hidden, alone', () => {
  goes([
    [`sshpass -p ${S} ssh me@host`, `sshpass -p ${P} ssh me@host`],
    [`sshpass -v -p${S} ssh -p 2222 me@host`, `sshpass -v -p${P} ssh -p 2222 me@host`],
    [`sshpass -P 'Pass:' -p 'two words 9' scp a b`, `sshpass -P 'Pass:' -p '${P}' scp a b`],
    ['sshpass -p hunter ssh me@host', `sshpass -p ${P} ssh me@host`],
    [`{"command": "sshpass -p \\"${S}\\" ssh h"}`, `{"command": "sshpass -p \\"${P}\\" ssh h"}`],
    [`["sshpass", "-p", "${S}", "ssh", "h"]`, `["sshpass", "-p", "${P}", "ssh", "h"]`],
    [`redis-cli -h db.acme.com -p 6380 -a ${S} ping`, `redis-cli -h db.acme.com -p 6380 -a ${P} ping`],
    [`(valkey-cli -a "${S}" info; redis-cli -a ${S}; date)`, `(valkey-cli -a "${P}" info; redis-cli -a ${P}; date)`],
    [`test: ['CMD','redis-cli','-a','${S}','ping']`, `test: ['CMD','redis-cli','-a','${P}','ping']`],
    [`redis-cli -a ${S.repeat(400)} ping`, `redis-cli -a ${P} ping`],
    [`keydb-cli -a ${S}`, `keydb-cli -a ${P}`],
    // Over several lines, in a list inside a JSON string, and with a prompt of two words.
    [`redis-cli -h db \\\n  -a ${S} ping`, `redis-cli -h db \\\n  -a ${P} ping`],
    [`sshpass \\\n  -p ${S} \\\n  ssh h`, `sshpass \\\n  -p ${P} \\\n  ssh h`],
    [`[\n  "redis-cli",\n  "-a",\n  "${S}"\n]`, `[\n  "redis-cli",\n  "-a",\n  "${P}"\n]`],
    [` 2→  "redis-cli",\n 3→  "-a",\n 4→  "${S}"`, ` 2→  "redis-cli",\n 3→  "-a",\n 4→  "${P}"`],
    [`"[\\"redis-cli\\", \\"-a\\", \\"${S}\\"]"`, `"[\\"redis-cli\\", \\"-a\\", \\"${P}\\"]"`],
    [`["sshpass", "-P", "Enter it:", "-p", "${S}", "ssh"]`, `["sshpass", "-P", "Enter it:", "-p", "${P}", "ssh"]`],
    [`sshpass -P "Enter it:" -p ${S} ssh h`, `sshpass -P "Enter it:" -p ${P} ssh h`],
    // The command's own words make no sentence of a password.
    ['redis-cli -a foobared set a 1', `redis-cli -a ${P} set a 1`],
    ['redis-cli -a foobared get the key', `redis-cli -a ${P} get the key`],
  ])
  stays([
    // ssh's own -p is a port, and grep's and ls's -a are no password.
    'sshpass -e ssh -p 2222 me@host',
    'sshpass -f pw.txt ssh -p 2222 me@host',
    'redis-cli ping | grep -a foobar9',
    'redis-cli ping; ls -a /tmp/foo9',
    // A value kept elsewhere, a manual's word, and code.
    'sshpass -p "$PW" ssh h',
    'sshpass -p $(cat f) ssh h',
    'redis-cli -a "${REDIS_PASSWORD}" ping',
    'sshpass -p VALUE ssh h',
    'sshpass -p <password> ssh h',
    '"sshpass -p " + password + " ssh"',
    '["sshpass", "-p", password, "ssh"]',
    // What is written about the option.
    'sshpass -p shows the password to anyone who lists processes',
    'use `sshpass -p`/`-e`',
    "Warning: Using a password with '-a' or '-u' option on the command line interface may not be safe.",
  ])
})

for (const unit of ['sshpass -p', 'sshpass -p "a ', 'sshpass -v -P a ', 'redis-cli -a "a ', 'redis-cli ', 'redis-cli -a a;', 'redis-cli \\\n', '"redis-cli",\n', 'sshpass -P "a']) {
  test(`a password behind an option, read in even time: ${JSON.stringify(unit)}`, { timeoutMs: 60_000 }, () => {
    const { isEven, said } = growsEvenly(repeated(unit), 32_000)
    expect(isEven, said).toBe(true)
  })
}

test("a quarter megabyte of blanks behind these programs is read well inside a hook's ten seconds", { timeoutMs: 60_000 }, () => {
  for (const text of [`redis-cli${' '.repeat(250_000)}`, `redis-cli ${'\\\n'.repeat(125_000)}`, `sshpass${' '.repeat(250_000)}`]) {
    const best = Math.min(...[0, 1, 2].map(() => {
      const from = performance.now()
      redactText(text)
      return performance.now() - from
    }))
    expect(best, text.slice(0, 12)).toBeLessThan(2000)
  }
})

// Short enough to read, and no word that reads like chance: only a header makes a value of it.
const W = 'hunter' + '2x'
const DIGEST = '3c5b1f8e' + '2d7a9c41'

test('a value in a table is hidden under a header that says so', () => {
  goes([
    // Vercel's list, whole and cut off to fit; the value next to it stays.
    [` name          value       environments\n DB_PASSWORD   ${W}    Production\n PORT          3000        Production`, ` name          value       environments\n DB_PASSWORD   ${V}    Production\n PORT          3000        Production`],
    [` name          value                  created\n DB_PASSWORD   ${S}…  2d ago`, ` name          value                  created\n DB_PASSWORD   ${V}…  2d ago`],
    [`Project   web\nNAME          VALUE\nDB_PASSWORD   ${W}`, `Project   web\nNAME          VALUE\nDB_PASSWORD   ${V}`],
    // Databases: psql, a row with nothing in it, tabs, a stored password, MySQL.
    [` id | password\n----+----------\n  1 | \n  2 | ${W}\n(2 rows)`, ` id | password\n----+----------\n  1 | \n  2 | ${V}\n(2 rows)`],
    [`id\temail\tpassword\n1\ta@b.co\t${W}`, `id\temail\tpassword\n1\ta@b.co\t${V}`],
    [` id | password\n----+----------\n  1 | $2b$10$${S}`, ` id | password\n----+----------\n  1 | ${V}`],
    [`+----+---------+\n| id | api_key |\n+----+---------+\n|  1 | ${S} |\n+----+---------+`, `+----+---------+\n| id | api_key |\n+----+---------+\n|  1 | ${V} |\n+----+---------+`],
    // Azure's columns, with a cell left empty before the password.
    [`AppId   Name   Password\n------  -----  ---------\n1234           ${W}`, `AppId   Name   Password\n------  -----  ---------\n1234           ${V}`],
    // Boxes, and a value wrapped over two rows.
    [`│ NAME      │ VALUE │\n├───────────┼───────┤\n│ API_TOKEN │ ${S} │\n│           │ xK9 │\n├───────────┼───────┤\n│ PORT      │ 3000 │`, `│ NAME      │ VALUE │\n├───────────┼───────┤\n│ API_TOKEN │ ${V} │\n│           │ ${V} │\n├───────────┼───────┤\n│ PORT      │ 3000 │`],
    // Markdown, as a file's lines are numbered too, and written tightly.
    [`| Name | Value |\n| --- | --- |\n| \`DB_PASSWORD\` | \`${W}\` |\n| API_TOKEN | ${S} (rotate it) |`, `| Name | Value |\n| --- | --- |\n| \`DB_PASSWORD\` | \`${V}\` |\n| API_TOKEN | ${V} (rotate it) |`],
    [`     1\t| id | DB password |\n     2\t|---|---|\n     3\t| 1 | ${W} |`, `     1\t| id | DB password |\n     2\t|---|---|\n     3\t| 1 | ${V} |`],
    [`|name|value|\n|-|-|\n|DB_PASSWORD|${W}|`, `|name|value|\n|-|-|\n|DB_PASSWORD|${V}|`],
  ])
})

test('a value beside a secret\'s name in a row with no header is hidden when it reads like chance', () => {
  goes([
    [` DB_PASSWORD   ${S}   Production`, ` DB_PASSWORD   ${V}   Production`],
    [`id       | 1\npassword | ${S}`, `id       | 1\npassword | ${V}`],
    [`║ PORT        │ 3000 ║\n║ DB_PASSWORD │ ${S} ║`, `║ PORT        │ 3000 ║\n║ DB_PASSWORD │ ${V} ║`],
    [`|  CreateAccessKey  |\n||  SecretAccessKey |  ${S}  ||\n||  Status |  Active  ||`, `|  CreateAccessKey  |\n||  SecretAccessKey |  ${V}  ||\n||  Status |  Active  ||`],
    [`out.txt:12:| 3 | DB_PASSWORD | ${S} |`, `out.txt:12:| 3 | DB_PASSWORD | ${V} |`],
  ])
})

test('a row is no header because a line is drawn below it, or because it says value', () => {
  goes([
    [`Name   Password\n-----  ---------\nweb    ${W}\n-----  ---------`, `Name   Password\n-----  ---------\nweb    ${V}\n-----  ---------`],
    [`Name   Password\nweb    ${W}\n-----  ---------`, `Name   Password\nweb    ${V}\n-----  ---------`],
    [`Name   Password\n-----  ---------\nweb    sunshine\n-----  ---------\napi    ${W}`, `Name   Password\n-----  ---------\nweb    sunshine\n-----  ---------\napi    ${V}`],
    [`Name   Password\nweb    value\napi    ${W}`, `Name   Password\nweb    value\napi    ${V}`],
    [`Name       Password\n---------  ---------\npassword   sunshine\n---------  ---------\napi        ${W}`, `Name       Password\n---------  ---------\npassword   sunshine\n---------  ---------\napi        ${V}`],
    // Nor because a kind in it is called `secret`, where a line stands below every row.
    [`Name         Type    Value\n-----------  ------  -----\nweb          secret  sunshine\n-----------  ------  -----\nDB_PASSWORD  secret  ${W}`, `Name         Type    Value\n-----------  ------  -----\nweb          secret  sunshine\n-----------  ------  -----\nDB_PASSWORD  secret  ${V}`],
    // The next table's header right below the last row of one is a header, line or no line.
    [`Name   Host\n-----  ------\nweb    a.co\nName   Password\n-----  ---------\nweb    ${W}`, `Name   Host\n-----  ------\nweb    a.co\nName   Password\n-----  ---------\nweb    ${V}`],
    [`Name   Password\n-----  ---------\nweb    sunshine\nSecret        Value\nDB_PASSWORD   ${W}`, `Name   Password\n-----  ---------\nweb    sunshine\nSecret        Value\nDB_PASSWORD   ${V}`],
    // Words with a wide gap above the table are no header of it, whatever the names' column is called.
    [`Project   web\nSecret        Value\nDB_PASSWORD   ${W}`, `Project   web\nSecret        Value\nDB_PASSWORD   ${V}`],
    [`Project   web\nWhat          Value\nDB_PASSWORD   ${W}`, `Project   web\nWhat          Value\nDB_PASSWORD   ${V}`],
    [`Welcome   back\n id   password\n---  ---------\n 1    ${W}`, `Welcome   back\n id   password\n---  ---------\n 1    ${V}`],
  ])
})

test('a value hidden in a table is never the name of the next one', () => {
  const named = `my_token_${S}`
  for (const [text, said] of [
    [`| id | password | value |\n|---|---|---|\n| 1 | ${named} | ${S} |`, 'the value of password'],
    [`| name | value | value |\n|---|---|---|\n| api_key | ${named} | ${S} |`, 'the value of api_key'],
    [`| api_key | ${named} | ${S} |`, 'the value of api_key'],
  ] as const) {
    const { text: out, hits } = redactText(text)
    expect(out.includes(named), said).toBe(false)
    expect(hitsInWords(hits)).toBe(said)
  }
})

test('what tables show beside a secret\'s name and is none stays', () => {
  stays([
    // A word that says it's hidden, a digest, a date, a kind.
    ' name          value       environments\n DB_PASSWORD   Encrypted   Production, Preview',
    `NAME          DIGEST              CREATED AT\nDB_PASSWORD   ${DIGEST}    2h ago`,
    `DB_PASSWORD   ${DIGEST}    2h ago`,
    ` NAME        | DIGEST\n-------------|--------\n DB_PASSWORD | ${DIGEST}${DIGEST}`,
    'NAME         UPDATED\nDB_PASSWORD  2026-01-02T10:11:12Z\nNPM_TOKEN    about 2 days ago',
    'NAME              TYPE     DATA   AGE\ndb-password       Opaque   1      3d12h\ndb-token-x7k2m    kubernetes.io/service-account-token   3   5d',
    // A key shown in part, so that somebody can tell which it is.
    '| id | token |\n|---|---|\n| 8d2c7b | e94d68… |\n| 9f3k2m | sk-…Q3FA |',
    '      Name          Value                 Type\n      ----          -----                 ----\nsecret_key     ****************M9LE    shared-credentials-file',
    // Branches, images, addresses, jobs, files and packages with a secret's word in their name.
    '* main              1ee3a99c4e tables\n  redact-token      8d2c7b1a4f hide it\n  fix_password      d1c80d950a more',
    'parse_token    0x7ffee4b2c1d8\npassword_job   3f9a1c2e-7b4d-4e21-9c55-0a1b2c3d4e5f',
    ' token.ts     |   98.2  | 12-14,33a\n secret.ts | 4Xk9Lm2Qz | 1',
    '| Commit | Password reset fix |\n|---|---|\n| 1ee3a99 | 8d2c7b1a4f |',
    // Tokens that are counted, tests that pass, a design's tokens.
    '| Model | Input tokens | Cost per token |\n|---|---|---|\n| opus | 128k | $0.0000125 |\n| haiku | 1,204,113 | 1.25e-06 |',
    '| Suite | Pass | Fail |\n|---|---|---|\n| unit | 2105 | 0 |\n| e2e | 1m23.45s | 0 |',
    '| Token | Value |\n|---|---|\n| color.token.primary | #3B82F6A0 |\n| --space-2 | 0.5rem |',
    // What a manual says about each.
    '| Variable | Description |\n|---|---|\n| `JWT_SECRET` | At least 32 characters, signed with HS256 |\n| `API_KEY` | From `lib/oauth2Client.ts` |',
    '| Name | Value |\n|---|---|\n| API_KEY | your key from the dashboard |\n| DB_PASSWORD | `${DB_PASSWORD}` |\n| SECRET_KEY | <your-key> |',
    'password     string\naddress1     string\noauth2id     string',
    "type A =\n  | 'token' | 'oauth2Id'\nconst r = /^(token|password|aB3dE5fG7h)$/",
  ])
})

for (const unit of ['password  ', 'password | ', '| password ', '|', 'password\t', `password | ${S} | `, `| a | ${S} |\n`, 'name  value\n', 'token\n---+---\n']) {
  test(`a table is read in even time: ${JSON.stringify(unit)}`, { timeoutMs: 60_000 }, () => {
    const { isEven, said } = growsEvenly(repeated(unit), 32_000)
    expect(isEven, said).toBe(true)
  })
}

test('thousands of rows below a very wide header are read in even time', { timeoutMs: 60_000 }, () => {
  const textOf = (length: number) => `${'a\t'.repeat(length / 4)}password\n${'a\tvalue\n'.repeat(length / 16)}`
  const { isEven, said } = growsEvenly(textOf, 16_000)
  expect(isEven, said).toBe(true)
})

test("a table with a quarter megabyte in one row is read well inside a hook's ten seconds", { timeoutMs: 60_000 }, () => {
  // As many cells as titles, and one more: each cell then looks for the title above it.
  for (const row of ['a  '.repeat(80_000), 'ab  '.repeat(60_000), `${S}  `.repeat(11_000)]) {
    const text = `${'password  '.repeat(25_000)}\n${row}`
    const best = Math.min(...[0, 1, 2].map(() => {
      const from = performance.now()
      redactText(text)
      return performance.now() - from
    }))
    expect(best, row.slice(0, 12)).toBeLessThan(2000)
  }
})
