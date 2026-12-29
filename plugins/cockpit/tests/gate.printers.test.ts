// Output that is secret only because of its command: what the reader makes of
// the command, and what is then hidden. No value here has a credential's shape.
import { expect, test } from 'claude-code/testing'

import { noteCommand, secretsPrinted, toldBy } from '../hooks/gate/printers'
import { hitsInWords, redactMessage, redactText } from '../hooks/gate/redact'

const V = 'velvet-harbor-42'
const MADE = 'q7' + 'Wz9LkT2vXb' + '4RmN8sJd'
const HASH = '3f9a1c2e4b5d6f70' + '8192a3b4c5d6e7f801234567'
const NOTE = '[value hidden by the cockpit]'
const after = (command: string, output: string, isError = false) => redactText(output, secretsPrinted(command), isError).text

test('a command that prints one secret and nothing else has its whole output hidden', () => {
  for (const command of [
    'op read op://v/i/password',
    'op read "op://v/i/password" 2>/dev/null',
    'op --account acme read op://v/i/credential',
    'op item get login --fields label=password --reveal',
    'printenv API_KEY',
    'cd web && mise exec -- printenv DB_PASSWORD',
    'uv run --env-file .env printenv API_KEY',
    "bash -c 'printenv API_KEY'",
    'source .env && echo $DB_PASSWORD',
    'echo "${API_KEY}"',
    'printf \'%s\\n\' "$DB_PASSWORD"',
    'echo "$API_KEY" >&2',
    'T=$(op read op://v/i/f); echo "$T"',
    'echo $(printenv API_KEY)',
    'op read op://v/i/f | tr -d "\\n" | cat',
    'op read op://v/i/f | grep . | sort',
    'op read op://v/i/f | xargs echo',
    'echo `op read op://v/i/f`',
    "bash -c 'echo $(op read op://v/i/f)'",
    'bash -c \'T=$(op read op://v/i/f); echo "$T"\'',
    'A=$(op read op://v/i/f); D=$(date); echo "$A"',
    'echo "${API_KEY%x}"',
    'echo "${API_KEY:+$API_KEY}"',
    '# don`t\necho "$(op read op://v/i/f)"',
    `${Array.from({ length: 60 }, (_, k) => `A${k}=$(date +${k})`).join('; ')}; Z=$(op read op://v/i/f); echo "$Z"`,
    'echo $(echo $(echo $(echo $(echo $(echo $(op read op://v/i/f))))))',
    'echo "${API_KEY:0:40}"',
    'op item get login --fields label=password,label=username --reveal',
    'gcloud secrets versions access latest --secret=x | jq -r .type',
    "gcloud secrets versions access latest --secret=x | jq -r 'to_entries[].value'",
    "gcloud secrets versions access latest --secret=x | jq -r 'select(has(\"pw\")) | .pw'",
    'gcloud secrets versions access latest --secret=db-pass',
    'gcloud secrets versions access latest --secret=x | jq -r .password',
    'npx firebase functions:secrets:access STRIPE_KEY',
    'firebase apphosting:secrets:access db-pass',
    'security find-generic-password -s x -w',
    'aws secretsmanager get-secret-value --secret-id x --query SecretString --output text',
    'aws ssm get-parameter --name /a/b --with-decryption --query Parameter.Value --output text',
    "kubectl get secret db -o jsonpath='{.data.password}' | base64 -d",
    'vault kv get -mount=secret -field=passcode creds',
    'doppler secrets get DB_PASSWORD --plain',
  ])
    expect(after(command, `${V}\n`), command).toBe(`${NOTE}\n`)
})

test('a secret of several lines is one secret', () => {
  const json = '{\n  "user": "a",\n\n  "pin": "velvet harbor"\n}'
  expect(redactText(json, secretsPrinted('gcloud secrets versions access latest --secret=x'))).toEqual({ text: NOTE, hits: [{ kind: 'secret a command printed' }] })
})

test('what a command says of its own accord stays readable', () => {
  expect(after('printenv API_KEY || echo "not set"', 'not set')).toBe('not set')
  expect(after('printenv API_KEY || echo "not set"', V)).toBe(NOTE)
  expect(after('echo "== key"; printenv API_KEY; echo "== done"', `== key\n${V}\n== done`)).toBe(`== key\n${NOTE}\n== done`)
  expect(after('echo "key: $API_KEY"', `key: ${V}`)).toBe(`key: ${NOTE}`)
  expect(after('echo "key: $API_KEY"', 'key:')).toBe('key:')
  expect(after('echo "key: ${API_KEY:-none here}"', 'key: none here')).toBe('key: none here')
  expect(after('cd /x && printenv API_KEY', `${V}\nShell cwd was reset to /y`)).toBe(`${NOTE}\nShell cwd was reset to /y`)
})

test('an error stays readable, and a value before it is hidden', () => {
  for (const said of ['Exit code 1\n[ERROR] 2026/12/29 12:00:00 could not read secret', '(eval):1: command not found: op', 'Exit code 44\nsecurity: SecKeychainSearchCopyNext: The specified item could not be found in the keychain.'])
    expect(after('op read op://v/i/f', said, true)).toBe(said)
  expect(after('op read op://v/i/f 2>&1 || true', '[ERROR] 2026/12/29 12:00:00 could not read secret')).toContain('could not read')
  expect(after('printenv A_TOKEN; printenv B_TOKEN', `Exit code 1\n${V}`, true)).toBe(`Exit code 1\n${NOTE}`)
})

test('beside another command’s output, only a word that looks made and stands alone is hidden', () => {
  expect(after('npm run build && printenv API_KEY', `built in 3s\ndist/index-a1b2.js\n${MADE}`)).toBe(`built in 3s\ndist/index-a1b2.js\n${NOTE}`)
  expect(after('ls; echo "key: $API_KEY"', `a.ts\nkey: ${V}`)).toBe(`a.ts\nkey: ${NOTE}`)
})

test('a filter only tells about a secret when the whole of it does', () => {
  const secret = 'gcloud secrets versions access latest --secret=x | '
  for (const filter of ["jq '{pw, type}'", "jq -r '.pw, length'", "jq -r 'to_entries[] | .value.key'", "awk '{print $0, length}'", 'awk length', "jq -r --arg type type '.pw'", 'jq -r -f keys']) expect(after(secret + filter, V), filter).toBe(NOTE)
  for (const filter of ["jq 'keys'", "jq -rc 'keys'", "jq -r '.db | keys[]'", "jq -r 'keys | join(\",\")'", "jq 'to_entries | .[] | .key'", "jq '.pw | type'", "awk '{ print length($0) }'"]) expect(after(secret + filter, 'user\nhost'), filter).toBe('user\nhost')
})

test('of a program that reads a secret and isn’t known, only a made word is hidden', () => {
  expect(after('op read op://v/i/f | docker login --password-stdin', 'Login Succeeded')).toBe('Login Succeeded')
  expect(after('op read op://v/i/f | python3 -c "import sys; print(sys.stdin.read())"', MADE)).toBe(NOTE)
})

test('what stands between two variables leads to a secret only where nothing else prints', () => {
  expect(after('D=$(date); echo "at $D key $API_KEY"', `at noon key ${V}`)).toBe(`at noon key ${NOTE}`)
  expect(after('echo "$NAME is $API_KEY"; git status', 'Your branch is up to date')).toBe('Your branch is up to date')
})

test('PowerShell’s variables are read too', () => {
  for (const command of ['Write-Output $env:API_KEY', '$env:API_KEY', 'echo "${env:API_KEY}"']) expect(redactText(V, secretsPrinted(command, true)).text, command).toBe(NOTE)
  expect(secretsPrinted('$env:HOME; echo key', true)).toBeUndefined()
})

test('a command too long to read hides what looks made', () => {
  const command = `${'A=1; '.repeat(20_000)}printenv API_KEY`
  expect(after(command, `all done\n${MADE}`)).toBe(`all done\n${NOTE}`)
})

test('a command that doesn’t print the secret itself hides nothing', () => {
  const stays: [string, string][] = [
    ['op read op://v/i/username', 'malek-admin-1'],
    ['op read --help', 'Read the value of a secret\nFlags:\n  -n, --no-newline'],
    ['op read op://v/i/f | wc -c', '16000'],
    ['op read op://v/i/f | shasum -a 256', HASH],
    ['op read op://v/i/f > key.txt; git rev-parse HEAD', HASH],
    ['op read op://v/i/f | pbcopy; git rev-parse HEAD', HASH],
    ['curl -s -H "X: $(op read op://v/i/f)" https://a.b/c', HASH],
    ['T=$(op read op://v/i/f); git rev-parse HEAD', HASH],
    ['T=$(op read op://v/i/f); H=$(git rev-parse HEAD); echo "$H"', HASH],
    ['op item get login --fields label=username,label=email --reveal', 'malek-admin-1'],
    ["echo '$(op read op://v/i/f)'", '$(op read op://v/i/f)'],
    ['gcloud secrets versions access latest --secret=x | jq keys', '[\n  "user",\n  "host"\n]'],
    ['gcloud secrets versions access latest --secret=x | jq -r "to_entries[].key"', 'user\nhost'],
    ['gcloud secrets versions access latest --secret=x | jq ".pw | length"', '16000'],
    ['gcloud secrets list', 'NAME     CREATED\ndb-pass  2026-01-01'],
    ['kubectl get secrets', 'NAME  TYPE\ndb    Opaque'],
    ['vault kv get -field=username secret/x', 'malek-admin-1'],
    ['printenv HOME', V],
    ['printenv NEXT_PUBLIC_KEY', V],
    ['echo ${#API_KEY}', '40000'],
    ['echo "key ${API_KEY:+is set}"', 'key is set'],
    ["echo '$API_KEY'", '$API_KEY'],
    ['grep -rn "printenv API_KEY" docs', `docs/a.md:3:${V}`],
  ]
  for (const [command, output] of stays) expect(after(command, output), command).toBe(output)
})

test('a result is judged by the command of its own call', () => {
  noteCommand({ tool: 'Bash', tool_use_id: 'p1', command: 'printenv API_KEY' })
  noteCommand({ tool: 'Bash', tool_use_id: 'p2', command: 'ls' })
  noteCommand({ tool: 'Bash', tool_use_id: 'p3', command: 'printenv API_KEY', run_in_background: true })
  const result = (id: string, content: unknown, more = {}) => ({ content: [{ type: 'tool_result', tool_use_id: id, content, ...more }] })
  const text = (t: string) => [{ type: 'text', text: t }]
  expect(redactMessage(result('p1', V), toldBy)).toEqual({ message: result('p1', NOTE), hits: [{ kind: 'secret a command printed' }] })
  expect(redactMessage(result('p1', text(V)), toldBy).message).toEqual(result('p1', text(NOTE)))
  expect(redactMessage(result('p1', 'Exit code 1\nno key here', { is_error: true }), toldBy).hits).toEqual([])
  for (const id of ['p2', 'p3', 'p4']) expect(redactMessage(result(id, V), toldBy).hits).toEqual([])
  // Each call leaves its own behind, and only the last ones are kept.
  for (let k = 0; k < 200; k++) noteCommand({ tool: 'Bash', tool_use_id: `q${k}`, command: 'printenv API_KEY' })
  expect(toldBy('p1')).toBeUndefined()
  expect(toldBy('q0')).toBeDefined()
})

test('the line for the person names no value', () => {
  expect(hitsInWords([{ kind: 'secret a command printed' }])).toBe('1 secret a command printed')
  expect(hitsInWords([{ kind: 'secret a command printed' }, { kind: 'secret a command printed' }])).toBe('2 secrets a command printed')
})

test('long commands and long output are read in even time', () => {
  const best = (work: () => unknown) => Math.min(...[1, 2, 3].map(() => ((from: number) => (work(), performance.now() - from))(performance.now())))
  const told = secretsPrinted('echo "key: $API_KEY"; echo "not set"')
  for (const make of [
    (n: number) => () => secretsPrinted('echo "key: $API_KEY"; '.repeat(n / 4)),
    (n: number) => () => secretsPrinted('echo $(printenv API_KEY '.repeat(n / 4) + ')'.repeat(n / 4)),
    (n: number) => () => secretsPrinted(`echo "${'${API_KEY:-'.repeat(n / 2)}"`),
    (n: number) => () => redactText('key: abc\nnot set\nfoo bar\n'.repeat(n), told),
    (n: number) => () => redactText('is '.repeat(n * 5), told),
  ])
    expect(best(make(8000))).toBeLessThan(best(make(2000)) * 12 + 40)
})
