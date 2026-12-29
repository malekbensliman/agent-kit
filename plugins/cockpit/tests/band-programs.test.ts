// A program's own way of taking a password, wherever the program stands in a
// command: behind a shell's keyword, a runner nobody listed, or in a quoted
// word that another program runs. Each test failed before its rule. Every
// password here is a plain word, which only its place gives away, and is put
// together as the test runs.
import { expect, test } from 'claude-code/testing'

import { looksMade } from '../hooks/band/mask'
import { mask } from '../hooks/model'

const pw = 'hunter' + 'two'

const masks = (cases: readonly [string, string][]) => {
  for (const [command, masked] of cases) {
    expect([command, mask(command)]).toEqual([command, masked])
    expect([masked, mask(masked)]).toEqual([masked, masked])
  }
}
const stays = (texts: readonly string[]) => masks(texts.map(text => [text, text]))
const hides = (commands: readonly string[]) => {
  for (const command of commands) {
    expect([command, mask(command).includes(pw)]).toEqual([command, false])
    expect([command, mask(mask(command))]).toEqual([command, mask(command)])
  }
}

test("a program behind a shell's keyword keeps its secret flags", () => {
  masks([
    [`for h in a b; do sshpass -p ${pw} ssh $h uptime; done`, 'for h in a b; do sshpass -p … ssh $h uptime; done'],
    [`while read h; do mysql -p${pw} -h $h -e x; done < hosts`, 'while read h; do mysql -p… -h $h -e x; done < hosts'],
    [`if sshpass -p ${pw} ssh box true; then echo up; fi`, 'if sshpass -p … ssh box true; then echo up; fi'],
    [`if ! mysql -p${pw} -e x; then echo down; fi`, 'if ! mysql -p… -e x; then echo down; fi'],
    [`until docker login -p ${pw} reg; do sleep 1; done`, 'until docker login -p … reg; do sleep 1; done'],
    [`test -f x && { redis-cli -a ${pw} ping; }`, 'test -f x && { redis-cli -a … ping; }'],
    [`if true; then :; else sshpass -p ${pw} ssh box; fi`, 'if true; then :; else sshpass -p … ssh box; fi'],
    [`if a; then b; elif redis-cli -a ${pw} ping; then c; fi`, 'if a; then b; elif redis-cli -a … ping; then c; fi'],
    [`! sshpass -p ${pw} ssh box`, '! sshpass -p … ssh box'],
    // Behind a keyword ssh's own port is still a port.
    [`for h in a b; do sshpass -p ${pw} ssh -p 2222 $h uptime; done`, 'for h in a b; do sshpass -p … ssh -p 2222 $h uptime; done'],
  ])
})

test('a program behind a runner nobody listed keeps its secret flags', () => {
  hides([
    `mise exec -- sshpass -p ${pw} ssh box`,
    `mise exec -- mysql -p${pw} db`,
    `mise x -- redis-cli -a ${pw} ping`,
    `uv run redis-cli -a ${pw} ping`,
    `npx redis-cli -a ${pw} ping`,
    `op run -- mysql -p${pw}`,
    `aws-vault exec p -- docker login -p ${pw} reg`,
    `docker compose run --rm db mysql -p${pw}`,
    `docker run --rm -it mysql:8 mysql -h db -p${pw}`,
    `kubectl run c --rm -it --image=redis -- redis-cli -a ${pw}`,
    `watch -n 5 redis-cli -a ${pw} info`,
    `strace -f sshpass -p ${pw} ssh box`,
    `setsid sshpass -p ${pw} ssh box`,
    `flock /tmp/l sshpass -p ${pw} ssh box`,
    `parallel sshpass -p ${pw} ssh {} uptime ::: a b`,
    `script -q /dev/null sshpass -p ${pw} ssh box`,
    `arch -arm64 sshpass -p ${pw} ssh box`,
    `eval sshpass -p ${pw} ssh box`,
    `some-new-runner --flag value /usr/local/bin/sshpass -p ${pw} ssh box`,
    `ssh box -- mysql -p${pw}`,
    `ssh -p 2222 box -- docker login -p ${pw} reg`,
  ])
  masks([
    [`mise exec -- mysql -p${pw} db`, 'mise exec -- mysql -p… db'],
    [`docker run --rm -it mysql:8 mysql -h db -p${pw}`, 'docker run --rm -it mysql:8 mysql -h db -p…'],
  ])
  // An argument that bears a program's name takes nothing from the program before it.
  masks([
    [`redis-cli -h docker -a ${pw} ping`, 'redis-cli -h docker -a … ping'],
    [`mysql -h redis-cli -p${pw} shop`, 'mysql -h redis-cli -p… shop'],
    [`sshpass -p ${pw} ssh -p 2222 box ls`, 'sshpass -p … ssh -p 2222 box ls'],
  ])
  stays(['mise exec -- npm test', 'uv run pytest -p no:cacheprovider', 'ssh -p 2222 box -- ls -la', 'echo mysql and redis-cli are installed', 'git log -p abc1234def5678'])
})

test('a quoted word that names such a program is read as a command', () => {
  masks([
    [`rsync -e "sshpass -p ${pw} ssh" a box:`, 'rsync -e "sshpass -p … ssh" a box:'],
    [`rsync --rsh='sshpass -p ${pw} ssh -p 2222' a box:`, "rsync --rsh='sshpass -p … ssh -p 2222' a box:"],
    [`tool --run "mysql -p${pw} shop"`, 'tool --run "mysql -p… shop"'],
    [`tmux send-keys 'redis-cli -a ${pw} ping' Enter`, "tmux send-keys 'redis-cli -a … ping' Enter"],
  ])
  // In single quotes that no shell is known to read again, a `$` is still the value itself.
  masks([[`tool --run 'mysql -p$ummer shop'`, "tool --run 'mysql -p… shop'"]])
  stays(['git commit -m "fix: mysql and docker notes"', "echo 'curl is a program'"])
})

test('more programs with a password of their own: ssh-keygen, htpasswd, sqlplus, lftp and their like', () => {
  masks([
    [`ssh-keygen -N ${pw} -f k`, 'ssh-keygen -N … -f k'],
    [`ssh-keygen -p -P ${pw} -N "${pw}" -f k`, 'ssh-keygen -p -P … -N … -f k'],
    [`htpasswd -bc f me ${pw}`, 'htpasswd -bc f me …'],
    [`htpasswd -nb me ${pw}`, 'htpasswd -nb me …'],
    [`sqlplus me/${pw}@db`, 'sqlplus me/…@db'],
    [`sqlplus -s me/${pw}@//h:1521/svc @run.sql`, 'sqlplus -s me/…@//h:1521/svc @run.sql'],
    [`lftp -u me,${pw} host`, 'lftp -u me,… host'],
    [`smbclient //h/s -U me%${pw}`, 'smbclient //h/s -U me%…'],
    [`mosquitto_pub -u me -P ${pw} -t t -m m`, 'mosquitto_pub -u me -P … -t t -m m'],
    [`mycli -u me -p ${pw} shop`, 'mycli -u me -p … shop'],
    [`mysqlsh -u me -p${pw}`, 'mysqlsh -u me -p…'],
    [`rar a -p${pw} a.rar f`, 'rar a -p… a.rar f'],
    [`unrar x -hp${pw} a.rar`, 'unrar x -hp… a.rar'],
    [`pdftk a.pdf input_pw ${pw} output b.pdf`, 'pdftk a.pdf input_pw … output b.pdf'],
    [`ipmitool -H h -U me -P ${pw} chassis status`, 'ipmitool -H h -U me -P … chassis status'],
    [`snmpget -v3 -u me -A ${pw} -X ${pw} host oid`, 'snmpget -v3 -u me -A … -X … host oid'],
    [`setenv TOKEN ${pw}`, 'setenv TOKEN …'],
    [`<password>${pw}</password>`, '<password>…</password>'],
    [`<db><apiKey>${pw}</apiKey><host>db.local</host></db>`, '<db><apiKey>…</apiKey><host>db.local</host></db>'],
  ])
  stays(['sqlplus /nolog', 'sqlplus / as sysdba', 'ssh-keygen -t ed25519 -f k', 'htpasswd -c f me', 'setenv EDITOR vim', '<name>cockpit</name>', 'rar a -r a.rar src', 'lftp -u me host'])
})

test('the second net joins a made value across single - and _', () => {
  const made = ['Zq7Lm', '2Rt9X', 'w4Kp8', 'Aa11']
  masks([
    [`tool ${made.join('-')}`, 'tool …'],
    [`tool ${made.join('_')} next`, 'tool … next'],
  ])
  expect(looksMade(made.join(''))).toBe(true)
  stays([
    'open Report-Q3-2025_Final.pdf',
    'cd My-App_v2-Build7',
    'cat 3f2a1b4c-9d8e-4f7a-8b6c-1d2e3f4a5b6c.json',
    'cat 3F2A1B4C-9D8E-4F7A-8B6C-1D2E3F4A5B6C.json',
    'kubectl logs web-7d9f8b6c5-x2k9p',
    'tar xf node-v20.11.1-darwin-arm64.tar.gz',
    'ls backup-2026-12-25T10-00-00Z',
    'gcloud run deploy api-v2 --region us-east1',
  ])
})

test('-u and --user hide a password only where one can stand', () => {
  stays([
    'date -u +%H:%M',
    'docker run -u 1000:1000 -v $PWD:/w img',
    'docker run --user node:node img',
    'docker exec -u www-data:www-data app ls',
    'rsync -u me@host:/var/www/ .',
    'sort -u a:b',
    'git push -u origin feature:main',
    'tool -u 501:20 run',
    'tool -u me@host:/srv/www',
    'diff -u a:1 b:1',
  ])
  masks([
    [`curl -u me:${pw} https://x.io`, 'curl -u me:… https://x.io'],
    [`curl -u me@x.io:${pw} https://x.io`, 'curl -u me@x.io:… https://x.io'],
    [`curl -u me:/${pw} https://x.io`, 'curl -u me:… https://x.io'],
    [`curl --user=me:${pw} https://x.io`, 'curl --user=me:… https://x.io'],
    [`curl --proxy-user me:${pw} https://x.io`, 'curl --proxy-user me:… https://x.io'],
    [`curl -ume:${pw} https://x.io`, 'curl -ume:… https://x.io'],
    [`http -a me:${pw} get x.io`, 'http -a … get x.io'],
    // A program nobody listed may take one: it stays hidden.
    [`newtool -u me:${pw} sync`, 'newtool -u me:… sync'],
    [`newtool --user me:${pw}`, 'newtool --user me:…'],
    [`mise exec -- curl -u me:${pw} https://x.io`, 'mise exec -- curl -u me:… https://x.io'],
  ])
})

test('a long row of programs, quoted commands, elements and joined values masks in even time', { timeoutMs: 300_000 }, () => {
  for (const unit of ['mysql ', 'mysql -px ', '"mysql -px" ', 'x "sshpass -p a ssh" ', 'do sshpass -p x ssh b; ', 'htpasswd -b f u p ', 'sqlplus a/b@c ', '-u a,b ', '<password>x</password>', '<a>', 'Zq7Lm-2Rt9X-', 'Aa1-Bb2_']) {
    const time = (n: number) => {
      const text = unit.repeat(n)
      const started = performance.now()
      mask(text)
      return performance.now() - started
    }
    let isEven = false
    for (let round = 0; round < 10 && !isEven; round++) isEven = time(4000) < 10 * Math.max(3, time(1000))
    expect([unit, isEven]).toEqual([unit, true])
  }
})

// Known fault 23: four claims of a review of c42903a, each with a plain word.
test('23a. a name after `$` or `${` is still a name: only a path after its colon is none', () => {
  masks([
    [`pwsh -c '$password = "${pw}"'`, `pwsh -c '$password = "…"'`],
    [`$password="${pw}"`, '$password="…"'],
    [`php -r '$db_password = "${pw}"; run();'`, `php -r '$db_password = "…"; run();'`],
    [`perl -e '$PASSWORD="${pw}"; print 1'`, `perl -e '$PASSWORD="…"; print 1'`],
    [`echo \${DB_PASSWORD:-${pw}}`, 'echo ${DB_PASSWORD:-…}'],
    [`: \${DB_PASSWORD:=${pw}}`, ': ${DB_PASSWORD:=…}'],
    [`run --x \${API_TOKEN-${pw}}`, 'run --x ${API_TOKEN-…}'],
    [`run \${API_TOKEN:+${pw}}`, 'run ${API_TOKEN:+…}'],
    [`run "\${API_TOKEN:?${pw} is not set}"`, 'run "${API_TOKEN:?…}"'],
    [`$env:DB_PASSWORD = "${pw}"`, '$env:DB_PASSWORD = "…"'],
    [`$h{password} = "${pw}"`, '$h{password} = "…"'],
    [`$config['api_key'] = '${pw}'`, "$config['api_key'] = '…'"],
    [`os.environ["DB_PASSWORD"] = "${pw}"`, 'os.environ["DB_PASSWORD"] = "…"'],
  ])
  stays([
    'docker run -v $PWD:/w -u 1000:1000 node:22 npm test',
    'docker run -v ${PWD}:/w --rm img',
    'echo ${PORT:-8080}',
    'echo ${HOME:-/root}/x',
    'echo $PWD:$HOME/bin:~/bin',
    'echo $PWD/bin:$PATH',
    'echo ${DB_PASSWORD} ${API_TOKEN:-}',
  ])
})

test('23b. behind a runner or an interpreter -u may carry a password: only its value says it holds none', () => {
  masks([
    [`python call.py -u bob:${pw} https://api.example.com`, 'python call.py -u bob:… https://api.example.com'],
    [`python -m httpie -a bob:${pw} https://api.example.com`, 'python -m httpie -a … https://api.example.com'],
    [`node call.js -u bob:${pw}`, 'node call.js -u bob:…'],
    [`bash deploy.sh -u bob:${pw}`, 'bash deploy.sh -u bob:…'],
    [`uv run call.py -u bob:${pw}`, 'uv run call.py -u bob:…'],
    [`npm run call -- -u bob:${pw}`, 'npm run call -- -u bob:…'],
    [`docker run --rm curlimages/curl -u bob:${pw} https://x.example.com`, 'docker run --rm curlimages/curl -u bob:… https://x.example.com'],
    [`docker exec web curl -u bob:${pw} https://x.example.com`, 'docker exec web curl -u bob:… https://x.example.com'],
    [`kubectl exec pod -- curl -u bob:${pw} https://x.example.com`, 'kubectl exec pod -- curl -u bob:… https://x.example.com'],
    [`podman run alpine/httpie -u bob:${pw}`, 'podman run alpine/httpie -u bob:…'],
    [`sudo -u deploy tool -u bob:${pw}`, 'sudo -u deploy tool -u bob:…'],
  ])
  stays([
    'docker exec -u www-data:www-data web ls',
    'docker run -u node:node img npm test',
    'docker run -u 1000:1000 img',
    'python -u train.py',
    'node -u x.js',
    'bash -u run.sh',
    'kubectl exec -it pod -- ls -la',
    'chown -R node:node .',
    'rsync -u a:b c',
    'git push -u origin feat/x',
    'sort -u a:b',
  ])
})

test('23c. a connect string is one in quotes too', () => {
  masks([
    [`sqlplus scott/${pw}@db.example.com/orcl`, 'sqlplus scott/…@db.example.com/orcl'],
    [`sqlplus "scott/${pw}@db.example.com/orcl"`, 'sqlplus "scott/…@db.example.com/orcl"'],
    [`sqlplus 'scott/${pw}@db.example.com/orcl'`, "sqlplus 'scott/…@db.example.com/orcl'"],
    [`sqlplus -s "scott/${pw}@//db.example.com:1521/orcl" @run.sql`, 'sqlplus -s "scott/…@//db.example.com:1521/orcl" @run.sql'],
    [`sqlplus "sys/${pw}@db as sysdba"`, 'sqlplus "sys/…@db as sysdba"'],
    [`sqlplus "sys/${pw} as sysdba"`, 'sqlplus "sys/… as sysdba"'],
    [`rman target "sys/${pw}@db"`, 'rman target "sys/…@db"'],
  ])
  stays(['sqlplus /nolog', 'sqlplus "/ as sysdba"', 'ls src/app@2x.png', 'sqlplus me@db @scripts/run.sql'])
})

test('23d. a user joined to its flag, with whatever sign its program writes before the password', () => {
  masks([
    [`smbclient //srv/share -Ume%${pw}`, 'smbclient //srv/share -Ume%…'],
    [`smbclient //srv/share -U me%${pw}`, 'smbclient //srv/share -U me%…'],
    [`smbclient //srv/share "-Ume%${pw}"`, 'smbclient //srv/share "-Ume%…"'],
    [`rpcclient -Ume%${pw} srv`, 'rpcclient -Ume%… srv'],
    [`lftp -ume,${pw} ftp.example.com`, 'lftp -ume,… ftp.example.com'],
    [`lftp -u me,${pw} ftp.example.com`, 'lftp -u me,… ftp.example.com'],
    [`curl -ume:${pw} https://x.example.com`, 'curl -ume:… https://x.example.com'],
    // A flag wholly in quotes is still a flag.
    [`mysql '-p${pw}' shop`, "mysql '-p…' shop"],
    [`sshpass "-p${pw}" ssh box`, 'sshpass "-p…" ssh box'],
    [`curl "-ume:${pw}" https://x.example.com`, 'curl "-ume:…" https://x.example.com'],
  ])
  stays(['smbclient -L //srv -U me', 'lftp -u me ftp.example.com', 'pip install -U pip', 'echo "-u is a flag"'])
})

// Known fault 26: claims of a review of f35f006.
test("26a. curl's -U is the proxy's login: joined, apart, or last in a bundle of short flags", () => {
  masks([
    [`curl -U me:${pw} -x http://proxy:8080 https://x.example`, 'curl -U me:… -x http://proxy:8080 https://x.example'],
    [`curl -Ume:${pw} -x p:1 https://x.example`, 'curl -Ume:… -x p:1 https://x.example'],
    [`curl --proxy-user me:${pw} -x p:1 https://x.example`, 'curl --proxy-user me:… -x p:1 https://x.example'],
    [`curl -sU me:${pw} https://x.example`, 'curl -sU me:… https://x.example'],
    [`curl -sUme:${pw} https://x.example`, 'curl -sUme:… https://x.example'],
    [`env A=1 curl -U 'me:${pw}' https://x.example`, "env A=… curl -U 'me:…' https://x.example"],
    [`sudo curl -U "me:${pw}" https://x.example`, 'sudo curl -U "me:…" https://x.example'],
  ])
  stays(['psql -U app -h db.example.com', 'pip install -U requests', 'git diff -U5 HEAD', 'psql -Uapp:x shop'])
})

test('26b. a default that holds a brace ends at the brace that closes it', () => {
  masks([
    [`echo \${DB_PASSWORD:-\${OTHER}${pw}}`, 'echo ${DB_PASSWORD:-…}'],
    [`echo \${DB_PASSWORD:-\${OTHER:-${pw}}}`, 'echo ${DB_PASSWORD:-…}'],
    [`echo \${DB_PASSWORD:-ab\\}${pw}}`, 'echo ${DB_PASSWORD:-…}'],
    [`echo \${DB_PASSWORD:-"a}${pw}"}`, 'echo ${DB_PASSWORD:-…}'],
    [`echo "\${DB_PASSWORD:-${pw}}"`, 'echo "${DB_PASSWORD:-…}"'],
    // None closes it: to the end of the text.
    [`echo \${DB_PASSWORD:-${pw}`, 'echo ${DB_PASSWORD:-…'],
    [`echo \${DB_PASSWORD:-\${OTHER}} && npm test`, 'echo ${DB_PASSWORD:-${OTHER}} && npm test'],
  ])
  stays(['echo ${PORT:-8080} next', 'echo ${API_TOKEN:?set it first}; ls'].slice(0, 1))
  expect(mask('echo ${API_TOKEN:?set it first}; ls')).toBe('echo ${API_TOKEN:?…}; ls')
})

test('26c. connect strings with open quotes, and defaults that never close, mask in even time', { timeoutMs: 300_000 }, () => {
  for (const unit of ['${DB_PASSWORD:-', '${A_TOKEN:-x} ', '${A_TOKEN:-"', '${A_TOKEN:-${B}', 'sqlplus a/b"', 'sqlplus "a/b" ']) {
    const time = (n: number) => {
      const text = unit.repeat(n)
      const started = performance.now()
      mask(text)
      return performance.now() - started
    }
    let isEven = false
    for (let round = 0; round < 10 && !isEven; round++) isEven = time(4000) < 10 * Math.max(3, time(1000))
    expect([unit, isEven]).toEqual([unit, true])
  }
})
