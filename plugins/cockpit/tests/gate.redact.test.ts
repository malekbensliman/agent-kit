// The secret redactor's rules. Every credential here is made up and put
// together as the test runs, so no file holds a string with a real one's shape.
import { expect, test } from 'claude-code/testing'

import { HIDDEN, failedRow, hiddenMessage, hitsInWords, isScreened, isSecretName, isSecretValue, redactMessage, redactText, whereOf } from '../hooks/gate/redact'
import { findTokens } from '../hooks/shared/secrets'

const x = (n: number) => 'aB3dE5fG7h'.repeat(Math.ceil(n / 10)).slice(0, n)
const hex = (n: number) => '0123456789abcdef'.repeat(Math.ceil(n / 16)).slice(0, n)
const jwt = ['eyJ' + x(20), 'eyJ' + x(40), x(43)].join('.')
const fence = (edge: 'BEGIN' | 'END', label: string) => `-----${edge} ${label}-----`
const keyBlock = (label: string) => [fence('BEGIN', label), x(64), x(64), fence('END', label)].join('\n')
const GH = () => 'ghp' + '_' + x(36)
const AIZA = () => 'AIza' + x(35)

// One of each shape the cockpit knew at first, with what the list called it then. What a
// kind is called today is asked of the list itself (kindOf).
const FAKES: [kind: string, token: string][] = [
  ['private key', keyBlock('RSA PRIVATE KEY')],
  ['GitHub token', GH()],
  ['GitHub token', 'github' + '_pat_' + x(22) + '_' + x(59)],
  ['GitLab token', 'glpat' + '-' + x(20)],
  ['Anthropic key', 'sk' + '-ant-api03-' + x(80)],
  ['API key', 'sk' + '-proj-' + x(48)],
  ['Stripe key', 'sk' + '_live_' + x(24)],
  ['webhook secret', 'whsec' + '_' + x(32)],
  ['Slack token', 'xoxb' + '-1234567890-' + x(24)],
  ['Slack webhook', 'https://hooks.slack' + '.com/services/T01234567/B01234567/' + x(24)],
  ['AWS access key', 'AKIA' + 'ABCDEFGH23456723'],
  ['Google token', 'ya29' + '.' + x(60)],
  ['Google client secret', 'GOCSPX' + '-' + x(28)],
  ['Google refresh token', '1/' + '/0' + x(40)],
  ['npm token', 'npm' + '_' + x(36)],
  ['PyPI token', 'pypi' + '-' + x(80)],
  ['Hugging Face token', 'hf' + '_' + x(34)],
  ['Groq key', 'gsk' + '_' + x(52)],
  ['SendGrid key', 'SG' + '.' + x(22) + '.' + x(43)],
  ['Pinecone key', 'pcsk' + '_' + x(60)],
  ['Neon password', 'npg' + '_' + x(12)],
  ['Supabase key', 'sbp' + '_' + hex(40)],
  ['Vercel token', 'vcp' + '_' + x(48)],
  ['JSON web token', jwt],
]

const mark = (what: string) => `[${what} hidden by the cockpit]`
/** The name the shared search gives a credential: its list is growing, renames some kinds, and holds no shape for a private key. */
const kindOf = (token: string) => findTokens(token)[0]?.kind ?? 'no shape'
const GITHUB = kindOf(GH())

test('every credential shape the cockpit knows is hidden, and says what it was', () => {
  for (const [was, token] of FAKES) {
    const kind = kindOf(token)
    expect(kind === 'no shape', was).toBe(false)
    const out = redactText(`before ${token} after`)
    expect(out.text, was).toBe(`before ${mark(kind)} after`)
    expect(out.hits).toEqual([{ kind }])
  }
})

test("Firebase's public web keys stay, whatever the variable is called", () => {
  for (const text of [`NEXT_PUBLIC_FIREBASE_API_KEY=${AIZA()}`, `FIREBASE_API_KEY=${AIZA()}`, `GOOGLE_MAPS_API_KEY=${AIZA()}`, `apiKey: "${AIZA()}"`, `"api_key": "${AIZA()}"`]) {
    expect(redactText(text).text).toBe(text)
  }
})

test('a password in a URL is hidden, alone; a local one and a placeholder stay', () => {
  const pw = 'hunter2' + x(6)
  expect(redactText(`postgres://app:${pw}@ep-cold-sun-1.aws.neon.tech/app?sslmode=require`).text).toBe(`postgres://app:${mark('password')}@ep-cold-sun-1.aws.neon.tech/app?sslmode=require`)
  expect(redactText(`redis://:${pw}@cache.example.com:6379`).text).toBe(`redis://:${mark('password')}@cache.example.com:6379`)
  for (const kept of [`postgres://app:${pw}@localhost:5432/app`, `postgres://app:${pw}@db:5432/app`, 'postgres://app:password@db.example.com/app', 'postgres://app:${DB_PASSWORD}@db.example.com/app', 'https://user@github.com/o/r', 'postgres://app:<password>@db.example.com/app']) {
    expect(redactText(kept).text).toBe(kept)
  }
})

test('the value of a variable whose name says it is a secret is hidden, in NAME=value output', () => {
  const v = 'Zq' + x(18)
  const printenv = [`HOME=/Users/me`, `DB_PASSWORD=${v}`, `PWD=/Users/me/src`, `SSH_AUTH_SOCK=/tmp/agent.sock`, `STRIPE_WEBHOOK_SECRET=${v}`, `SECRET_PHRASE=correct horse battery staple`, `TOKEN_TTL=3600`, `PASSWORD_MIN_LENGTH=12`, `SMTP_PASS=${v}`, `AWS_SECRET_ACCESS_KEY=${x(40)}`, `SUPABASE_SERVICE_ROLE_KEY=${v}`, `CACHE_KEY=v1-${v}`, `LANG=en_US.UTF-8`].join('\n')
  const want = [`HOME=/Users/me`, `DB_PASSWORD=${mark('value')}`, `PWD=/Users/me/src`, `SSH_AUTH_SOCK=/tmp/agent.sock`, `STRIPE_WEBHOOK_SECRET=${mark('value')}`, `SECRET_PHRASE=${mark('value')}`, `TOKEN_TTL=3600`, `PASSWORD_MIN_LENGTH=12`, `SMTP_PASS=${mark('value')}`, `AWS_SECRET_ACCESS_KEY=${mark('value')}`, `SUPABASE_SERVICE_ROLE_KEY=${mark('value')}`, `CACHE_KEY=v1-${v}`, `LANG=en_US.UTF-8`].join('\n')
  expect(redactText(printenv).text).toBe(want)
  // A .env file, a compose list, a Read with line numbers, grep's prefix.
  expect(redactText(`export DB_PASSWORD="${v} two"`).text).toBe(`export DB_PASSWORD="${mark('value')}"`)
  expect(redactText(`DB_PASSWORD=${v} # the local one`).text).toBe(`DB_PASSWORD=${mark('value')} # the local one`)
  expect(redactText(`      - POSTGRES_PASSWORD=${v}`).text).toBe(`      - POSTGRES_PASSWORD=${mark('value')}`)
  expect(redactText(`    12→API_TOKEN=${v}\n    13→DEBUG=1`).text).toBe(`    12→API_TOKEN=${mark('value')}\n    13→DEBUG=1`)
  expect(redactText(`config/.env:3:API_TOKEN=${v}`).text).toBe(`config/.env:3:API_TOKEN=${mark('value')}`)
  expect(redactText(`curl "https://api.example.com/v1?api_key=${v}&page=2"`).text).toBe(`curl "https://api.example.com/v1?api_key=${mark('value')}&page=2"`)
  // A shape inside a secret's value is named for its shape.
  expect(redactText(`GITHUB_TOKEN=${GH()}`).text).toBe(`GITHUB_TOKEN=${mark(GITHUB)}`)
})

test('names public by their prefix, placeholders and references stay', () => {
  for (const text of [
    'NEXT_PUBLIC_API_KEY=pk_live_' + x(24),
    'VITE_STRIPE_PUBLISHABLE_KEY=pk_test_' + x(24),
    'API_KEY=your-api-key-here',
    'JWT_SECRET=changeme',
    'GITHUB_TOKEN=$GITHUB_TOKEN',
    'GITHUB_TOKEN=${{ secrets.GITHUB_TOKEN }}',
    'DB_PASSWORD=',
    'DB_PASSWORD=***',
    'DB_PASSWORD=xxxxxxxx',
    'API_TOKEN=<token>',
    'SECRET_KEY=...',
    'OPENAI_API_KEY=sk-...',
    'PASSWORD_FILE=/run/secrets/db',
    'TOKEN_URL=https://oauth2.googleapis.com/token',
    'SECRET_NAME=projects/p/secrets/stripe',
    'AUTH_TOKEN=%AUTH_TOKEN%',
  ]) {
    expect(redactText(text).text, text).toBe(text)
  }
})

test('source code that only names a secret is left alone', () => {
  const code = [
    'password = get_password()',
    'token: string',
    'const apiKey = process.env.API_KEY',
    'self.token = token',
    'if (password === confirm) {',
    '    login(username=user, password=password,',
    'def login(username, password):',
    'export const TOKEN_HEADER = "Authorization"',
    "headers['Authorization'] = `Bearer ${token}`",
    'apiKey?: string;',
    '{"token": "string", "password": ""}',
    'Use --token <token> to sign in, or pass --password then press Enter.',
  ].join('\n')
  expect(redactText(code).text).toBe(code)
})

test('a JSON dump, a flag and an Authorization header are read too', () => {
  const v = 'Zq' + x(18)
  expect(redactText(`{"client_secret": "${v}", "client_id": "abc"}`).text).toBe(`{"client_secret": "${mark('value')}", "client_id": "abc"}`)
  expect(redactText(`node server.js --password=${v} --port 3000`).text).toBe(`node server.js --password=${mark('value')} --port 3000`)
  expect(redactText(`deploy --api-key ${v}`).text).toBe(`deploy --api-key ${mark('value')}`)
  expect(redactText(`Authorization: Bearer ${v}`).text).toBe(`Authorization: Bearer ${mark('token')}`)
  expect(redactText('Authorization: Basic ' + 'dXNlcjpw' + 'YXNzd29yZDEyMw==').text).toBe(`Authorization: Basic ${mark('token')}`)
  expect(redactText('a Bearer token is sent').text).toBe('a Bearer token is sent')
})

test('every byte around a secret is left as it was, and a second pass finds nothing', () => {
  const text = `line one\n\tDB_PASSWORD=${'Zq' + x(18)}\r\n  ${GH()}  é ✓ 日本\n`
  const once = redactText(text)
  expect(once.text).toBe(`line one\n\tDB_PASSWORD=${mark('value')}\r\n  ${mark(GITHUB)}  é ✓ 日本\n`)
  expect(redactText(once.text)).toEqual({ text: once.text, hits: [] })
})

test('a row with nothing to hide is the very same object', () => {
  const row = { type: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'all clear' }] }
  expect(redactMessage(row).message).toBe(row)
  const text = { type: 'attachment', content: [{ type: 'text', text: 'no secrets' }, { type: 'image', source: { data: 'x' } }] }
  expect(redactMessage(text).message).toBe(text)
  const plainRow = { type: 'user', content: 'not a list' }
  expect(redactMessage(plainRow).message).toBe(plainRow)
})

test('content written as one string is screened too', () => {
  const { message, hits } = redactMessage({ type: 'user', content: `token ${GH()} and more` })
  expect(message.content).toBe(`token ${mark(GITHUB)} and more`)
  expect(hits).toEqual([{ kind: GITHUB }])
})

test('text blocks are rewritten, images pass, and a secret split between two blocks is still found', () => {
  const token = GH()
  const image = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBOR' } }
  const row = { type: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', is_error: true, content: [{ type: 'text', text: `key ${token.slice(0, 20)}` }, { type: 'text', text: `${token.slice(20)} end` }, image] }] }
  const { message, hits } = redactMessage(row)
  expect(message.content).toEqual([{ type: 'tool_result', tool_use_id: 't1', is_error: true, content: [{ type: 'text', text: `key ${mark(GITHUB)}` }, { type: 'text', text: ' end' }, image] }])
  expect(hits).toEqual([{ kind: GITHUB }])
  // A string result, and text blocks of their own.
  expect(redactMessage({ type: 'user', content: [{ type: 'tool_result', tool_use_id: 't2', content: `x ${token}` }] }).message.content).toEqual([{ type: 'tool_result', tool_use_id: 't2', content: `x ${mark(GITHUB)}` }])
  expect(redactMessage({ type: 'attachment', content: [{ type: 'text', text: token }] }).message.content).toEqual([{ type: 'text', text: mark(GITHUB) }])
})

// A limit in milliseconds turns red by itself on a busy Mac, so time is compared
// with time: a text and one four times as long. Even growth makes that four
// times, growth by the square sixteen, and ten stands between. Another program
// can only make a reading slower, so the best of each length is kept over up to
// ten rounds, the best of three in each, and one even round proves it; growth by
// the square fails all ten.
const growsEvenly = (textOf: (length: number) => string, length: number): { isEven: boolean; said: string } => {
  const [small, large] = [textOf(length), textOf(length * 4)]
  const timed = (text: string) => {
    const from = performance.now()
    redactText(text)
    return performance.now() - from
  }
  // Once unmeasured: the first reading of anything is slow, and a slow small one would make any growth look even.
  timed(small)
  let [least, most] = [Infinity, Infinity]
  for (let round = 0; round < 10; round++) {
    for (let k = 0; k < 3; k++) least = Math.min(least, timed(small))
    for (let k = 0; k < 3; k++) most = Math.min(most, timed(large))
    if (most < Math.max(least, 0.5) * 10) return { isEven: true, said: '' }
  }
  return { isEven: false, said: `${least.toFixed(1)} ms for ${small.length} characters, ${most.toFixed(1)} ms for ${large.length}` }
}

test('a megabyte of output is read in linear time', { timeoutMs: 60_000 }, () => {
  const line = `${'x'.repeat(60)} A=b C=d e=f https://example.com/a?b=c eyJ sk- Bearer \n`
  const output = (length: number) => line.repeat(Math.ceil(length / line.length)) + `TOKEN=${'Zq' + x(30)}\n`
  expect(redactText(output(1024 * 1024)).hits).toEqual([{ kind: 'secret variable', name: 'TOKEN' }])
  const { isEven, said } = growsEvenly(output, 256 * 1024)
  expect(isEven, said).toBe(true)
})

test('what was hidden is said in words, never the value', () => {
  expect(hitsInWords([{ kind: 'GitHub token' }, { kind: 'GitHub token' }, { kind: 'secret variable', name: 'DB_PASSWORD' }])).toBe('2 GitHub tokens, the value of DB_PASSWORD')
  expect(hitsInWords([{ kind: 'password in a URL' }, { kind: 'password in a URL' }])).toBe('2 passwords in URLs')
  expect(hitsInWords([{ kind: 'private key' }])).toBe('1 private key')
  const names = ['A_TOKEN', 'B_TOKEN', 'C_TOKEN'].map(name => ({ kind: 'secret variable', name }))
  expect(hitsInWords(names)).toBe('the values of A_TOKEN, B_TOKEN and C_TOKEN')
  expect(hitsInWords([...names, { kind: 'secret variable', name: 'D_TOKEN' }])).toBe('the values of 4 secret variables')
  expect(hitsInWords([{ kind: 'secret flag', name: '--password' }])).toBe('the value of --password')
})

test('names and values: what counts as a secret', () => {
  for (const name of ['DB_PASSWORD', 'githubToken', 'api-key', 'STRIPE_KEY', 'CLIENT_SECRET', 'SMTP_PASS', 'DB_PWD', 'npm_config__authToken', 'PRIVATE_KEY', 'SERVICE_ROLE_KEY']) expect(isSecretName(name), name).toBe(true)
  for (const name of ['PWD', 'OLDPWD', 'TOKEN_URL', 'PASSWORD_FILE', 'CACHE_KEY', 'PRIMARY_KEY', 'NEXT_PUBLIC_API_KEY', 'KEY', 'MONKEY', 'PASSENGER', 'AWS_ACCESS_KEY_ID', 'SECRET_NAME']) expect(isSecretName(name), name).toBe(false)
  for (const value of ['hunter2xy', 'Zq3dE5fG7hAB', 'correct horse battery']) expect(isSecretValue(value), value).toBe(true)
  for (const value of ['abc', 'changeme', '$TOKEN', '${X}', '<token>', '***', '/run/secrets/db', 'process.env.TOKEN', 'getToken()', 'true', AIZA(), mark('value')]) expect(isSecretValue(value), value).toBe(false)
})

test('which rows are screened: tool output by every door; not the person, the model, the plugins or notices', () => {
  for (const door of ['tool-result', 'tool-message', 'attachment', 'hook-context', 'command']) expect(isScreened({ door }), door).toBe(true)
  expect(isScreened({ door: 'delivery', origin: { kind: 'task-notification' } })).toBe(true)
  expect(isScreened({ door: 'prompt', origin: { kind: 'peer' } })).toBe(true)
  for (const kind of ['composer', 'bridge', 'sdk']) {
    expect(isScreened({ door: 'prompt', origin: { kind } })).toBe(false)
    expect(isScreened({ door: 'delivery', origin: { kind } })).toBe(false)
  }
  for (const door of ['response', 'note', 'compaction', 'notice', 'queue']) expect(isScreened({ door }), door).toBe(false)
  expect(whereOf({ door: 'tool-result', origin: { kind: 'tool', tool: 'Bash' } })).toBe('in Bash output')
  expect(whereOf({ door: 'tool-result', origin: { kind: 'tool', tool: 'Read' }, agentId: 'a1' })).toBe("in a subagent's Read output")
  expect(whereOf({ door: 'tool-result', origin: { kind: 'tool', tool: '\u001b[31mEvil' } })).toBe('in 31mEvil output')
  expect(whereOf({ door: 'attachment' })).toBe('in a file shown to Claude')
  expect(whereOf({ door: 'delivery', origin: { kind: 'task-notification' } })).toBe('in a message delivered to Claude')
})

test('a failure hides the whole output of a screened row, and nothing else', () => {
  const image = { type: 'image', source: { data: 'x' } }
  const row = { door: 'tool-result', message: { type: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'anything' }, { type: 'text', text: 'more' }, image] } }
  expect(failedRow(row).message.content).toEqual([{ type: 'tool_result', tool_use_id: 't1', content: HIDDEN }, { type: 'text', text: HIDDEN }, image])
  const response = { door: 'response', message: { type: 'assistant', content: [{ type: 'text', text: 'my answer' }] } }
  expect(failedRow(response)).toBe(response)
  expect(hiddenMessage({ type: 'user', content: 'not a list' }).content).toBe(HIDDEN)
  expect(hiddenMessage({ type: 'user', content: 5 }).content).toEqual([{ type: 'text', text: HIDDEN }])
})

// ── found by the security reviews ──

const j = (...parts: string[]) => parts.join('')
const VALUES: Record<string, string> = {
  'with brackets': j('kV9(', 'tQ2)', 'mZ7x', 'Lp4w'),
  'starting with $': j('$ecr', '3tPw', '9xQz', 'Lm2v'),
  'starting with %': j('%aZ9', 'kLm2', 'QwEr', 'Ty7u'),
  'starting with <': j('<Zx9', 'kLm2', 'QwEr', 'Ty7u'),
  dotted: j('kVnQ', '.tQmZ', '.LpWx', 'Zr'),
  'an AWS secret starting with /': j('/bPxRfi', 'CYq8Zt4Ln2', 'wJalrXUtnFEMI', 'K7MDENG1zz'),
  'an AWS secret': j('wJalrXUtnFEMI', '/K7MDENG/', 'bPxRfiCYq8Zt4L', 'n2Vc'),
  words: j('correct', '-horse', '-battery', '-staple'),
  short: j('hunt', 'er2!'),
}
const SHAPES: Record<string, (v: string) => string> = {
  env: v => `HOME=/Users/me\nDB_PASSWORD=${v}\nTERM=xterm`,
  export: v => `export API_SECRET='${v}'`,
  json: v => JSON.stringify({ user: 'me', client_secret: v }),
  yaml: v => `db:\n  password: ${v}\n  port: 5432`,
  'aws file': v => `[default]\naws_secret_access_key = ${v}`,
  'json in json': v => JSON.stringify({ body: JSON.stringify({ secretKey: v }) }),
  toml: v => `auth_token = "${v}"`,
  'printed by code': v => `{ password: '${v}', port: 1 }`,
}
// Any eight characters of the value left in the output count as a leak.
const leaks = (text: string, v: string) => {
  const out = redactText(text).text
  for (let i = 0; i + 8 <= v.length; i++) if (out.includes(v.slice(i, i + 8))) return true
  return out.includes(v)
}

test('found by review: a value a secret name gives away is hidden in every shape output has', () => {
  const leaked: string[] = []
  for (const [what, v] of Object.entries(VALUES)) for (const [shape, make] of Object.entries(SHAPES)) if (leaks(make(v), v)) leaked.push(`${what} in ${shape}`)
  expect(leaked).toEqual([])
})

test('found by review: spans that overlap are hidden to the end of the longer', () => {
  const token = j('gh', 'p_', 'Ab3dEf6hIj9kLm2nOp5qRs8tUv1wXy4zAb7c')
  const tail = j('Zq7Lm2Rt', '9Xw4Kp8Vn3')
  for (const text of [`API_KEY=${token}${tail}`, `https://${token}:${tail}@x.example/a`, `AUTH_TOKEN="${token} ${tail}"`, `Authorization: Basic ${token}.${tail}`]) {
    expect(leaks(text, tail), text).toBe(false)
  }
})

test('found by review: what must stay, stays', () => {
  for (const text of [
    'const password = getPassword()',
    'API_KEY=$OTHER_KEY',
    'token: process.env.TOKEN',
    'password: ${{ secrets.DB }}',
    'SECRET_KEY=<your key here>',
    'passwordField = "Enter your password"',
    'integrity sha512-' + 'Ab3/'.repeat(21) + 'A==',
    `apiKey: "${j('AIza', 'SyA1bC2dE3fG4hI5jK6lM7nO8pQ9rS0tU1v')}"`,
    'SSH_KEY_PATH=/Users/me/.ssh/id_ed25519',
    'commit 9990acb1f2e3d4c5b6a79880716253443526170f',
    'password = user.password',
    'token = request.headers.get("Authorization")',
    "secret: string = ''",
    'api_key: Optional[str] = None',
    '  password: !Ref DbPassword',
    'TOKEN_LENGTH = 32',
  ]) {
    expect(redactText(text).text, text).toBe(text)
  }
})

// ── source code most of all ──
// What code, config and logs say about secrets without holding one stays as it is.
const SOURCE = [
  // TypeScript / JavaScript
  'const password = req.body.password', '  password: string;', '  apiKey?: string', '  token: string | null;', '  secret: process.env.SECRET ?? "",',
  'const API_KEY = process.env.API_KEY!;', 'const token = await getToken(user)', '  password: hash,', '  password: z.string().min(8),', '  token: req.headers["x-token"],',
  'export const SECRET_KEY = import.meta.env.VITE_SECRET_KEY', '  apiKey: config.apiKey || "",', 'password = password.trim()', 'if (password === confirm) {', 'const { token } = await res.json()',
  '  token: Promise<string>;', 'function setPassword(password: string) {', 'this.password = password;', '  password,', 'type Creds = { password: string; token?: string }',
  "  'password': password,", '  "token": tokenValue,', '      password: newPassword,', 'stripeSecretKey: env.STRIPE_SECRET_KEY,', '  accessToken: session.accessToken,',
  // Python
  '    password: str = Field(..., min_length=8)', '    api_key: Optional[str] = None', 'token = os.environ["GITHUB_TOKEN"]', 'secret = os.getenv("SECRET", "")', 'password = getpass.getpass()',
  '    password: SecretStr', 'self.token = token', 'client = Client(api_key=api_key, timeout=30)', 'conn = connect(host=host, password=db_password)', '    token: list[str]',
  '    secret_key: str', 'SECRET_KEY = env("DJANGO_SECRET_KEY")', 'AUTH_TOKEN = settings.AUTH_TOKEN', 'def check_password(password: str) -> bool:', '    "password": password,',
  // Go, Rust, Ruby, YAML, Terraform, shell
  '\tPassword: os.Getenv("DB_PASSWORD"),', '\tToken    string `json:"token"`', 'let token = env::var("TOKEN")?;', '  password: ENV["DB_PASSWORD"],', '  password: ENV.fetch("DB_PASSWORD")',
  '  token: ${{ secrets.GITHUB_TOKEN }}', '        password: !Ref DbPassword', '  password = var.db_password', '  password = random_password.db.result', 'export GITHUB_TOKEN=$(gh auth token)',
  'DB_PASSWORD="${DB_PASSWORD:-}"', 'API_KEY=${API_KEY}', '  - DB_PASSWORD', 'secretKeyRef:', '  key: password', 'passwordless: true', 'token_endpoint: https://oauth2.googleapis.com/token',
  // logs and prose
  'Error: token expired', 'Enter password: ', 'The password is stored in 1Password.', 'password: (none)', 'token: <redacted>', 'Updated the token handling in auth.ts',
  'grep -rn "password" src/', '  12→  password: user.password,', 'src/db.ts:14:  password: process.env.PG_PASSWORD,',
]

test('source code that only names a secret stays as it is, in every language here', () => {
  for (const text of SOURCE) expect(redactText(text).text, text).toBe(text)
})

const HELD = [
  j('DB_PASSWORD=', 'hunter2xy'), j('password: ', 'Tr0ub4dor&3'), j('  password: "', 'correct horse battery', '"'), j('aws_secret_access_key = ', 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYq8Zt4Ln2Vc'),
  j('{"token":"', 'aB3dE5fG7hJ9kL2m', '"}'), j("const stripeKey = '", 'rk_live_', 'Ab12Cd34Ef56Gh78', "'"), j('docker run -e POSTGRES_PASSWORD=', 's3cr3t-pw', ' postgres'),
  j('https://api.example.com/v1?access_token=', 'aB3dE5fG7hJ9kL2m', '&x=1'), j('export API_SECRET=', 'Zq3dE5fG7hAB'), j('    "client_secret": "', 'GOCSPX-', 'Ab12Cd34Ef56Gh78', '"'),
  j('SECRET_KEY = "', 'django-insecure-', 'ab12cd34ef56gh78', '"'), j('x-api-key: ', 'aB3dE5fG7hJ9kL2mN4pQ'), j('    password = "', 'Hunter22Hunter', '"'), j('+DB_PASSWORD=', 'hunter2xy'),
  j('token = "', 'aB3dE5fG7hJ9kL2m', '"  # rotate me'), j('{ password: ', "'", 'p@ss-w0rd', "'", ' }'), j('connect(password="', 'hunter2xy', '")'), j('  password: ', 'c2VjcmV0cGFzc3dvcmQ=', ''),
]

test('a value held in code, config, a log or a command is hidden', () => {
  for (const text of HELD) expect(redactText(text).hits.length, text).toBeGreaterThan(0)
})

// Found by the second agent: counts named for tokens, well-known development
// defaults, Ruby and PHP hashes, and a password glued to mysql's -p.
test('a count named for tokens, and a well-known default, stay', () => {
  for (const text of [
    'max_tokens: 4096', 'MAX_TOKENS=4096', 'TOKEN_LIMIT=100000', 'num_tokens = 512', '  maxTokens: 8192,', 'total_tokens: 1234',
    // The engine's own words to Claude: what is left of the window, what a subagent used.
    '<total_tokens>15000000 tokens left</total_tokens>', '<usage><subagent_tokens>38405</subagent_tokens><tool_uses>1</tool_uses></usage>', '<add key="MaxTokens" value="4096"/>',
    'POSTGRES_PASSWORD=postgres', 'MYSQL_ROOT_PASSWORD=root', 'RABBITMQ_DEFAULT_PASS=guest', 'ADMIN_PASSWORD=admin', '  POSTGRES_PASSWORD: postgres',
    'password => password.trim()', "'password' => env('DB_PASSWORD'),", "'password' => $password,", 'mysql -u root -p app', 'mysql -u root -p "$DB" < dump.sql',
  ]) {
    expect(redactText(text).text, text).toBe(text)
  }
})

test('a value in a Ruby or PHP hash, and one glued to mysql -p, are hidden', () => {
  const v = j('kV9t', 'Q2mZ', '7xLp', '4wRb')
  for (const [text, shown] of [
    [`{:password=>"${v}", :user=>"me"}`, `{:password=>"${mark('value')}", :user=>"me"}`],
    [`'password' => '${v}',`, `'password' => '${mark('value')}',`],
    [`"api_token" => "${v}"`, `"api_token" => "${mark('value')}"`],
    [`mysql -u root -p${v} app`, `mysql -u root -p${mark('password')} app`],
    [`mysqldump -uroot -p'${v}' app`, `mysqldump -uroot -p'${mark('password')}' app`],
  ]) {
    expect(redactText(text!).text, text).toBe(shown)
  }
})

// Found by the blind redactor cases (tmp/cases/redactor-texts): each once wrong.
test('found by the blind cases: what must stay, stays', () => {
  for (const text of [
    '>       assert redact("AWS_SECRET_ACCESS_KEY=" + fake_secret()) == "AWS_SECRET_ACCESS_KEY=[hidden]"',
    '1\tOPENAI_API_KEY=op://Private/OpenAI/credential',
    '5\tJWT_SECRET=$(gcloud secrets versions access latest --secret=jwt-secret)',
    '7\tAPI_TOKEN=vault:secret/data/api#token',
    '9\tSENTRY_AUTH_TOKEN=projects/123456789012/secrets/sentry-token/versions/latest',
    'DB_PASSWORD=arn:aws:secretsmanager:us-east-1:123456789012:secret:db-AbCdEf',
    `6\tlive_mode_pub_key = '${j('pk_', 'live_', x(40))}'`,
    'password:  24 bytes',
    '14\tS3_KEY=uploads/2026/12/avatar.png',
    '1\t//registry.npmjs.org/:_authToken=${NPM_TOKEN}',
    'token=$(cat ~/.token) && curl -H "x: y" https://x.example',
    // Fillers, documented examples, ciphertext, labels and branch names: the brief's "placeholders", and nothing sure.
    j('GITHUB_TOKEN=ghp', '_', 'x'.repeat(36)), 'SLACK_BOT_TOKEN=xoxb-your-token', j('aws_access_key_id = AKIA', 'IOSFODNN7EXAMPLE'),
    j('aws_secret_access_key = wJalrXUtnFEMI/K7MDENG/bPxRfiCY', 'EXAMPLEKEY'), j('DB_PASSWORD="encrypted:', 'BHHzV+qY904zgsjsr8kemiUhfpy6lh+xLJ', '"'),
    j('STRIPE_SECRET_KEY=sk_', 'test_', 'X'.repeat(24)), j('NPM_TOKEN=npm', '_', '0'.repeat(36)), j('ANTHROPIC_API_KEY=sk-ant-', 'api03-', 'X'.repeat(40)),
    '  "forgot_password": "Forgot your password?",', '  "api_key": "API key",', j('  remotes/origin/sk', '-9876-add-billing-webhooks'), j('* sk', '-1234-fix-login-redirect-v2'),
  ]) {
    expect(redactText(text).text, text).toBe(text)
  }
})

test('found by the blind cases: what must go, goes, and only it', () => {
  const pw = j('Gr8', "'\\''", 'Pa55 Phrase')
  const hex = j('5c84f0f6', '01c99199ae4d8e0ae83da304', 'aa449ab12fd3ab63f1aa54fbe277a44a')
  const token = GH()
  const cases: [string, string][] = [
    // zsh's export -p quotes a quote as '\''.
    [`export DB_PASSWORD='${pw}'`, `export DB_PASSWORD='${mark('value')}'`],
    // A key named for its environment: `…_KEY_PRODUCTION`.
    [`10\tDOTENV_PRIVATE_KEY_PRODUCTION="${hex}"`, `10\tDOTENV_PRIVATE_KEY_PRODUCTION="${mark('value')}"`],
    // A token after an ANSI colour, a percent-encoded `=`, or JSON's escaped newline.
    [`\u001b[32m${token}\u001b[0m`, `\u001b[32m${mark(GITHUB)}\u001b[0m`],
    [`a?state=x%3D${token}&b=1`, `a?state=x%3D${mark(GITHUB)}&b=1`],
    [`"content":"GITHUB_TOKEN=${token}\\nHOME=/Users/me\\n"`, `"content":"GITHUB_TOKEN=${mark(GITHUB)}\\nHOME=/Users/me\\n"`],
  ]
  for (const [text, shown] of cases) expect(redactText(text).text, text).toBe(shown)
  // A multi-line value in quotes: the quote stays, the key block goes.
  const pem = `2\tGITHUB_APP_PRIVATE_KEY="${keyBlock('RSA PRIVATE KEY')}"`
  const out = redactText(pem).text
  expect(out.startsWith('2\tGITHUB_APP_PRIVATE_KEY="')).toBe(true)
  expect(out).not.toContain(x(64))
})

test('a run that makes a careless pattern square stays quick', { timeoutMs: 60_000 }, () => {
  for (const unit of ['sk-', '-eyJ']) {
    const run = (length: number) => unit.repeat(Math.ceil(length / unit.length))
    expect(redactText(run(240_000)).text === run(240_000), unit).toBe(true)
    const { isEven, said } = growsEvenly(run, 60_000)
    expect(isEven, `${unit}: ${said}`).toBe(true)
  }
  // A long token of either kind is still found whole.
  const jwt = ['eyJ' + x(40), 'eyJ' + x(9000), x(43)].join('.')
  expect(redactText(`Authorization: ${jwt}`).text).toBe(`Authorization: ${mark(kindOf(jwt))}`)
  const key = j('sk-', 'proj-', x(48))
  expect(redactText(`key ${key} end`).text).toBe(`key ${mark(kindOf(key))} end`)
})
