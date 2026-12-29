// mask(): every secret a command carries, by shape and by where it stands.
// Every credential here is made up and put together as the test runs, so no
// file holds a string with a real one's shape.
import { expect, test } from 'claude-code/testing'

import { shellTokens } from '../hooks/band/mask'
import { mask, plain, toolSummary } from '../hooks/model'

const x = (n: number) => 'aB3dE5fG7h'.repeat(Math.ceil(n / 10)).slice(0, n)
const gh = () => 'ghp' + '_' + x(36)

const masks = (cases: readonly [string, string][]) => {
  for (const [command, masked] of cases) expect([command, mask(command)]).toEqual([command, masked])
}

test('an assignment masks its value, however it is quoted, in any case', () => {
  masks([
    ['API_KEY=abc curl x', 'API_KEY=… curl x'],
    ['API_KEY="a b" curl x', 'API_KEY=… curl x'],
    ["api_key='a b c' curl x", 'api_key=… curl x'],
    ["TOKEN=$'a\\'b c' run", 'TOKEN=… run'],
    ['PASSWORD=a\\ b\\ c psql', 'PASSWORD=… psql'],
    ['A=1 B="two words" C=3 cmd --flag', 'A=… B=… C=… cmd --flag'],
    ['export DB_PASSWORD=hunter2', 'export DB_PASSWORD=…'],
    ['env -u HOME SECRET=x node app.js', 'env -u HOME SECRET=… node app.js'],
    ['docker run -e AWS_SECRET=x --env TOKEN=y img', 'docker run -e AWS_SECRET=… --env TOKEN=… img'],
    ['docker run --env=TOKEN=y img', 'docker run --env=TOKEN=… img'],
    ['TOKEN=$(gh auth token) gh api x', 'TOKEN=… gh api x'],
  ])
})

test('a flag that carries a secret masks its value, with = or a space, quoted or not', () => {
  masks([
    ['cli --token abc', 'cli --token …'],
    ['cli --token=abc', 'cli --token=…'],
    ['cli --password "a b" next', 'cli --password … next'],
    ["cli --passwd='a b'", 'cli --passwd=…'],
    ['cli --secret s --api-key k --access-token t --client-secret c --auth a', 'cli --secret … --api-key … --access-token … --client-secret … --auth …'],
    ['cli --github-token t --db-password p --oauth2-bearer b', 'cli --github-token … --db-password … --oauth2-bearer …'],
    ['curl -u user:pass https://x.io', 'curl -u user:… https://x.io'],
    ['curl --user user:pass https://x.io', 'curl --user user:… https://x.io'],
    ['curl --user=user:pass x', 'curl --user=user:… x'],
    ['curl -u "me:a b" x', 'curl -u "me:…" x'],
    ['git config --global user.password hunter2', 'git config --global user.password …'],
    ['aws configure set aws_secret_access_key abc', 'aws configure set aws_secret_access_key …'],
  ])
})

test('a word joined to a leading dash is a flag, judged as one', () => {
  masks([
    ['npm test -- --watch=false', 'npm test -- --watch=false'],
    ['docker login --password-stdin --username me', 'docker login --password-stdin --username me'],
    ['env -u CLOUDSDK_CORE_PROJECT gcloud x', 'env -u CLOUDSDK_CORE_PROJECT gcloud x'],
    ['git push -u origin main', 'git push -u origin main'],
  ])
})

test("a URL's user part is masked up to the last @ before the path", () => {
  masks([
    ['psql postgres://u:pw@h/db', 'psql postgres://u:…@h/db'],
    ['psql postgres://:pw@h/db', 'psql postgres://:…@h/db'],
    ['psql postgres://u:p@ss@w0rd@h:5432/db', 'psql postgres://u:…@h:5432/db'],
    ['psql postgres://u:pa/ss@h/db', 'psql postgres://u:…@h/db'],
    [`git clone https://${gh()}@github.com/o/r`, 'git clone https://…@github.com/o/r'],
    ['git clone ssh://git@github.com/o/r', 'git clone ssh://git@github.com/o/r'],
    // Unquoted, `&` ends the command, so `page=2` is an assignment of its own.
    ['curl https://x.io/a?token=abc&page=2', 'curl https://x.io/a?token=…&page=…'],
    ['curl "https://x.io/a?token=abc&page=2"', 'curl "https://x.io/a?token=…&page=2"'],
    ['curl "https://x.io/a?page=2&access_token=abc#top"', 'curl "https://x.io/a?page=2&access_token=…#top"'],
    ['curl https://maps.example.com/?key=abc', 'curl https://maps.example.com/?key=…'],
    ['npm view https://registry.npmjs.org/@types/node', 'npm view https://registry.npmjs.org/@types/node'],
    ['curl http://localhost:8080/health', 'curl http://localhost:8080/health'],
  ])
})

test("a header's value is masked to its own closing quote, and the rest stays readable", () => {
  masks([
    ['curl -H "Authorization: Bearer abc.def" https://x.io', 'curl -H "Authorization: …" https://x.io'],
    ["curl -H 'proxy-authorization: Basic dXNlcjpwYXNz' -H 'Accept: json' x", "curl -H 'proxy-authorization: …' -H 'Accept: json' x"],
    ['curl -H "Cookie: sid=1; csrf=2" -d x', 'curl -H "Cookie: …" -d x'],
    ['curl -H X-Api-Key:abc https://x.io', 'curl -H X-Api-Key:… https://x.io'],
    ['curl -H "X-Auth-Token: t" -H "Content-Type: application/json" x', 'curl -H "X-Auth-Token: …" -H "Content-Type: application/json" x'],
    ['gh api -H "Authorization: token abc" /user', 'gh api -H "Authorization: …" /user'],
  ])
})

test('Bearer and Basic values are masked wherever they stand, and words are not', () => {
  masks([
    ['echo Bearer eyJhbGciOi.abc', 'echo Bearer …'],
    ['http GET x Authorization:\\ Basic\\ dXNlcjpwYXNz', 'http GET x Authorization:…'],
    ['git commit -m "Basic usage docs"', 'git commit -m "Basic usage docs"'],
    ['git commit -m "Bearer tokens are documented"', 'git commit -m "Bearer tokens are documented"'],
  ])
})

test('secret-named values in a JSON or form body are masked', () => {
  masks([
    [`curl -d '{"password": "x y", "user": "me"}' x`, `curl -d '{"password": "…", "user": "me"}' x`],
    ['curl -d "{\\"token\\":\\"abc\\",\\"n\\":1}" x', 'curl -d "{\\"token\\":\\"…\\",\\"n\\":1}" x'],
    ["curl -d 'user=me&password=x&next=/' x", "curl -d 'user=me&password=…&next=/' x"],
    [`curl -d '{"apiKey":"k","clientSecret":"c"}' x`, `curl -d '{"apiKey":"…","clientSecret":"…"}' x`],
    [`curl -d '{"max_tokens": 100}' x`, `curl -d '{"max_tokens": 100}' x`],
  ])
})

test('every credential shape is masked wherever it stands', () => {
  const shapes = [gh(), 'gho' + '_' + x(36), 'sk' + '-ant-api03-' + x(80), 'sk' + '-proj-' + x(48), 'xoxb' + '-1234567890-' + x(24), 'AKIA' + 'ABCDEFGH23456723', 'npm' + '_' + x(36)]
  for (const token of shapes) {
    expect(mask(`echo ${token} done`)).toBe('echo … done')
    expect(mask(`git commit -m "leaked ${token}"`)).toBe('git commit -m "leaked …"')
  }
})

test('ordinary commands stay as they were written', () => {
  for (const command of [
    'npm test -- --watch=false',
    'git commit -m "fix: a=b"',
    'ls -la src/x.ts',
    'git log --oneline -5',
    'rg -n "mask\\(" hooks',
    'claude plugin test .',
    'uv run pytest -k "not slow" tests/',
    'kubectl get pods -o wide | grep api',
    'echo "a == b" && test $a = $b',
  ]) {
    expect(mask(command)).toBe(command)
  }
})

test("PowerShell's assignments are masked as a shell's are", () => {
  masks([
    ['$env:API_KEY = "a b"; npm start', '$env:API_KEY = "…"; npm start'],
    ["$Env:token='x'; run", "$Env:token='…'; run"],
    ['$env:NODE_ENV=production; npm start', '$env:NODE_ENV=…; npm start'],
  ])
})

test('a redirection before a quoted word is no flag, and mask never throws', () => {
  expect(mask("cat <<'EOF' > .env\nAPI_KEY=abc\nEOF")).toBe("cat <<'EOF' > .env\nAPI_KEY=…\nEOF")
  for (const odd of ['<', '<<', "<<'", '"$(', '`', '-e', '-e "', 'env "', '\\', '\u0000']) expect(typeof mask(odd)).toBe('string')
})

test('a command cut short mid-quote still masks: an open quote runs to the end', () => {
  masks([
    ['curl -H "Authorization: Bearer abc', 'curl -H "Authorization: …'],
    ["TOKEN='abc def", 'TOKEN=…'],
    [`curl -d '{"password": "abc`, `curl -d '{"password": "…`],
  ])
})

test('masking is idempotent: a masked command masks to itself', () => {
  const commands = [
    'curl -H"Authorization: Bearer abc.def" https://api.example.com',
    'API_KEY="a b" curl -H "Authorization: Bearer abc" https://me:pw@x.io/p?token=t --password p -u a:b',
    `curl -d '{"password": "x"}' https://${gh()}@github.com/o/r`,
    'psql postgres://u:pa/ss@h/db && PGPASSWORD=x psql',
    'echo Bearer eyJhbGciOi.abc; export A=1',
  ]
  for (const command of commands) {
    const once = mask(command)
    expect(mask(once)).toBe(once)
    expect(once).not.toContain('pw@')
  }
})

// A quadratic rule takes minutes on 100,000 characters; a linear one takes
// milliseconds. The bound is loose so a busy machine doesn't fail it.
test('masking runs in linear time on the worst inputs', { timeoutMs: 600_000 }, () => {
  const worst = [
    'a='.repeat(50_000),
    '"'.repeat(100_000),
    "'".repeat(100_000),
    '://'.repeat(33_000),
    'x://a:b/'.repeat(12_000),
    '@'.repeat(100_000),
    'a-'.repeat(50_000) + '=x',
    'password'.repeat(12_500),
    'password: '.repeat(10_000),
    'Bearer '.repeat(14_000),
    '-'.repeat(100_000),
    '--token '.repeat(12_500),
    '$('.repeat(50_000),
    '\\'.repeat(100_000),
    'https://' + ':'.repeat(99_000) + '@h',
  ]
  // Another program can only make a run slower: the best of up to ten counts.
  for (const text of worst) {
    let best = Infinity
    for (let round = 0; round < 10 && best >= 5000; round++) {
      const from = performance.now()
      mask(text)
      best = Math.min(best, performance.now() - from)
    }
    expect([text.slice(0, 12), best < 5000]).toEqual([text.slice(0, 12), true])
  }
})

test('mask first, then shorten: a token cut in half would lose its shape', () => {
  const command = `${'x'.repeat(30)} ${gh()}`
  // Shortened first, the token's shape is gone and it shows in part.
  expect(mask(plain(command, 48))).toContain('ghp' + '_')
  expect(toolSummary('Bash', { command })).not.toContain('ghp' + '_')
  expect(toolSummary('Bash', { command: 'DATABASE_URL=postgres://u:p@h/d npm test' })).toBe('Bash: DATABASE_URL=… npm test')
})

test('the shell is read as it splits words', () => {
  const words = (command: string) => shellTokens(command).map(t => (t.kind === 'word' ? t.text : `<${t.op}>`))
  expect(words('a "b c" d\\ e')).toEqual(['a', 'b c', 'd e'])
  expect(words('pytest | tail -5 && echo ok; ls &')).toEqual(['pytest', '<|>', 'tail', '-5', '<&&>', 'echo', 'ok', '<;>', 'ls', '<&>'])
  expect(words('pytest 2>&1 > out.txt')).toEqual(['pytest', '<2>&>', '1', '<>>', 'out.txt'])
  expect(words('X=$(a "b" c) y # a comment')).toEqual(['X=$(a "b" c)', 'y'])
  expect(words("echo 'open")).toEqual(['echo', 'open'])
})

// ── the known faults, each first seen failing ──

test('a flag is masked inside a quoted command, however deep it sits', () => {
  const s = 'Zq7' + 'Lm2Rt9'
  masks([
    [`bash -c "cli --token ${s} run"`, 'bash -c "cli --token … run"'],
    [`bash -lc 'mysql --password ${s} db'`, "bash -lc 'mysql --password … db'"],
    [`ssh box "deploy --api-key ${s}"`, 'ssh box "deploy --api-key …"'],
    [`ssh -p 2222 -i key.pem me@box 'API_KEY=${s} deploy'`, "ssh -p 2222 -i key.pem me@box 'API_KEY=… deploy'"],
    [`echo \`cli --token ${s}\``, 'echo `cli --token …`'],
    [`X=$(cli login --password ${s}) run`, 'X=… run'],
    [`echo "$(cli --token ${s})"`, 'echo "$(cli --token …)"'],
    [`docker exec app sh -c "curl -u me:${s} x"`, 'docker exec app sh -c "curl -u me:… x"'],
  ])
  // A message is no command: what it says stays as written.
  masks([['git commit -m "fix: a=b"', 'git commit -m "fix: a=b"']])
})

test('a line that goes on carries its flag to the value on the next line', () => {
  const s = 'Zq7' + 'Lm2Rt9'
  masks([
    [`cli --password \\\n  ${s}`, 'cli --password \\\n  …'],
    [`cli --password \\\r\n  ${s}`, 'cli --password \\\r\n  …'],
    [`cli --pass\\\nword ${s}`, 'cli --pass\\\nword …'],
  ])
})

test('a quoted assignment is masked to its own closing quote', () => {
  masks([
    ['docker run -e "API_TOKEN=first rest" app', 'docker run -e "API_TOKEN=…" app'],
    ["env 'SECRET=a b c' cmd", "env 'SECRET=…' cmd"],
  ])
})

test('an escaped quote does not end a JSON value', () => {
  masks([[`curl -d '{"password":"a\\"rest"}' x`, `curl -d '{"password":"…"}' x`]])
})

test('an empty value takes nothing after it', () => {
  masks([
    ['API_KEY= npm start', 'API_KEY= npm start'],
    ['deploy --token= --verbose', 'deploy --token= --verbose'],
  ])
})

test('an address keeps its host', () => {
  const token = 'ghs' + '_' + 'Tv3d'.repeat(9)
  masks([
    ['redis-cli -u redis://:pw@localhost:6379/0 ping', 'redis-cli -u redis://:…@localhost:6379/0 ping'],
    [`git clone https://x-access-token:${token}@github.com/o/r.git`, 'git clone https://x-access-token:…@github.com/o/r.git'],
  ])
})

test('a search for a name is not the name', () => {
  for (const command of ["rg -n 'Authorization:' src", "git grep -n 'api_key=' -- '*.py'", 'grep -rn "password:" config/']) expect(mask(command)).toBe(command)
})

test("a program's own short secret flags are masked, and only that program's", () => {
  const s = 'Zt8q' + 'LmP2vR'
  masks([
    [`curl -uada:${s} https://x.io`, 'curl -uada:… https://x.io'],
    [`sshpass -p ${s} ssh me@host`, 'sshpass -p … ssh me@host'],
    [`mysql -u root -p${s} app`, 'mysql -u root -p… app'],
    [`docker login -u me -p ${s} ghcr.io`, 'docker login -u me -p … ghcr.io'],
    [`redis-cli -h cache -a ${s} ping`, 'redis-cli -h cache -a … ping'],
    [`gh secret set API_KEY --body ${s} --repo o/r`, 'gh secret set API_KEY --body … --repo o/r'],
    [`kubectl create secret generic x --from-literal=password=${s}`, 'kubectl create secret generic x --from-literal=password=…'],
  ])
  for (const command of ['mkdir -p src/x', 'docker run -p 8080:80 img', 'mysql -p app', 'git commit -a -m x', 'redis-cli -h cache ping']) expect(mask(command)).toBe(command)
})

// ── the faults open at febcbf1, each first seen failing ──

const S = () => ['Zq7', 'Lm2', 'Rt9', 'Xw4', 'Kp8'].join('')

test('1. a name with blanks round its = takes the value past them', () => {
  const s = S()
  masks([
    [`cat > c.ini <<EOF\npassword = ${s}\nEOF`, 'cat > c.ini <<EOF\npassword = …\nEOF'],
    [`psql -c "ALTER ROLE me SET password = '${s}'"`, `psql -c "ALTER ROLE me SET password = '…'"`],
    [`yq '.password = "${s}"' f.yml`, `yq '.password = "…"' f.yml`],
  ])
  // With no blank before the sign, an empty value still takes nothing after it.
  masks([['API_KEY= npm start', 'API_KEY= npm start']])
})

test('2. a flag joined to a quoted value, joined flags, and curl -b', () => {
  const s = S()
  masks([
    [`mysql -p'a ${s}' db`, "mysql -p'…' db"],
    [`mysql -p"${s}" db`, 'mysql -p"…" db'],
    [`mysql -p'a;${s}' db`, "mysql -p'…' db"],
    [`curl -u'me:${s}' x`, "curl -u'me:…' x"],
    [`curl -su me:${s} x`, 'curl -su me:… x'],
    [`curl -fsSLuada:${s} x`, 'curl -fsSLuada:… x'],
    [`curl -b "session=${s}" x`, 'curl -b … x'],
    [`curl -b"session=${s}" x`, 'curl -b"…" x'],
    [`sshpass -p'${s}' ssh box`, "sshpass -p'…' ssh box"],
  ])
  for (const command of ['git push -u origin main', 'mysql -p app', 'ls -la src/x.ts', 'tar -xzf a.tgz']) expect(mask(command)).toBe(command)
})

test('3. a program behind another, or named by its path, keeps its secret flags', () => {
  const s = S()
  masks([
    [`sudo sshpass -p ${s} ssh box`, 'sudo sshpass -p … ssh box'],
    [`sudo -u ops /usr/bin/sshpass -p ${s} ssh box`, 'sudo -u ops /usr/bin/sshpass -p … ssh box'],
    [`docker exec -it r redis-cli -a ${s} ping`, 'docker exec -it r redis-cli -a … ping'],
    [`kubectl exec -it pod -- redis-cli -a ${s} ping`, 'kubectl exec -it pod -- redis-cli -a … ping'],
    [`time docker login -u me -p ${s}`, 'time docker login -u me -p …'],
    [`helm registry login x -u me -p ${s}`, 'helm registry login x -u me -p …'],
    [`${'sudo '.repeat(40)}sshpass -p ${s} ssh h`, `${'sudo '.repeat(40)}sshpass -p … ssh h`],
  ])
  // Another program's -p and -a mean nothing secret.
  for (const command of ['sudo mkdir -p /opt/x', 'docker exec r ls -a', 'time npm run build']) expect(mask(command)).toBe(command)
})

test('4. a header word that goes on after its quote ends', () => {
  const s = S()
  masks([
    [`curl -H "Authorization: Bearer "${s} x`, 'curl -H "Authorization: Bearer "… x'],
    [`curl -H 'X-Api-Key: '${s} x`, "curl -H 'X-Api-Key: '… x"],
  ])
})

test('9. a quoted secret name, then a colon, is one wherever it stands', () => {
  const v = 'hunter' + '2word'
  masks([
    [`curl -d @- https://x.io/login <<'E'\n{"password":"${v}"}\nE`, `curl -d @- https://x.io/login <<'E'\n{"password":"…"}\nE`],
    [`gh api /x --input - <<< '{"user":"me","db_password":"${v}"}'`, `gh api /x --input - <<< '{"user":"me","db_password":"…"}'`],
    [`curl --json '{"passwords":["${v}","b"]}' x`, `curl --json '{"passwords":[…]}' x`],
    [`curl -d "{\\"password\\":\\"a \\\\\\"${v}\\"}" x`, 'curl -d "{\\"password\\":\\"…\\"}" x'],
    [`ruby -e 'x(:password => "${v}")'`, `ruby -e 'x(:password => "…")'`],
    [`sed -i 's/password: .*/password: ${v}/' f.yml`, "sed -i 's/password: … …' f.yml"],
  ])
  // A count is not a list of secrets, and a search for a name is not the name.
  for (const command of [`curl -d '{"max_tokens": 100}' x`, `grep '"password":' config.json`]) expect(mask(command)).toBe(command)
})

test('9. a reference to a secret holds none, and stays', () => {
  for (const command of [
    'ERROR: (gcloud.secrets.versions.access) Permission denied on secret: projects/123/secrets/DB_URL/versions/latest',
    'gcloud run deploy api --set-secrets=DB_URL=projects/123/secrets/DB_URL/versions/latest',
    'DB_PASSWORD=op://kiosk/db/password op run -- ./migrate.sh',
    'mysql --password="$MYSQL_PASSWORD" -h db app',
    'docker run -e API_TOKEN=${API_TOKEN} -e GITHUB_TOKEN=$GH_TOKEN app',
    'export TOKEN=$GITHUB_TOKEN',
    'curl -H "Authorization: Bearer $TOKEN" https://x.io',
    'curl -H "Authorization: Bearer "$TOKEN https://x.io',
    'curl -d "{\\"password\\": \\"$DB_PASSWORD\\"}" https://x.io',
  ]) {
    expect(mask(command)).toBe(command)
  }
  // A value that only starts like one is a value.
  masks([['export TOKEN=$GH_TOKEN-x9Q', 'export TOKEN=…']])
})

test('the second net covers a value by its look, wherever it stands', () => {
  const s = S()
  masks([
    [`security add-generic-password -a me -s svc -w ${s}`, 'security add-generic-password -a me -s svc -w …'],
    [`vault login ${s}`, 'vault login …'],
    [`echo ${s} | docker login -u me --password-stdin`, 'echo … | docker login -u me --password-stdin'],
    [`az login --service-principal -u app -p ${s} --tenant t`, 'az login --service-principal -u app -p … --tenant t'],
    [`some-new-cli connect --with ${s}`, 'some-new-cli connect --with …'],
    // A hash too many costs little: it is text on a screen.
    ['docker pull app@sha256:4f53cda18c2baa0c0354bb5f9a3ecbe5', 'docker pull app@sha256:…'],
  ])
  // Words, versions, dates, identifiers and UUIDs stay; so does a commit id in a git command.
  for (const command of [
    'git show 3f2a9c1e8b7d4a5b6c7d8e9f0a1b2c3d4e5f6a7b',
    'git rebase -i 3f2a9c1e8b7d',
    'cat ~/.claude/projects/550e8400-e29b-41d4-a716-446655440000.jsonl',
    'node20 --input-type=module utf8 getUser2 base64encode Windows11Pro handleOAuth2Callback',
    'pip install torch==2.1.0+cu121 numpy-1.26.4-cp311-cp311-macosx_14_0_arm64.whl',
    'kubectl logs api-7d9f8b6c5d-x2k4p',
    'date -d 20241225T103000Z',
  ]) {
    expect(mask(command)).toBe(command)
  }
})

// Known fault 11. A text sixteen times as long takes sixteen times as long
// when the rule is linear, and 256 times when it grows by the square, as these
// two did at febcbf1. The best of three of each, taken in turn so a busy
// machine slows both alike; a limit of 100 leaves room for its pauses.
test('11. a run of PowerShell assignments and of -u flags masks in linear time', { timeoutMs: 120_000 }, () => {
  const time = (text: string) => {
    const from = performance.now()
    mask(text)
    return performance.now() - from
  }
  for (const [unit, count] of [['$env:a=x', 2_000], ['-u a ', 2_000], ['--user a ', 1_500]] as const) {
    let one = Infinity
    let sixteen = Infinity
    for (let round = 0; round < 3; round++) {
      one = Math.min(one, time(unit.repeat(count)))
      sixteen = Math.min(sixteen, time(unit.repeat(count * 16)))
    }
    // A floor for the short one: a few milliseconds measure the clock more than the rule.
    expect([unit, sixteen / Math.max(5, one) < 100]).toEqual([unit, true])
  }
})

test('passwords that no sign follows: SQL, a .netrc line, a written-out line break', () => {
  const v = 'hunter' + '-two'
  masks([
    [`psql -c "CREATE ROLE app LOGIN WITH PASSWORD '${v}'"`, `psql -c "CREATE ROLE app LOGIN WITH PASSWORD '…'"`],
    [`mysql -e "ALTER USER 'app'@'%' IDENTIFIED BY '${v}'"`, `mysql -e "ALTER USER 'app'@'%' IDENTIFIED BY '…'"`],
    [`cat >> ~/.netrc <<'EOF'\nmachine api.x.io login ada password ${v}\nEOF`, "cat >> ~/.netrc <<'EOF'\nmachine api.x.io login ada password …\nEOF"],
    [`printf 'host=github.com\\npassword=${v}\\n' | git credential approve`, "printf 'host=github.com\\npassword=…\\n' | git credential approve"],
  ])
  // curl reads cookies from a file when its value holds no `=`.
  for (const command of ['curl -b cookies.txt -c cookies.txt https://x.io', 'git commit -m "update the password page"']) expect(mask(command)).toBe(command)
})

// Found with the other areas merged: sshpass's -p was read as the -p of the
// command it runs, and the word after "token:" in a provider's error was
// taken for a token.
test("the command sshpass runs keeps its own flags, and a sentence after a colon stays", () => {
  const s = S()
  masks([
    [`sshpass -p ${s} ssh -p 2222 box`, 'sshpass -p … ssh -p 2222 box'],
    [`sudo sshpass -p ${s} ssh -p 22 h`, 'sudo sshpass -p … ssh -p 22 h'],
    ['password: hunter', 'password: …'],
  ])
  for (const said of ['token: could not be minted', 'Error: token: missing', 'secret: not found']) expect(mask(said)).toBe(said)
})
