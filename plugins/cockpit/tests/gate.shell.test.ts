// The gate's own shell reader: what a command line really runs.
import { expect, test } from 'claude-code/testing'

import { packageBin, programName, readCalls } from '../hooks/gate/calls'
import { readScript } from '../hooks/gate/shell'

const runs = (command: string) => readCalls(command).calls.map(c => [c.program, ...c.args].join(' '))

test('quotes, escapes and expansions are read as the shell reads them', () => {
  const words = (command: string) => readScript(command).items.flatMap(i => (i.kind === 'simple' ? [i.simple.words.map(w => w.text)] : []))
  expect(words(`echo 'a b' "c $D" e\\ f`)).toEqual([['echo', 'a b', 'c $D', 'e f']])
  expect(words(`printf "%s\\n" \\$HOME`)).toEqual([['printf', '%s\\n', '$HOME']])
  expect(words(`echo $'tab\\there'`)).toEqual([['echo', 'tab\there']])
  expect(words('echo a#b # a comment')).toEqual([['echo', 'a#b']])
  expect(words('echo "a\\"b"')).toEqual([['echo', 'a"b']])
})

test('lists, pipelines, subshells and substitutions each run', () => {
  expect(runs('a; b && c || d | e & f\ng')).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'g'])
  expect(runs('(a; b) && { c; }')).toEqual(['a', 'b', 'c'])
  // The innermost runs first: b, then a with b's output.
  expect(runs('echo $(a "$(b)") `c`')).toEqual(['b', 'a $(…)', 'c', 'echo $(…) `…`'])
  expect(runs('diff <(a) <(b)')).toEqual(['a', 'b', 'diff <(…) <(…)'])
  expect(runs('if a; then b; elif c; then d; else e; fi')).toEqual(['a', 'b', 'c', 'd', 'e'])
  expect(runs('while a; do b; done; until c; do d; done')).toEqual(['a', 'b', 'c', 'd'])
  expect(runs('for x in p q; do b $x; done')).toEqual(['b $x'])
  expect(runs('case $1 in\n a|b) c;;\n *) d;;\nesac')).toEqual(['c', 'd'])
  expect(runs('f() { a; }; function g { b; }')).toEqual(['a', 'b'])
  expect(runs('! a')).toEqual(['a'])
})

test('redirects and heredocs are not words; a heredoc fed to a shell runs', () => {
  expect(runs('a > out 2>&1 < in')).toEqual(['a'])
  expect(runs('a &>> log')).toEqual(['a'])
  expect(runs('cat <<EOF > notes.md\nfirebase deploy\nEOF\nb')).toEqual(['cat', 'b'])
  expect(runs("cat <<'EOF'\n$(not run)\nEOF")).toEqual(['cat'])
  expect(runs('bash <<EOF\na\nb\nEOF')).toEqual(['a', 'b'])
  expect(runs('sh <<-EOF\n\ta\n\tEOF')).toEqual(['a'])
  expect(runs('bash <<< "a b"')).toEqual(['a b'])
  expect(runs('echo "a b" | sh')).toEqual(['echo a b', 'a b'])
  expect(runs('cat <<EOF | bash\na\nEOF')).toEqual(['cat', 'a'])
})

test('prefixes, runners and nested shells unwrap to the program itself', () => {
  expect(runs('A=1 B=2 env -u C D=3 sudo -u me -E command timeout -k 5 30 nice -n 3 nohup time a b')).toEqual(['a b'])
  expect(runs('npx -y firebase-tools@14.1.0 deploy')).toEqual(['firebase deploy'])
  expect(runs('pnpm --filter web exec drizzle-kit push')).toEqual(['drizzle-kit push'])
  expect(runs('npm exec -- vercel')).toEqual(['vercel'])
  expect(runs('uv run --with x -- alembic upgrade head')).toEqual(['alembic upgrade head'])
  expect(runs('uvx --from twine twine upload')).toEqual(['twine upload'])
  expect(runs('python3.12 -m alembic upgrade head')).toEqual(['alembic upgrade head'])
  expect(runs('poetry run python manage.py migrate')).toEqual(['manage.py migrate'])
  expect(runs('mise x node@20 -- vercel --prod')).toEqual(['vercel --prod'])
  expect(runs('doppler run -p kiosk -- a')).toEqual(['a'])
  expect(runs('bash -c "a && b"')).toEqual(['a', 'b'])
  expect(runs("sh -lc 'cd x && a'")).toEqual(['a'])
  expect(runs('eval "a b"')).toEqual(['a b'])
  expect(runs('bash scripts/deploy.sh prod')).toEqual(['deploy.sh prod'])
  expect(runs('xargs -n 1 a < list')).toEqual(['a'])
  expect(runs('find . -exec a {} \\;')).toEqual(['a {}'])
  expect(runs('command -v a')).toEqual([])
  expect(readCalls('echo x | xargs a').calls.at(-1)?.hasHiddenArgs).toBe(true)
})

test('what a command sets is kept for what follows: variables, the folder, the branch', () => {
  const [call] = readCalls('export P=kiosk-prod; cd sub && Q=1 a $P ${P}').calls
  expect(call).toMatchObject({ program: 'a', args: ['kiosk-prod', 'kiosk-prod'], dir: 'sub', env: { P: 'kiosk-prod', Q: '1' } })
  expect(readCalls('cd a/b && cd ../c && x').calls[0]?.dir).toBe('a/c')
  expect(readCalls('cd /abs && x').calls[0]?.dir).toBe('/abs')
  expect(readCalls('cd && x').calls[0]?.dir).toBe('~')
  expect(readCalls('cd - && x').calls[0]?.dir).toBeNull()
  expect(readCalls('(cd a && x); y').calls.map(c => c.dir)).toEqual(['a', ''])
  expect(readCalls('git checkout -b feat && x').calls.at(-1)?.branches).toEqual(['feat'])
  expect(readCalls('git -C repo status').calls[0]?.dir).toBe('repo')
})

test('a program from a variable is dynamic; one under $HOME is not', () => {
  expect(readCalls('$BIN deploy').calls[0]).toMatchObject({ isDynamic: true, program: '' })
  expect(readCalls('"$(which a)" b').calls.at(-1)).toMatchObject({ isDynamic: true })
  expect(readCalls('$HOME/bin/a b').calls[0]).toMatchObject({ isDynamic: false, program: 'a' })
  expect(readCalls('A=x; $A b').calls[0]).toMatchObject({ isDynamic: false, program: 'x' })
})

test('a quote or bracket left open is said to be unsure', () => {
  expect(readCalls('echo "open').isUnsure).toBe(true)
  expect(readCalls("echo 'open").isUnsure).toBe(true)
  expect(readCalls('(a').isUnsure).toBe(true)
  expect(readCalls('a)').isUnsure).toBe(true)
  expect(readCalls('echo $(a').isUnsure).toBe(true)
  expect(readCalls('echo ok').isUnsure).toBe(false)
})

test("PowerShell's call operator and backtick escapes", () => {
  expect(readCalls('& firebase deploy; & "C:\\tools\\vercel.cmd" --prod', true).calls.map(c => c.program)).toEqual(['firebase', 'vercel'])
  expect(readCalls('fire`base deploy', true).calls[0]?.program).toBe('firebase')
})

test('program names: paths, extensions and package bins', () => {
  expect(programName('/opt/homebrew/bin/firebase')).toBe('firebase')
  expect(programName('C:\\tools\\Firebase.CMD')).toBe('firebase')
  expect(programName('flyctl')).toBe('fly')
  expect(programName('python3.11')).toBe('python')
  expect(packageBin('firebase-tools@latest')).toBe('firebase')
  expect(packageBin('@vscode/vsce')).toBe('vsce')
  expect(packageBin('@scope/thing@2')).toBe('thing')
  expect(packageBin('drizzle-kit')).toBe('drizzle-kit')
})

test('odd text never throws: control bytes, wide characters, deep nesting', () => {
  for (const text of ['\u0000\u001b[31m', '日本語 🚀 deploy', '$('.repeat(500), '`'.repeat(999), '<<'.repeat(300), '\\'.repeat(1001), ')'.repeat(200), 'a'.repeat(300_000)]) {
    expect(() => readCalls(text)).not.toThrow()
  }
})
