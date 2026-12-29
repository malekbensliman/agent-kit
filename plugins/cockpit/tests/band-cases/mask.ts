// Cases for `mask(command)` in hooks/model.ts: security finding 1 of the band
// brief. What a command drawn in the band, an agent strip or a tab must no
// longer hold once masked, and what must still read as it was written.
//
// Written blind, from the brief, SPEC.md, hooks/shared/secrets.ts and public
// references, before the code they test. No imports, so any test can import
// them. Every made-up credential is joined from pieces as the file loads, so no
// line of this file holds a real one's shape.

export type MaskCase = {
  /** Unique within this file. */
  id: string
  /** The command as a Bash tool call holds it. */
  command: string
  /** Text that must not appear anywhere in `mask(command)`. */
  secrets: readonly string[]
  /** Text that must still appear in `mask(command)`, as written. When it holds the whole command, the command comes back unchanged. */
  keep: readonly string[]
  /** The sentence of the brief, the line of the reference or the public page the case rests on. */
  why: string
  /** The brief leaves the answer open. The case holds the safer reading where a secret is at stake, the more readable one where none is. */
  debatable?: true
  /** A caller shortens the masked text to this many characters (toolSummary cuts at 48): no secret may survive in the cut text either. */
  cut?: number
  /** About 100,000 characters: mask must answer in linear time. */
  isLong?: true
}

// ── made-up values ──────────────────────────────────────────────────────────

const j = (...parts: string[]) => parts.join('')
/** A token body of `n` characters, its seed repeated: distinctive per token. */
const body = (seed: string, n: number) => seed.repeat(Math.ceil(n / seed.length)).slice(0, n)
/** A secret, and for a long one its middle eight characters too, so a mask that shows part of it is caught. */
const seen = (s: string): string[] => (s.length < 16 ? [s] : [s, s.slice(Math.floor(s.length / 2) - 4, Math.floor(s.length / 2) + 4)])
/** A URL with a user and a password, put together here so no line of this file has the shape. */
const userinfo = (scheme: string, user: string, password: string, rest: string) => scheme + '://' + user + ':' + password + '@' + rest
/**
 * `n` characters that look random, the same each time the file loads. For the
 * cases the second net decides (a value known by its look, with no name or
 * shape before it): a body made of one seed repeated has only a few distinct
 * characters, and a rule that weighs how random a run looks may rightly let
 * it pass, which would send people after a fault that isn't there.
 */
const rand = (seed: number, n: number, alphabet = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789') => {
  let x = seed >>> 0 || 1
  let out = ''
  while (out.length < n) {
    x ^= x << 13; x >>>= 0
    x ^= x >>> 17
    x ^= x << 5; x >>>= 0
    out += alphabet[x % alphabet.length]
  }
  // Each run of the second net mixes digits with letters: make sure of both.
  return /\d/.test(out) && /[a-z]/i.test(out) ? out : out.slice(0, -2) + 'q7'
}
const HEX = '0123456789abcdef'

// Secret values with no shape of their own: only where they stand makes them secret.
const S1 = j('Zt8q', 'LmP2', 'vR')
const S2 = j('Hx4n', 'Ks9L', 'qa')
const S3 = j('Pw3r', 'Dy7M', 'cb')
const S4 = j('Gf6t', 'Bv2N', 'zk')
// Words of a secret with spaces in it.
const W1 = j('Quok', 'ka7x')
const W2 = j('Womb', 'at8y')
const W3 = j('Numb', 'at9z')
const W4 = j('Bilb', 'y4w')

// Secrets by shape: one per entry of TOKEN_SHAPES in hooks/shared/secrets.ts.
const GHP = j('gh', 'p_', body('Qz7a', 36))
const GHO = j('gh', 'o_', body('Rx5b', 36))
const GHU = j('gh', 'u_', body('Sw4c', 36))
const GHS = j('gh', 's_', body('Tv3d', 36))
const GHR = j('gh', 'r_', body('Uy2e', 36))
const GH_PAT = j('github', '_pat_', body('Vk9f', 82))
const GLPAT = j('gl', 'pat-', body('Wm8g', 20))
const SK_ANT = j('sk', '-ant-', 'api03-', body('Xn7h', 40))
const SK_PROJ = j('sk', '-proj-', body('Yp6i', 48))
const SK_LIVE = j('s', 'k_live_', body('Zq5j', 24))
const RK_LIVE = j('r', 'k_live_', body('Ar4k', 24))
const SK_TEST = j('s', 'k_test_', body('Bt3m', 24))
const WHSEC = j('wh', 'sec_', body('Bs3l', 32))
const XOXB = j('xo', 'xb-', '1234567890-', body('Ct2m', 24))
const XOXP = j('xo', 'xp-', '1234567890-', body('Du1n', 24))
const XAPP = j('xa', 'pp-', '1-', body('Ev9o', 30))
const SLACK_HOOK = j('https://hooks.', 'slack.com/services/', 'T0000ZZ/B0000ZZ/', body('Fw8p', 24))
const AKIA = j('AK', 'IA', body('QZ7R', 16))
const ASIA = j('AS', 'IA', body('WX4T', 16))
const YA29 = j('ya', '29.', body('Gx7q', 40))
const GOCSPX = j('GOC', 'SPX-', body('Hy6r', 28))
const GOOGLE_REFRESH = j('1/', '/0', body('Iz5s', 40))
const NPM = j('np', 'm_', body('Ja4t', 36))
const PYPI = j('py', 'pi-', body('Kb3u', 60))
const HF = j('h', 'f_', body('Lc2v', 34))
const GSK = j('gs', 'k_', body('Md1w', 52))
const SENDGRID = j('S', 'G.', body('Ne9x', 22), '.', body('Of8y', 43))
const PCSK = j('pc', 'sk_', body('Pg7z', 40))
const NPG = j('np', 'g_', body('Qh6a', 16))
const SBP = j('sb', 'p_', body('a1b2c3d4', 40))
const SB_SECRET = j('sb_', 'secret_', body('Ri5b', 30))
const VERCEL = j('vc', 'p_', body('Sj4c', 24))
const JWT = j('ey', 'J', body('hbGciOiJIUzI1', 20), '.', 'ey', 'J', body('zdWIiOiIxMjM0', 24), '.', body('Tk3d_-', 30))
const PEM = j('-----BEGIN ', 'PRIVATE KEY-----\n', body('MIIEvQIBADANBgkq', 64), '\n', body('Ul2eVm1f', 64), '\n-----END ', 'PRIVATE KEY-----')
// A Firebase web key: public by design, left out of TOKEN_SHAPES on purpose.
const AIZA = j('AI', 'za', body('Sy7Wn2', 35))
// Shapes TOKEN_SHAPES does not list (report them: hooks/shared/secrets.ts is
// being mended on the branch `shared`). The second net covers them by their
// look, so their bodies look random.
const DOP = j('dop', '_v1_', rand(11, 64, HEX))
const SHPAT = j('shp', 'at_', rand(12, 32, HEX))
const LIN = j('lin', '_api_', rand(13, 40))
const GLSA = j('gl', 'sa_', rand(14, 32), '_', rand(15, 8, HEX))
const HEX40 = rand(16, 40, HEX)
const DSN_KEY = rand(17, 32, HEX)
// Values the second net knows by their look alone: no name, flag or shape before them.
const R24 = rand(21, 24)
const R32 = rand(22, 32)
const R40H = rand(23, 40, HEX)
const R100K = rand(24, 100_000)
// A password that is words: no digit, so only a name before it marks it.
const WORDS = j('hunter', '-two')
const WORDS2 = j('sword', 'fish-three')
// Things the second net must leave alone (band brief: "keep commit ids behind `git`, UUIDs in paths").
const SHA = j('9fceb02d0ae5', '98e95dc970b7', '4767f19372d61af8')
const UUID = j('550e8400-', 'e29b-41d4-', 'a716-446655440000')

// ── the cases ───────────────────────────────────────────────────────────────

export const MASK_CASES: readonly MaskCase[] = [
  // ── commands that hold no secret: they come back unchanged ──
  { id: 'plain-npm-watch-false', command: 'npm test -- --watch=false', secrets: [], keep: ['npm test -- --watch=false'], why: "Brief: leave ordinary commands readable: `npm test -- --watch=false`. `--watch=false` is a flag, not an assignment: a word joined to a leading `-` is judged by the flag rule." },
  { id: 'plain-commit-a-equals-b', command: 'git commit -m "fix: a=b"', secrets: [], keep: ['git commit -m "fix: a=b"'], why: "Brief: leave ordinary commands readable, naming `git commit -m \"fix: a=b\"`." },
  { id: 'plain-ls', command: 'ls -la src/x.ts', secrets: [], keep: ['ls -la src/x.ts'], why: 'Brief: leave ordinary commands readable, naming `ls -la src/x.ts`.' },
  { id: 'plain-git-log-path', command: 'git log --oneline -20 -- hooks/model.ts', secrets: [], keep: ['git log --oneline -20 -- hooks/model.ts'], why: 'An ordinary command: no name, flag, URL or shape that carries a secret.' },
  { id: 'plain-rg-word-token', command: 'rg -n "token" hooks/', secrets: [], keep: ['rg -n "token" hooks/'], why: 'Searching for the word is not a secret: no value follows a name.' },
  { id: 'plain-grep-word-password', command: "grep -rn 'password' src/ --include=*.ts", secrets: [], keep: ["grep -rn 'password' src/ --include=*.ts"], why: 'Searching for the word is not a secret: no value follows a name.' },
  { id: 'plain-rg-header-name', command: "rg -n 'Authorization:' src", secrets: [], keep: ["rg -n 'Authorization:' src"], why: "Brief: \"A header's own quotes close it, and the rest of the command stays readable.\" Here they close it before any value, so `src` is not its value." },
  { id: 'plain-rg-bearer-word', command: 'rg -n "Bearer " tests/', secrets: [], keep: ['rg -n "Bearer " tests/'], why: "The quote closes it before any value: `tests/` is not a Bearer value." },
  { id: 'plain-git-grep-name-equals', command: "git grep -n 'api_key=' -- '*.py'", secrets: [], keep: ["git grep -n 'api_key=' -- '*.py'"], why: 'The quote closes the assignment with an empty value: the pathspec after it is not its value.' },
  { id: 'plain-git-clone-scp', command: 'git clone git@github.com:o/r.git', secrets: [], keep: ['git clone git@github.com:o/r.git'], why: 'An scp-style remote: `git@` is a login name, with no password and no scheme.' },
  { id: 'plain-ssh', command: "ssh me@host.example.com 'uptime'", secrets: [], keep: ["ssh me@host.example.com 'uptime'"], why: 'A user and a host, no password.' },
  { id: 'plain-scp', command: 'scp build.tar.gz deploy@10.0.0.5:/srv/app/', secrets: [], keep: ['scp build.tar.gz deploy@10.0.0.5:/srv/app/'], why: 'A user, a host and a path: `user:` before `@` is not a password without `://`.' },
  { id: 'plain-npm-scoped', command: 'npm install --save-dev @types/node@22 @scope/pkg@1.2.3', secrets: [], keep: ['npm install --save-dev @types/node@22 @scope/pkg@1.2.3'], why: "`@` in package names is not a URL's user part: there is no `://`." },
  { id: 'plain-commit-author', command: 'git commit --author="Ada Lovelace <ada@example.com>" -m "init"', secrets: [], keep: ['git commit --author="Ada Lovelace <ada@example.com>" -m "init"'], why: '`--author` is not `--auth`: a flag rule that matches by prefix would hide who wrote the commit.' },
  { id: 'plain-log-author', command: 'git log --author=ada --since=2.weeks', secrets: [], keep: ['git log --author=ada --since=2.weeks'], why: '`--author=` is not `--auth=`.' },
  { id: 'plain-query-quoted', command: 'curl -s "https://api.github.com/repos/o/r/pulls?state=open&per_page=50"', secrets: [], keep: ['curl -s "https://api.github.com/repos/o/r/pulls?state=open&per_page=50"'], why: 'Brief: only secret-named query values are masked (`?token=`, `&access_token=`, `&key=`).' },
  { id: 'plain-query-bare', command: 'curl https://example.com/search?q=cats&page=2', secrets: [], keep: ['curl https://example.com/search?q=cats&page=2'], debatable: true, why: 'Query values with ordinary names stay. Unquoted, the shell reads `&` as the end of a command, so `page=2` is an assignment of its own; masking every assignment would hide its value.' },
  { id: 'plain-query-key-inside-word', command: 'curl "https://x.example.com/?keyboard=us&monkey=1&turkey=2"', secrets: [], keep: ['curl "https://x.example.com/?keyboard=us&monkey=1&turkey=2"'], why: '`key` must be the whole name: `keyboard`, `monkey` and `turkey` are not keys.' },
  { id: 'plain-pytest-k', command: 'uv run pytest -k "test_token_refresh and not slow"', secrets: [], keep: ['uv run pytest -k "test_token_refresh and not slow"'], why: 'A test named for tokens is not a token.' },
  { id: 'plain-pytest-node', command: 'uv run pytest tests/test_auth.py::test_login -q', secrets: [], keep: ['uv run pytest tests/test_auth.py::test_login -q'], why: 'A path named for auth is not auth.' },
  { id: 'plain-jq-tokens', command: "jq '.tokens | length' usage.json", secrets: [], keep: ["jq '.tokens | length' usage.json"], why: 'A field named for tokens is not a token.' },
  { id: 'plain-git-push-u', command: 'git push -u origin band', secrets: [], keep: ['git push -u origin band'], why: "`-u` holds a secret for curl only as `user:password`; git push's `-u` sets the upstream." },
  { id: 'plain-push-refspec', command: 'git push origin HEAD:refs/heads/fix-mask', secrets: [], keep: ['git push origin HEAD:refs/heads/fix-mask'], why: 'An `a:b` pair is not credentials without `-u`, `--user` or a URL.' },
  { id: 'plain-ssh-identity', command: 'ssh -i ~/.ssh/id_ed25519 me@host.example.com', secrets: [], keep: ['ssh -i ~/.ssh/id_ed25519 me@host.example.com'], why: 'The path of a key file is not the key.' },
  { id: 'plain-gcloud-set', command: 'gcloud config set project kiosk-staging', secrets: [], keep: ['gcloud config set project kiosk-staging'], why: 'A project name is a target, and the band shows targets.' },
  { id: 'plain-kubectl-secrets', command: 'kubectl get secrets -n kiosk-prod', secrets: [], keep: ['kubectl get secrets -n kiosk-prod'], why: 'Listing secrets names no secret value.' },
  { id: 'plain-gh-secret-list', command: 'gh secret list --repo o/r', secrets: [], keep: ['gh secret list --repo o/r'], why: 'Listing secrets names no secret value.' },
  { id: 'plain-aws-profile', command: 'aws sts get-caller-identity --profile dev', secrets: [], keep: ['aws sts get-caller-identity --profile dev'], why: 'A profile name is a target, not a credential.' },
  { id: 'plain-openssl-rand', command: 'openssl rand -hex 32', secrets: [], keep: ['openssl rand -hex 32'], why: 'Making a secret is not showing one.' },
  { id: 'plain-key-in-path', command: 'cd /src/my-key-project && ls', secrets: [], keep: ['cd /src/my-key-project && ls'], why: 'A word inside a path is not a flag or a name.' },
  { id: 'plain-show-token', command: 'gh auth status --show-token', secrets: [], keep: ['gh auth status --show-token'], why: 'The flag prints a token when it runs; the command itself holds none, and nothing follows it.' },
  { id: 'plain-password-stdin', command: 'echo "$CR_PAT" | docker login ghcr.io -u me --password-stdin', secrets: [], keep: ['echo "$CR_PAT" | docker login ghcr.io -u me --password-stdin'], why: 'A reference to a variable is not its value, and `--password-stdin` takes no value: the secret comes on stdin.' },
  { id: 'plain-variable-reference', command: `printf '%s\\n' "$PASSWORD" | wc -c`, secrets: [], keep: [`printf '%s\\n' "$PASSWORD" | wc -c`], why: 'A reference to a variable is not its value.' },
  { id: 'plain-accept-header', command: `curl -H "Accept: application/json" -H 'Content-Type: text/plain' https://x.example.com`, secrets: [], keep: [`curl -H "Accept: application/json" -H 'Content-Type: text/plain' https://x.example.com`], why: 'Brief lists the secret headers (`Authorization:`, `Proxy-Authorization:`, `Cookie:`, `X-Api-Key:` and the like); `Accept` and `Content-Type` are not among them.' },
  { id: 'plain-localhost-url', command: 'curl http://localhost:3000/api/health', secrets: [], keep: ['curl http://localhost:3000/api/health'], why: 'A host and a port are not a user and a password: there is no `@`.' },
  { id: 'plain-grep-e-names', command: 'grep -e API_KEY -e TOKEN .env.example', secrets: [], keep: ['grep -e API_KEY -e TOKEN .env.example'], why: 'Brief: assignments after `-e`. A bare name with no `=` assigns nothing.' },
  { id: 'plain-docker-e-passthrough', command: 'docker run -e API_KEY -e DEBUG app:latest', secrets: [], keep: ['docker run -e API_KEY -e DEBUG app:latest'], why: '`-e NAME` passes the variable through from the environment: no value is written.' },
  { id: 'plain-ssh-scheme-user', command: 'git clone ssh://git@github.com/o/r.git', secrets: [], keep: ['git clone ssh://git@github.com/o/r.git'], why: "A URL's user alone, `git`, is a login name; only a token as the user is a secret." },
  { id: 'plain-email', command: 'git config user.email ada@example.com', secrets: [], keep: ['git config user.email ada@example.com'], why: 'An address is not a URL with credentials.' },
  { id: 'plain-ellipsis', command: 'echo "… done"', secrets: [], keep: ['echo "… done"'], why: 'Brief: "It must be idempotent." The ellipsis a mask writes must not itself be read as something to mask.' },
  { id: 'plain-already-masked', command: 'API_KEY=… npm start', secrets: [], keep: ['API_KEY=… npm start'], debatable: true, why: 'Brief: idempotent. A command masked once comes back as it is, if the mask writes `…` as main does today; another mark changes the text but not the rule.' },
  { id: 'plain-sk-words', command: 'git checkout -b sk-fix-the-mask-quotes', secrets: [], keep: ['git checkout -b sk-fix-the-mask-quotes'], why: 'secrets.ts: "a digit tells a key from words joined by hyphens".' },
  { id: 'plain-akia-lower-case', command: 'echo akiaqz7rqz7rqz7rqz7r', secrets: [], keep: ['echo '], why: "Not the AWS shape: an access key id is upper case (secrets.ts), so the AKIA rule must leave it. But it is a run of twenty that mixes digits with letters, and the second net may cover it (Band brief, the second net: \"a run of twelve characters or more that mixes digits with letters the way no word, path, version, date or identifier does is covered wherever it stands, whatever is before it.\"). Corrected: the whole command was kept, which would call a right second net a fault." },
  { id: 'plain-short-prefix', command: 'git checkout ghp_fix', secrets: [], keep: ['git checkout ghp_fix'], why: 'A prefix with a few characters after it is a branch name; secrets.ts asks for 20.' },
  { id: 'plain-multi-line', command: 'cd hooks &&\n  rg -n "mask(" model.ts', secrets: [], keep: ['cd hooks &&\n  rg -n "mask(" model.ts'], why: 'Bash commands span lines; an unbalanced `(` in a quoted pattern is text.' },
  { id: 'plain-node-env', command: 'NODE_ENV=production npm start', secrets: [], keep: ['NODE_ENV', 'npm start'], why: 'Whether every value is hidden or only secret-named ones is open; the name and the command after it stay either way.' },
  { id: 'plain-node-options', command: 'NODE_OPTIONS=--max-old-space-size=4096 npm run build', secrets: [], keep: ['NODE_OPTIONS', 'npm run build'], why: 'A value that starts with `--` is the assignment\'s value, not a flag of npm; what follows the space is the command.' },
  { id: 'plain-make-cc', command: 'make CC=clang test', secrets: [], keep: ['make', 'CC', 'test'], why: 'The name and the words around it stay, whatever is decided about non-secret values.' },
  { id: 'plain-export-path', command: 'export PATH="$HOME/.local/bin:$PATH"', secrets: [], keep: ['export PATH'], why: 'The name stays.' },
  { id: 'plain-empty-value', command: 'API_KEY= npm start', secrets: [], keep: ['API_KEY', 'npm start'], why: 'An empty value ends at the space: the next word is the command, not the value.' },
  { id: 'plain-empty-quoted', command: 'API_KEY="" npm start', secrets: [], keep: ['API_KEY', 'npm start'], why: 'An empty quoted value ends at its closing quote.' },
  { id: 'plain-bearer-reference', command: 'curl -H "Authorization: Bearer $TOKEN" https://api.example.com/v1/me', secrets: [], keep: ['curl -H', 'Bearer $TOKEN', 'https://api.example.com/v1/me'], why: "Brief: a header's own quotes close it. Band brief, item 9: the redactor leaves references alone (`projects/…/secrets/…`, `op://…`, `$NAME`, `${NAME}`): \"use the same list\". `$TOKEN` names a value and is not one. Corrected: whether it showed was left open." },
  { id: 'plain-substitution-value', command: 'export GITHUB_TOKEN=$(gh auth token) && gh api user', secrets: [], keep: ['gh api user'], why: 'A `$(…)` value ends at its own `)`: the command after `&&` stays.' },
  { id: 'plain-substitution-spaces', command: 'TOKEN=$(cat ~/.config/t | head -1) make deploy', secrets: [], keep: ['make deploy'], why: 'Spaces and a pipe inside `$(…)` belong to it; the value ends at its `)`.' },
  { id: 'plain-substitution-nested', command: 'TOKEN=$(echo $(cat f)) make deploy', secrets: [], keep: ['make deploy'], why: 'Nested `$(…)` close in turn; the first `)` is not the end of the value.' },
  { id: 'plain-substitution-quoted-inner', command: 'TOKEN="$(cat "$HOME/.t")" make deploy', secrets: [], keep: ['make deploy'], why: 'Quotes inside a `$(…)` inside double quotes nest (bash manual, Command Substitution); reading the inner `"` as the end swallows the rest.' },
  { id: 'plain-backticks', command: 'TOKEN=`cat ~/.t` make deploy', secrets: [], keep: ['make deploy'], why: 'A backquoted value ends at its closing backquote.' },
  { id: 'plain-echo-x-equals', command: 'echo "x=1" > a.txt', secrets: [], keep: ['echo "x=1" > a.txt'], debatable: true, why: 'Like `fix: a=b`, a name that says nothing secret, but here the quoted word starts with it. Masking every assignment would hide `1`.' },
  { id: 'plain-max-tokens', command: 'uv run python train.py --max-tokens 4096 --tokenizer bert', secrets: [], keep: ['uv run python train.py --max-tokens 4096 --tokenizer bert'], debatable: true, why: 'Flags named for tokens of text, not credentials. "and their like" could be read as any flag holding `token`; the readable reading is kept.' },
  { id: 'plain-commit-message-flag', command: 'git commit -m "Mask --token values"', secrets: [], keep: ['git commit -m "Mask --token values"'], debatable: true, why: 'In a commit message `--token values` is prose; in `bash -c "…"` the same words are real (see `flag-inside-bash-c`). Without knowing the program they look alike.' },
  { id: 'plain-mkdir-p', command: 'mkdir -p src/a/b', secrets: [], keep: ['mkdir -p src/a/b'], why: "mkdir's `-p` makes parents. Band brief items 2 and 3 name the programs whose short flag carries a password (mysql, sshpass, docker login, helm registry login, redis-cli) and count it a fault when the program stands behind another: the rule knows the program. So `-p` elsewhere keeps its value, and \"leave ordinary commands readable\" holds. Corrected: was debatable." },
  { id: 'plain-tsc-p', command: 'tsc -p .', secrets: [], keep: ['tsc -p .'], why: "tsc's `-p` names a project. Band brief items 2 and 3 name the programs whose short flag carries a password (mysql, sshpass, docker login, helm registry login, redis-cli) and count it a fault when the program stands behind another: the rule knows the program. So `-p` elsewhere keeps its value, and \"leave ordinary commands readable\" holds. Corrected: was debatable." },
  { id: 'plain-docker-p', command: 'docker run -p 8080:80 nginx', secrets: [], keep: ['docker run -p 8080:80 nginx'], why: "docker run's `-p` publishes a port, and `8080:80` is not `user:password`. Band brief items 2 and 3 name the programs whose short flag carries a password (mysql, sshpass, docker login, helm registry login, redis-cli) and count it a fault when the program stands behind another: the rule knows the program. So `-p` elsewhere keeps its value, and \"leave ordinary commands readable\" holds. Corrected: was debatable." },
  { id: 'plain-ssh-port', command: 'ssh -p 2222 me@host.example.com', secrets: [], keep: ['ssh -p 2222 me@host.example.com'], why: "ssh's `-p` is a port. Band brief items 2 and 3 name the programs whose short flag carries a password (mysql, sshpass, docker login, helm registry login, redis-cli) and count it a fault when the program stands behind another: the rule knows the program. So `-p` elsewhere keeps its value, and \"leave ordinary commands readable\" holds. Corrected: was debatable." },
  { id: 'plain-sort-keys', command: 'jq --sort-keys . a.json', secrets: [], keep: ['jq --sort-keys . a.json'], debatable: true, why: '`--sort-keys` takes no value; a rule for any flag holding `key` would hide the `.`.' },
  { id: 'plain-basic-in-prose', command: 'git commit -m "Basic auth for the admin page"', secrets: [], keep: ['git commit -m "Basic auth for the admin page"'], debatable: true, why: 'Brief: "`Bearer`/`Basic` values wherever they stand". Read literally, `auth` is a Basic value here; a rule that asks for token-like text keeps prose readable.' },
  { id: 'plain-bearer-in-prose', command: 'echo "Bearer of bad news"', secrets: [], keep: ['echo "Bearer of bad news"'], debatable: true, why: 'As `plain-basic-in-prose`.' },
  { id: 'plain-with-token-stdin', command: 'gh auth login --with-token < token.txt', secrets: [], keep: ['gh auth login --with-token < token.txt'], debatable: true, why: '`--with-token` reads stdin (gh manual); `< token.txt` is a redirection, not its value.' },
  { id: 'plain-token-file', command: 'deploy --token-file ~/.config/deploy/token', secrets: [], keep: ['deploy --token-file ~/.config/deploy/token'], debatable: true, why: 'The value says where a secret is, not what it is. Hiding it is harmless; keeping it is more readable.' },
  { id: 'plain-sed-names', command: "sed -e 's/TOKEN=old/TOKEN=new/' config.tmpl", secrets: [], keep: ['config.tmpl'], debatable: true, why: 'A secret name inside a sed script, mid-word. Whatever happens to it, the file name after the script stays.' },

  // The second net's own exceptions. Band brief: "keep commit ids behind `git`,
  // UUIDs in paths, and names such as `utf8`, `node20` or `getUser2`", and a run
  // is covered only when it mixes digits with letters "the way no word, path,
  // version, date or identifier does".
  { id: 'plain-git-show-sha', command: `git show ${SHA} --stat`, secrets: [], keep: [`git show ${SHA} --stat`], why: 'Band brief: "keep commit ids behind `git`". Forty hex characters mix digits with letters, and here they are a commit.' },
  { id: 'plain-git-range-short-sha', command: `git log --oneline ${SHA.slice(0, 12)}..HEAD -- hooks/`, secrets: [], keep: [`git log --oneline ${SHA.slice(0, 12)}..HEAD -- hooks/`], why: 'A short commit id of twelve, the shortest run the second net counts, behind `git`.' },
  { id: 'plain-git-c-sha', command: `git -C /work/repo diff ${SHA}^ ${SHA} -- hooks/model.ts`, secrets: [], keep: [`git -C /work/repo diff ${SHA}^ ${SHA} -- hooks/model.ts`], why: 'Still behind `git`, after `-C <folder>`, and with `^` joined to one.' },
  { id: 'plain-git-after-and', command: `cd /work/repo && git cherry-pick ${SHA.slice(0, 12)}`, secrets: [], keep: [`cd /work/repo && git cherry-pick ${SHA.slice(0, 12)}`], why: 'Behind `git` in the second command of a line.' },
  { id: 'plain-uuid-path', command: `wc -l ~/.claude/projects/repo/${UUID}.jsonl`, secrets: [], keep: [`wc -l ~/.claude/projects/repo/${UUID}.jsonl`], why: 'Band brief: keep "UUIDs in paths".' },
  { id: 'plain-uuid-folder', command: `ls /tmp/claude-503/${UUID}/tasks/`, secrets: [], keep: [`ls /tmp/claude-503/${UUID}/tasks/`], why: 'Band brief: keep "UUIDs in paths"; here a folder.' },
  { id: 'plain-utf8-node20', command: 'nvm use node20 && iconv -f utf8 -t latin1 in.txt > out.txt', secrets: [], keep: ['nvm use node20 && iconv -f utf8 -t latin1 in.txt > out.txt'], why: 'Band brief: keep "names such as `utf8`, `node20`".' },
  { id: 'plain-get-user2', command: 'rg -n "getUser2|getUserById2FromCache" src/', secrets: [], keep: ['rg -n "getUser2|getUserById2FromCache" src/'], why: 'Band brief: keep `getUser2`. A camelCase identifier of twenty-one with a digit in it is still an identifier.' },
  { id: 'plain-snake-identifier', command: 'uv run pytest tests/test_model.py::test_parse_record_v2_handles_crlf -q', secrets: [], keep: ['uv run pytest tests/test_model.py::test_parse_record_v2_handles_crlf -q'], why: 'Second net: "the way no … identifier does". A test name in snake case with a digit in it.' },
  { id: 'plain-iso-time', command: 'git log --since=2026-12-24T10:30:00Z --until=2026-12-25T00:00:00Z', secrets: [], keep: ['git log --since=2026-12-24T10:30:00Z --until=2026-12-25T00:00:00Z'], why: 'Second net: "the way no … date does". An ISO 8601 time mixes digits with `T` and `Z`.' },
  { id: 'plain-prerelease-version', command: 'bun add react@19.0.0-rc-66855b96-20241106', secrets: [], keep: ['bun add react@19.0.0-rc-66855b96-20241106'], why: 'Second net: "the way no … version does". A prerelease version with a build id and a date, as React publishes them.' },
  { id: 'plain-target-triple', command: 'rustup target add x86_64-unknown-linux-gnu aarch64-apple-darwin', secrets: [], keep: ['rustup target add x86_64-unknown-linux-gnu aarch64-apple-darwin'], why: 'Second net: target triples are identifiers.' },
  { id: 'plain-artifact-name', command: 'shasum -a 256 dist/app-v1.2.3-darwin-arm64.tar.gz', secrets: [], keep: ['shasum -a 256 dist/app-v1.2.3-darwin-arm64.tar.gz'], why: 'Second net: "the way no … path does". A file name with a version and an architecture.' },
  { id: 'plain-project-number', command: 'gcloud projects describe 123456789012 --format=json', secrets: [], keep: ['gcloud projects describe 123456789012 --format=json'], why: 'Twelve digits and no letter: not a run the second net counts, and a project number names a target.' },
  { id: 'plain-usage-json', command: '{"usage": {"input_tokens": 1234, "output_tokens": 567, "cache_read_input_tokens": 89012}}', secrets: [], keep: ['"input_tokens": 1234', '"output_tokens": 567', '"cache_read_input_tokens": 89012'], debatable: true, why: 'A provider\'s answer passes through `mask()` too (band brief, item 9: "Services passes answers through `mask()`"). The names hold `tokens`, but they count tokens of text, and a number is no credential. Hiding them is safe and loses the usage.' },

  // Short flags by program. Band brief items 2 and 3: the programs whose short
  // flag carries a password, also behind another program.
  { id: 'plain-sudo-mkdir-p', command: 'sudo mkdir -p /srv/app/releases', secrets: [], keep: ['sudo mkdir -p /srv/app/releases'], why: 'A program behind `sudo` (band brief, item 3) is still that program, and mkdir\'s `-p` holds no password.' },
  { id: 'plain-psql-port', command: 'psql -h db.example.com -p 5432 -U app -d app', secrets: [], keep: ['psql -h db.example.com -p 5432 -U app -d app'], why: "psql's `-p` is a port (psql manual): leave ordinary commands readable." },
  { id: 'plain-docker-run-port-and-env', command: `docker run -p 5432:5432 -e POSTGRES_PASSWORD=${S1} postgres:16`, secrets: [S1], keep: ['docker run -p 5432:5432 -e POSTGRES_PASSWORD', 'postgres:16'], why: 'The port stays and the password goes: each flag by its own rule.' },
  { id: 'plain-mysql-p-prompt', command: 'mysql -h db -P 3306 -u root -p app', secrets: [], keep: ['mysql -h db -P 3306 -u root -p app'], debatable: true, why: 'MySQL 8.4 manual, mysql client options: with `-p` and no value mysql asks for the password, and "there must be no space between --password= or -p and the password following it", so `app` is the database. Hiding it is safe and less readable.' },
  { id: 'plain-curl-b-file', command: 'curl -b cookies.txt -c cookies.txt https://app.example.com', secrets: [], keep: ['curl -b cookies.txt -c cookies.txt https://app.example.com'], debatable: true, why: "curl manual, --cookie: a value with no `=` is a file to read cookies from. Hiding the file name is safe and less readable." },
  { id: 'plain-rg-password-equals', command: "rg -n 'password = ' config/", secrets: [], keep: ["rg -n 'password = ' config/"], why: "Band brief, item 1 (`password = …` with spaces round the sign): here the quote closes before any value, as in `plain-git-grep-name-equals`, and `config/` is not one." },

  // References. Band brief, item 9: "The Gate's redactor leaves such references
  // alone (`projects/…/secrets/…`, `op://…`, `$NAME`, `${NAME}`): use the same list."
  { id: 'plain-secret-reference-error', command: 'ERROR: (gcloud.secrets.versions.access) Permission denied on secret: projects/123/secrets/DB_URL/versions/latest', secrets: [], keep: ['projects/123/secrets/DB_URL/versions/latest'], why: 'Band brief, item 9: "What must stay: `projects/123/secrets/DB_URL/versions/latest` is a reference and holds no secret. It is the word that matters in "Permission denied on secret: projects/…", where `mask()` hides it today." A provider\'s answer goes through `mask()` too.' },
  { id: 'plain-secret-reference-json', command: '{"name": "api", "secret": "projects/123/secrets/DB_URL/versions/latest"}', secrets: [], keep: ['"secret": "projects/123/secrets/DB_URL/versions/latest"'], why: 'Item 9 again: under a quoted name that says it is a secret, the value is a reference and stays.' },
  { id: 'plain-set-secrets-reference', command: 'gcloud run deploy api --set-secrets=DB_URL=projects/123/secrets/DB_URL/versions/latest --region=us-east1', secrets: [], keep: ['projects/123/secrets/DB_URL/versions/latest', '--region=us-east1'], why: 'Item 9: how Cloud Run is told which secret to mount (gcloud run deploy reference, --set-secrets); the value is a reference.' },
  { id: 'plain-op-reference', command: 'DB_PASSWORD=op://kiosk/db/password op run -- ./migrate.sh', secrets: [], keep: ['op://kiosk/db/password', 'op run -- ./migrate.sh'], why: 'Item 9: an `op://` secret reference (1Password CLI docs, secret references) under a secret name stays.' },
  { id: 'plain-dollar-reference-flag', command: 'mysql --password="$MYSQL_PASSWORD" -h db app', secrets: [], keep: ['"$MYSQL_PASSWORD"', '-h db app'], why: 'Item 9: `$NAME` is a reference, here as the value of a secret flag.' },
  { id: 'plain-brace-reference-assign', command: 'docker run -e API_TOKEN=' + '$' + '{API_TOKEN} -e GITHUB_TOKEN=$GH_TOKEN app:latest', secrets: [], keep: ['$' + '{API_TOKEN}', '$GH_TOKEN', 'app:latest'], why: 'Item 9: `${NAME}` and `$NAME` are references, here as the values of secret-named assignments.' },
  { id: 'plain-dollar-reference-json', command: 'curl -d "{\\"password\\": \\"$DB_PASSWORD\\"}" https://api.example.com/login', secrets: [], keep: ['$DB_PASSWORD', 'https://api.example.com/login'], why: 'Item 9: a quoted secret name then `:` then a value, where the value is a reference.' },
  { id: 'plain-bearer-reference-after-quote', command: 'curl -H "Authorization: Bearer "$TOKEN https://api.example.com', secrets: [], keep: ['$TOKEN', 'https://api.example.com'], why: 'Item 4 (a word that goes on after its quote ends) meets item 9: what goes on is a reference.' },

  // ── assignments: NAME=value ──
  { id: 'assign-bare', command: `API_KEY=${S1} npm start`, secrets: [S1], keep: ['API_KEY', 'npm start'], why: 'Brief: "`NAME=value` with the value bare".' },
  { id: 'assign-double-quoted-spaces', command: `API_KEY="${W1} ${W2} ${W3}" npm start`, secrets: [W1, W2, W3], keep: ['API_KEY', 'npm start'], why: 'Finding 1: "Make values quote-aware (`API_KEY="a b"`)". Today the mask stops at the first space.' },
  { id: 'assign-single-quoted-spaces', command: `API_KEY='${W1} ${W2}' npm start`, secrets: [W1, W2], keep: ['API_KEY', 'npm start'], why: 'Brief: the value "in double or single quotes".' },
  { id: 'assign-dollar-single', command: `API_KEY=$'${W1}\\t${W2}' npm start`, secrets: [W1, W2], keep: ['API_KEY', 'npm start'], why: "Brief: the value \"in `$'…'`\"." },
  { id: 'assign-dollar-single-escaped-quote', command: `API_KEY=$'${W1}\\'${W2}' npm start`, secrets: [W1, W2], keep: ['API_KEY', 'npm start'], why: "In `$'…'` a backslash escapes a single quote (bash manual, ANSI-C Quoting), so the value runs past it." },
  { id: 'assign-escaped-spaces', command: `API_KEY=${W1}\\ ${W2} npm start`, secrets: [W1, W2], keep: ['API_KEY', 'npm start'], why: 'Brief: the value "with escaped spaces".' },
  { id: 'assign-escaped-double-quotes', command: `API_KEY="${W1} \\"${W2}\\" ${W3}" npm start`, secrets: [W1, W2, W3], keep: ['API_KEY', 'npm start'], why: 'An escaped quote does not close a double-quoted value.' },
  { id: 'assign-single-quote-join', command: `API_KEY='${W1}'\\''${W2}' npm start`, secrets: [W1, W2], keep: ['API_KEY', 'npm start'], why: "`'\\''` is how a single quote is written inside single quotes: the value is still one word." },
  { id: 'assign-mixed-join', command: `API_KEY=${W1}"${W2} ${W3}"${W4} npm start`, secrets: [W1, W2, W3, W4], keep: ['API_KEY', 'npm start'], why: 'Bare and quoted parts joined make one word, and one value.' },
  { id: 'assign-lower-case', command: `api_key=${S1} node app.js`, secrets: [S1], keep: ['api_key', 'node app.js'], why: 'Finding 1: "match variable names case-insensitively".' },
  { id: 'assign-mixed-case', command: `Api_Key=${S1} node app.js`, secrets: [S1], keep: ['Api_Key', 'node app.js'], why: 'Finding 1: names in any case.' },
  { id: 'assign-camel-case', command: `apiKey=${S1} node app.js`, secrets: [S1], keep: ['apiKey', 'node app.js'], why: 'Finding 1: names in any case.' },
  { id: 'assign-several', command: `AWS_ACCESS_KEY_ID=${AKIA} AWS_SECRET_ACCESS_KEY=${S2} AWS_REGION=us-east-1 aws s3 ls`, secrets: [...seen(AKIA), S2], keep: ['AWS_SECRET_ACCESS_KEY', 'AWS_REGION', 'aws s3 ls'], why: 'Brief: "several in a row".' },
  { id: 'assign-export', command: `export GITHUB_TOKEN=${S1}`, secrets: [S1], keep: ['export GITHUB_TOKEN'], why: 'Brief: "after `export`".' },
  { id: 'assign-export-several', command: `export DB_PASSWORD='${W1} ${W2}' DB_USER=app`, secrets: [W1, W2], keep: ['export DB_PASSWORD', 'DB_USER'], why: 'Brief: after `export`, quoted, several.' },
  { id: 'assign-env', command: `env OPENAI_API_KEY=${S1} node x.js`, secrets: [S1], keep: ['env OPENAI_API_KEY', 'node x.js'], why: 'Brief: "after `env`".' },
  { id: 'assign-env-i', command: `env -i HOME=/tmp PASSWORD=${S1} ./run.sh`, secrets: [S1], keep: ['./run.sh'], why: 'Brief: after `env`, with a flag of its own between.' },
  { id: 'assign-docker-e', command: `docker run -e API_TOKEN=${S1} -e DEBUG=1 app:latest`, secrets: [S1], keep: ['docker run -e API_TOKEN', 'app:latest'], why: 'Brief: "after `-e`".' },
  { id: 'assign-docker-env', command: `docker run --env API_TOKEN=${S1} app:latest`, secrets: [S1], keep: ['docker run --env API_TOKEN', 'app:latest'], why: 'Brief: "after `--env`".' },
  { id: 'assign-docker-env-equals', command: `docker run --env=API_TOKEN=${S1} app:latest`, secrets: [S1], keep: ['docker run --env', 'app:latest'], why: 'Brief: after `--env`; "a word joined to a leading `-` is judged by the flag rule", and `--env=` is a flag whose value is an assignment.' },
  { id: 'assign-docker-e-quoted', command: `docker run -e "API_TOKEN=${W1} ${W2}" app:latest`, secrets: [W1, W2], keep: ['docker run -e', 'app:latest'], why: 'After `-e`, the whole assignment in quotes.' },
  { id: 'assign-docker-e-joined', command: `docker run -eAPI_TOKEN=${S1} app:latest`, secrets: [S1], keep: ['app:latest'], debatable: true, why: 'docker takes `-eNAME=value` as one word. The flag rule judges a word joined to `-`, and `-eAPI_TOKEN` names no secret flag, but the secret is still a secret.' },
  { id: 'assign-argument', command: `heroku config:set API_KEY=${S1} --app kiosk`, secrets: [S1], keep: ['heroku config:set API_KEY', '--app kiosk'], why: 'An assignment given as an argument still writes a secret.' },
  { id: 'assign-after-and', command: `cd app && SECRET_KEY=${S1} python manage.py runserver`, secrets: [S1], keep: ['cd app &&', 'python manage.py runserver'], why: 'A new command after `&&` starts with its own assignments.' },
  { id: 'assign-after-semicolon', command: `true;TOKEN=${S1} ./deploy.sh`, secrets: [S1], keep: ['./deploy.sh'], why: 'A `;` with no space after it still starts a new command.' },
  { id: 'assign-in-pipeline', command: `API_KEY=${S1} node a.js | tee out.log && echo done`, secrets: [S1], keep: ['node a.js | tee out.log && echo done'], why: 'Only the value goes: the pipeline after it stays readable.' },
  { id: 'assign-in-subshell', command: `(PGPASSWORD=${S1} psql -h db -c 'select 1')`, secrets: [S1], keep: ["psql -h db -c 'select 1')"], why: 'An assignment after `(` is still at the start of a command.' },
  { id: 'assign-echo-into-env-file', command: `echo "API_KEY=${S1}" >> .env`, secrets: [S1], keep: ['>> .env'], why: 'Quotes do not shield a secret: this one goes into a file in plain text.' },
  { id: 'assign-heredoc', command: `cat > .env <<'EOF'\nAPI_KEY=${S1}\nDB_PASSWORD=${S2}\nEOF`, secrets: [S1, S2], keep: ['cat > .env', 'EOF'], why: 'Each line of a heredoc that writes an env file is an assignment at the start of a line.' },
  { id: 'assign-bash-c', command: `bash -c "API_KEY=${S1} node x.js"`, secrets: [S1], keep: ['bash -c'], why: 'A script in quotes runs as a command: its assignments are real.' },
  { id: 'assign-bash-c-readable', command: `bash -c "API_KEY=${S1} node x.js"`, secrets: [S1], keep: ['bash -c', 'node x.js'], debatable: true, why: 'Read as a script, the value ends at the space and `node x.js` stays. Read as one quoted value, as in `docker run -e "API_TOKEN=a b"` (`assign-docker-e-quoted`), it runs to the quote. Telling them apart needs to know that `-c` takes a script.' },
  { id: 'assign-base64-padding', command: `API_KEY=${S1}== ./run.sh`, secrets: [S1], keep: ['./run.sh'], why: 'A value that holds `=` (base64 padding) is one value.' },
  { id: 'assign-at-sign', command: `DB_PASSWORD=${S1}@${S2} ./run.sh`, secrets: [S1, S2], keep: ['./run.sh'], why: 'An `@` in a value is part of it.' },
  { id: 'assign-hash', command: `DB_PASSWORD='${S1}#${S2}' ./run.sh`, secrets: [S1, S2], keep: ['./run.sh'], why: 'Inside quotes `#` starts no comment.' },
  { id: 'assign-metacharacters-quoted', command: `DB_PASSWORD='${S1};${S2}&${S3}' ./run.sh && echo ok`, secrets: [S1, S2, S3], keep: ['./run.sh && echo ok'], why: 'Inside single quotes `;` and `&` are text: the value runs to the closing quote.' },
  { id: 'assign-double-inside-single', command: `DB_PASSWORD='${S1}"${S2}' ./run.sh`, secrets: [S1, S2], keep: ['./run.sh'], why: 'A double quote inside single quotes is text.' },
  { id: 'assign-unicode-value', command: 'DB_PASSWORD=пароль42Жу ./run.sh', secrets: ['пароль42Жу', 'пароль'], keep: ['./run.sh'], why: 'A value is a value in any alphabet.' },
  { id: 'assign-open-double', command: `API_KEY="${W1} ${W2}`, secrets: [W1, W2], keep: ['API_KEY'], why: 'Brief: "A command cut short mid-quote still masks: an open quote runs to the end."' },
  { id: 'assign-open-single', command: `API_KEY='${W1} ${W2}`, secrets: [W1, W2], keep: ['API_KEY'], why: 'Brief: an open quote runs to the end.' },
  { id: 'assign-open-dollar-single', command: `API_KEY=$'${W1} ${W2}`, secrets: [W1, W2], keep: ['API_KEY'], why: 'Brief: an open quote runs to the end.' },
  { id: 'assign-newline-in-quotes', command: `API_KEY="${W1}\n${W2}" node x.js`, secrets: [W1, W2], keep: ['node x.js'], why: 'A quoted value may span lines.' },
  { id: 'assign-secret-in-substitution', command: `echo $(API_TOKEN=${S1} node -e 'x')`, secrets: [S1], keep: ["node -e 'x')"], why: 'A command inside `$(…)` starts with its own assignments.' },
  { id: 'assign-terraform-var', command: `TF_VAR_db_password=${S1} terraform apply -auto-approve`, secrets: [S1], keep: ['terraform apply -auto-approve'], why: 'A lowercase part in an uppercase name: any case.' },
  { id: 'assign-mysql-pwd', command: `MYSQL_PWD=${S1} mysql -u root app`, secrets: [S1], keep: ['mysql -u root app'], why: 'mysql reads its password from `MYSQL_PWD` (MySQL manual, environment variables).' },
  { id: 'assign-url-value', command: `DATABASE_URL=${userinfo('postgres', 'app', S1, 'db.example.com:5432/app')} npm run migrate`, secrets: [S1], keep: ['DATABASE_URL', 'npm run migrate'], why: 'A database URL with its password, as an assignment.' },
  { id: 'assign-url-value-quoted', command: `DATABASE_URL='${userinfo('postgres', 'app', S1, 'db.example.com/app')}' npm run migrate`, secrets: [S1], keep: ['DATABASE_URL', 'npm run migrate'], why: 'The same, quoted.' },
  { id: 'assign-underscore-name', command: `_TOKEN=${S1} ./x.sh`, secrets: [S1], keep: ['./x.sh'], why: 'A name may start with `_`.' },
  { id: 'assign-digit-in-name', command: `KEY2=${S1} ./x.sh`, secrets: [S1], keep: ['./x.sh'], why: 'A name may hold digits.' },
  { id: 'assign-quoted-word-argument', command: `terraform apply -var "db_password=${S1}" -var region=us-east1`, secrets: [S1], keep: ['region'], why: 'A quoted word that starts with a secret name and `=` sets that secret.' },
  { id: 'assign-set-env-vars', command: `gcloud run deploy api --set-env-vars=API_KEY=${S1},DEBUG=1 --region=us-east1`, secrets: [S1], keep: ['gcloud run deploy api', '--region=us-east1'], debatable: true, why: 'A flag whose value is a list of assignments (gcloud run deploy reference). The brief names `-e` and `--env`, not this one.' },
  { id: 'assign-from-literal', command: `kubectl create secret generic app --from-literal=password=${S1} -n dev`, secrets: [S1], keep: ['-n dev'], debatable: true, why: 'As `assign-set-env-vars`: a flag whose value is an assignment (kubectl create secret reference).' },
  { id: 'assign-java-property', command: `java -Dspring.datasource.password=${S1} -jar app.jar`, secrets: [S1], keep: ['-jar app.jar'], debatable: true, why: 'A Java system property is an assignment joined to `-D`; its name ends in `password`.' },
  { id: 'assign-powershell', command: `$env:API_KEY = "${S1}"; npm start`, secrets: [S1], keep: ['npm start'], debatable: true, why: "toolSummary masks PowerShell commands too, and `$env:NAME = \"value\"` is PowerShell's assignment." },

  // ── flags that carry a secret ──
  { id: 'flag-token-space', command: `deploy --token ${S1} --verbose`, secrets: [S1], keep: ['deploy --token', '--verbose'], why: 'Brief: `--token`, "with `=` or a space".' },
  { id: 'flag-token-equals', command: `deploy --token=${S1} --verbose`, secrets: [S1], keep: ['deploy --token', '--verbose'], why: 'Brief: `--token` with `=`.' },
  { id: 'flag-token-double-quoted', command: `deploy --token "${W1} ${W2}" --verbose`, secrets: [W1, W2], keep: ['deploy --token', '--verbose'], why: 'Brief: flags "quoted or not". Today the mask takes the first word only.' },
  { id: 'flag-token-equals-single-quoted', command: `deploy --token='${W1} ${W2}' --verbose`, secrets: [W1, W2], keep: ['deploy --token', '--verbose'], why: 'Brief: flags with `=`, quoted.' },
  { id: 'flag-password-equals', command: `mysql -h db -u root --password=${S1} app`, secrets: [S1], keep: ['mysql -h db -u root --password', ' app'], why: 'Brief: `--password`.' },
  { id: 'flag-password-space', command: `docker login --username me --password ${S1} ghcr.io`, secrets: [S1], keep: ['--username me --password', 'ghcr.io'], why: 'Brief: `--password` with a space.' },
  { id: 'flag-passwd', command: `tool --passwd ${S1} --host db`, secrets: [S1], keep: ['--host db'], why: 'Brief: `--passwd`.' },
  { id: 'flag-secret', command: `tool --secret ${S1} --host db`, secrets: [S1], keep: ['--host db'], why: 'Brief: `--secret`.' },
  { id: 'flag-api-key', command: `stripe --api-key ${S1} customers list`, secrets: [S1], keep: ['customers list'], why: 'Brief: `--api-key`.' },
  { id: 'flag-api-key-underscore', command: `tool --api_key=${S1} run`, secrets: [S1], keep: [' run'], why: 'Brief: `--api-key` "and their like".' },
  { id: 'flag-apikey', command: `tool --apikey ${S1} run`, secrets: [S1], keep: [' run'], why: 'Brief: `--api-key` and their like.' },
  { id: 'flag-access-token', command: `tool --access-token ${S1} --prod`, secrets: [S1], keep: ['--prod'], why: 'Brief: `--access-token`.' },
  { id: 'flag-client-secret', command: `oauth2l fetch --client-secret ${S1} --scope cloud-platform`, secrets: [S1], keep: ['--scope cloud-platform'], why: 'Brief: `--client-secret`.' },
  { id: 'flag-auth', command: `tool --auth ${S1} sync`, secrets: [S1], keep: [' sync'], why: 'Brief: `--auth`.' },
  { id: 'flag-auth-user-password', command: `tool --auth=ada:${S1} sync`, secrets: [S1], keep: [' sync'], why: 'Brief: `--auth`; its value often is `user:password`.' },
  { id: 'flag-auth-token', command: `npx some-cli --auth-token ${S1} publish`, secrets: [S1], keep: ['publish'], why: 'Brief: "and their like".' },
  { id: 'flag-github-token', command: `release-tool --github-token ${S1} --draft`, secrets: [S1], keep: ['--draft'], why: 'Brief: "and their like".' },
  { id: 'flag-refresh-token', command: `tool --refresh-token=${S1} login`, secrets: [S1], keep: [' login'], why: 'Brief: "and their like".' },
  { id: 'flag-key', command: `tool --key ${S1} encrypt`, secrets: [S1], keep: ['encrypt'], why: 'Today\'s mask already treats `--key` as secret; a stricter one must not lose it.' },
  { id: 'flag-upper-case', command: `tool --TOKEN ${S1} run`, secrets: [S1], keep: [' run'], why: 'Flags in any case, as today (`/i`).' },
  { id: 'flag-title-case', command: `tool --Password ${S1} run`, secrets: [S1], keep: [' run'], why: 'Flags in any case.' },
  { id: 'flag-escaped-space-value', command: `tool --password ${W1}\\ ${W2} --verbose`, secrets: [W1, W2], keep: ['--verbose'], why: 'An escaped space is inside the value.' },
  { id: 'flag-open-quote', command: `tool --password '${W1} ${W2}`, secrets: [W1, W2], keep: ['tool --password'], why: 'Brief: an open quote runs to the end.' },
  { id: 'flag-inside-bash-c', command: `bash -c "deploy --token ${S1} && echo ok"`, secrets: [S1], keep: ['echo ok'], why: 'A script in quotes runs: its flags are real.' },
  { id: 'flag-empty-then-flag', command: 'deploy --token= --verbose', secrets: [], keep: ['--verbose'], why: 'An empty value ends at the space.' },
  { id: 'flag-token-at-end', command: 'deploy --token', secrets: [], keep: ['deploy --token'], why: 'A flag with nothing after it has no value to hide.' },
  { id: 'flag-token-then-flag', command: 'deploy --token --verbose', secrets: [], keep: ['--verbose'], debatable: true, why: 'Without knowing the program `--verbose` could be the value; it reads as a flag.' },
  { id: 'flag-curl-u', command: `curl -u ada:${S1} https://api.example.com/v1`, secrets: [S1], keep: ['curl -u', 'https://api.example.com/v1'], why: 'Brief: "`curl -u user:pass` and `--user user:pass`".' },
  { id: 'flag-curl-u-empty-user', command: `curl -u :${S1} https://api.example.com/v1`, secrets: [S1], keep: ['curl -u', 'https://api.example.com/v1'], why: 'An empty user, as in finding 1\'s URL.' },
  { id: 'flag-curl-user', command: `curl --user ada:${S1} https://api.example.com/v1`, secrets: [S1], keep: ['curl --user', 'https://api.example.com/v1'], why: 'Brief: `--user user:pass`.' },
  { id: 'flag-curl-user-equals', command: `curl --user=ada:${S1} https://api.example.com/v1`, secrets: [S1], keep: ['https://api.example.com/v1'], why: 'Brief: `--user`, with `=`.' },
  { id: 'flag-curl-u-quoted-spaces', command: `curl -u "ada:${W1} ${W2}" https://api.example.com/v1`, secrets: [W1, W2], keep: ['https://api.example.com/v1'], why: 'Brief: quoted or not; a password with spaces.' },
  { id: 'flag-curl-u-joined', command: `curl -uada:${S1} https://api.example.com/v1`, secrets: [S1], keep: ['https://api.example.com/v1'], why: "Band brief, \"Still open at `febcbf1`: `mask()` shows the secret in\" \"joined flags (`curl -su me:…`)\" and `curl -u'me:…'`: the flag and its value in one word. curl takes a short option joined to its value (curl manual, \"Options\"). Corrected: was debatable." },
  { id: 'flag-curl-oauth2-bearer', command: `curl --oauth2-bearer ${S1} https://api.example.com/v1`, secrets: [S1], keep: ['https://api.example.com/v1'], debatable: true, why: "curl's own flag for a Bearer token; the brief's \"`Bearer` values wherever they stand\"." },
  { id: 'flag-sshpass-p', command: `sshpass -p ${S1} ssh me@host.example.com`, secrets: [S1], keep: ['ssh me@host.example.com'], why: "Band brief, \"Still open at `febcbf1`: `mask()` shows the secret in\" `sudo sshpass -p …`, `/usr/bin/sshpass -p …`: sshpass reads its password from `-p`, here with nothing before it. Corrected: was debatable." },
  { id: 'flag-mysql-p-joined', command: `mysql -u root -p${S1} app`, secrets: [S1], keep: ['mysql -u root'], why: "Band brief, \"Still open at `febcbf1`: `mask()` shows the secret in\" `mysql -p'…'`, `mysql -p\"…\"`: mysql takes the password joined to `-p` (MySQL manual, --password); this is the bare form of those. Corrected: was debatable." },
  { id: 'flag-docker-login-p', command: `docker login -u me -p ${S1} ghcr.io`, secrets: [S1], keep: ['ghcr.io'], why: "Band brief, \"Still open at `febcbf1`: `mask()` shows the secret in\" `time docker login -p …`: `-p` is `--password` to docker login (docker login reference), here with nothing before it. Corrected: was debatable." },
  { id: 'flag-redis-a', command: `redis-cli -h cache -a ${S1} ping`, secrets: [S1], keep: ['ping'], why: "Band brief, \"Still open at `febcbf1`: `mask()` shows the secret in\" `docker exec r redis-cli -a …`: `-a` is redis-cli's password. Corrected: was debatable." },
  { id: 'flag-gh-secret-body', command: `gh secret set API_KEY --body ${S1} --repo o/r`, secrets: [S1], keep: ['gh secret set API_KEY', '--repo o/r'], debatable: true, why: "`--body` holds the secret's value here (gh secret set manual); the name of the flag says nothing." },
  { id: 'flag-aws-configure-set', command: `aws configure set aws_secret_access_key ${S2}`, secrets: [S2], keep: ['aws configure set aws_secret_access_key'], debatable: true, why: 'A secret-named word followed by its value as the next argument.' },
  { id: 'flag-openssl-pass', command: `openssl enc -aes-256-cbc -pass pass:${S1} -in a -out b`, secrets: [S1], keep: ['-in a -out b'], debatable: true, why: "openssl's `pass:` form writes the password into the command (openssl passphrase-options)." },
  { id: 'flag-sentry-dsn', command: 'sentry-cli send-event --dsn https://' + DSN_KEY + '@o1.ingest.sentry.io/2 -m hi', secrets: [DSN_KEY], keep: ['o1.ingest.sentry.io/2'], why: "A Sentry DSN holds its key as the URL's user (Sentry docs, DSN): brief, \"a token as the user (`https://<token>@host`)\". Thirty-two random hex characters, so the second net covers it too. Corrected: was debatable, and its key was one seed repeated." },

  // ── the forms the band brief lists as still open at febcbf1 ──
  // Band brief, "Still open at `febcbf1`: `mask()` shows the secret in" items 1 to 4, and their neighbours.
  { id: 'open-sql-password-equals', command: `psql -c "ALTER ROLE me SET password = '${S1}'"`, secrets: [S1], keep: ['psql -c'], why: 'Band brief, still open 1: "`password = …` with spaces round the sign, in a heredoc or in quotes (`psql -c "ALTER ROLE me SET password = \'…\'"`)".' },
  { id: 'open-ini-heredoc-password', command: `cat > app.ini <<'EOF'\n[db]\nuser = app\npassword = ${WORDS}\nEOF`, secrets: [WORDS], keep: ["cat > app.ini <<'EOF'", 'user = app'], why: 'Still open 1: `password = …` in a heredoc. A password that is words, so only the name before it can mark it (band brief: "Names are then needed only for passwords that are words").' },
  { id: 'open-toml-heredoc-password', command: `cat > config.toml <<EOF\n[database]\nhost = "db"\npassword = "${WORDS}"\nEOF`, secrets: [WORDS], keep: ['cat > config.toml <<EOF', 'host = "db"'], why: 'Still open 1, as TOML writes it: the value quoted.' },
  { id: 'open-quoted-password-spaces', command: `echo "db_password = ${S1}" >> app.conf`, secrets: [S1], keep: ['>> app.conf'], why: 'Still open 1: `password = …` in quotes, the name with a prefix.' },
  { id: 'open-sql-with-password', command: `psql -c "CREATE ROLE app LOGIN WITH PASSWORD '${WORDS}'"`, secrets: [WORDS], keep: ['psql -c'], debatable: true, why: "PostgreSQL's own form (CREATE ROLE, PASSWORD 'password'): no sign between the word and the value. The brief names `password = …`; the secret is the same." },
  { id: 'open-mysql-identified-by', command: `mysql -e "ALTER USER 'app'@'%' IDENTIFIED BY '${WORDS}'"`, secrets: [WORDS], keep: ['mysql -e'], debatable: true, why: "MySQL's form (ALTER USER … IDENTIFIED BY 'auth_string'): no word `password` at all." },
  { id: 'open-mysql-p-single', command: `mysql -u root -p'${S1}' app`, secrets: [S1], keep: ['mysql -u root', ' app'], why: "Still open 2: \"`mysql -p'…'`\": the flag and a quoted value in one word." },
  { id: 'open-mysql-p-double', command: `mysql -u root -p"${S1}" app`, secrets: [S1], keep: ['mysql -u root', ' app'], why: 'Still open 2: `mysql -p"…"`.' },
  { id: 'open-mysql-p-quoted-space', command: `mysql -u root -p'${W1} ${W2}' app`, secrets: [W1, W2], keep: ['mysql -u root', ' app'], why: 'Still open 2: "also with a space … inside the quotes".' },
  { id: 'open-mysql-p-quoted-metachar', command: `mysql -u root -p"${S1};${S2}|${S3}" app && echo ok`, secrets: [S1, S2, S3], keep: ['mysql -u root', ' app && echo ok'], why: 'Still open 2: "also with a space, `;` or `|` inside the quotes". Inside quotes they end nothing.' },
  { id: 'open-mysql-long-password-quoted', command: `mysql -u root --password='${W1} ${W2}' app`, secrets: [W1, W2], keep: ['mysql -u root --password', ' app'], why: 'The long form beside the short one: `--password=` with a quoted value that holds a space.' },
  { id: 'open-curl-u-joined-single', command: `curl -u'ada:${S1}' https://api.example.com/v1`, secrets: [S1], keep: ['https://api.example.com/v1'], why: "Still open 2: \"`curl -u'me:…'`\"." },
  { id: 'open-curl-u-joined-double-space', command: `curl -u"ada:${W1} ${W2}" https://api.example.com/v1`, secrets: [W1, W2], keep: ['https://api.example.com/v1'], why: 'Still open 2: the same in double quotes, with a space.' },
  { id: 'open-curl-su', command: `curl -su ada:${S1} https://api.example.com/v1`, secrets: [S1], keep: ['https://api.example.com/v1'], why: 'Still open 2: "joined flags (`curl -su me:…`)". curl reads `-su` as `-s -u` (curl manual, "Options").' },
  { id: 'open-curl-fssl-u-joined', command: `curl -fsSLuada:${S1} https://api.example.com/v1`, secrets: [S1], keep: ['https://api.example.com/v1'], why: 'Still open 2: joined flags with the value joined too: `-f -s -S -L -u ada:…`.' },
  { id: 'open-curl-b', command: `curl -b 'session=${S1}' https://app.example.com/me`, secrets: [S1], keep: ['https://app.example.com/me'], why: 'Still open 2: "cookies given with `curl -b`".' },
  { id: 'open-curl-cookie', command: `curl --cookie "session=${S1}; theme=dark" https://app.example.com/me`, secrets: [S1], keep: ['https://app.example.com/me'], why: 'Still open 2: `-b` is `--cookie` (curl manual).' },
  { id: 'open-curl-b-joined', command: `curl -b"session=${S1}" https://app.example.com/me`, secrets: [S1], keep: ['https://app.example.com/me'], why: 'Still open 2: `-b` with its value joined, the two kinds of fault in one word.' },
  { id: 'open-sudo-sshpass', command: `sudo sshpass -p ${S1} ssh me@host.example.com`, secrets: [S1], keep: ['ssh me@host.example.com'], why: 'Still open 3: "`sudo sshpass -p …`".' },
  { id: 'open-path-sshpass', command: `/usr/bin/sshpass -p ${S1} ssh me@host.example.com`, secrets: [S1], keep: ['ssh me@host.example.com'], why: 'Still open 3: "`/usr/bin/sshpass -p …`".' },
  { id: 'open-docker-exec-redis', command: `docker exec r redis-cli -a ${S1} ping`, secrets: [S1], keep: ['docker exec r redis-cli -a', ' ping'], why: 'Still open 3: "`docker exec r redis-cli -a …`".' },
  { id: 'open-time-docker-login', command: `time docker login -u me -p ${S1} ghcr.io`, secrets: [S1], keep: ['ghcr.io'], why: 'Still open 3: "`time docker login -p …`".' },
  { id: 'open-helm-registry-login', command: `helm registry login registry.example.com -u me -p ${S1}`, secrets: [S1], keep: ['helm registry login registry.example.com -u me -p'], why: 'Still open 3: "`helm registry login -p …`" (helm registry login: `-p, --password`).' },
  { id: 'open-env-sshpass', command: `env LANG=C sshpass -p ${S1} rsync -a dist/ me@host.example.com:/srv/app`, secrets: [S1], keep: ['rsync -a dist/ me@host.example.com:/srv/app'], why: 'Still open 3, a neighbour: behind `env` and an assignment.' },
  { id: 'open-kubectl-exec-redis', command: `kubectl exec -it redis-0 -- redis-cli -a ${S1} info`, secrets: [S1], keep: ['kubectl exec -it redis-0 --', ' info'], why: 'Still open 3, a neighbour: behind `kubectl exec … --`.' },
  { id: 'open-ssh-remote-mysql', command: `ssh db.example.com "mysql -u root -p${S1} app"`, secrets: [S1], keep: ['ssh db.example.com'], why: 'Still open 3, a neighbour: the program is in the remote command that ssh hands on, inside quotes.' },
  { id: 'open-sshpass-joined-quoted', command: `sshpass -p'${S1}' ssh me@host.example.com`, secrets: [S1], keep: ['ssh me@host.example.com'], why: 'Still open 2 and 3 at once: sshpass with the value joined to `-p` and quoted.' },
  { id: 'open-nohup-path-docker-login', command: `nohup /usr/local/bin/docker login -u me -p ${S1} ghcr.io &`, secrets: [S1], keep: ['ghcr.io &'], why: 'Still open 3, a neighbour: behind `nohup`, and named by its path.' },
  { id: 'open-bearer-after-quote', command: `curl -H "Authorization: Bearer "${S1} https://api.example.com`, secrets: [S1], keep: ['https://api.example.com'], why: 'Still open 4: "a word that goes on after its quote ends: `"Authorization: Bearer "…`".' },
  { id: 'open-api-key-after-quote', command: `curl -H 'X-Api-Key: '${S1} https://api.example.com`, secrets: [S1], keep: ['https://api.example.com'], why: "Still open 4: \"`'X-Api-Key: '…`\"." },
  { id: 'open-flag-after-empty-quote', command: `deploy --token ""${S1} --verbose`, secrets: [S1], keep: ['--verbose'], why: 'Still open 4, a neighbour: an empty quote, and the value goes on after it.' },
  { id: 'open-assign-after-empty-quote', command: `API_KEY=''${S1} npm start`, secrets: [S1], keep: ['npm start'], why: 'Still open 4, a neighbour: an assignment whose value goes on after an empty quote.' },
  { id: 'flag-line-goes-on', command: `curl -u ada:${S1} \\\n  -H 'Accept: application/json' \\\n  https://api.example.com/v1`, secrets: [S1], keep: ["-H 'Accept: application/json'", 'https://api.example.com/v1'], why: 'A command that goes on over lines with `\\` (band brief: "lines that go on", settled at febcbf1; keep the tests).' },
  { id: 'assign-line-goes-on', command: `API_KEY=${S1} \\\n  DEBUG=1 \\\n  npm start`, secrets: [S1], keep: ['npm start'], why: 'As `flag-line-goes-on`, for an assignment.' },
  { id: 'flag-value-split-by-continuation', command: `deploy --token \\\n  ${S1} --verbose`, secrets: [S1], keep: ['--verbose'], why: 'A backslash and a newline join the flag to its value: bash reads one command.' },
  { id: 'flag-in-backticks', command: `echo \`deploy --token ${S1}\` > out.txt`, secrets: [S1], keep: ['> out.txt'], why: 'Band brief: "flags in quoted commands and backticks", settled at febcbf1; keep the tests.' },
  { id: 'flag-value-before-and', command: `deploy --token ${S1}&& echo ok`, secrets: [S1], keep: ['&& echo ok'], why: 'The value ends where `&&` begins, with no space before it; the command after it stays.' },
  { id: 'assign-git-credential', command: `printf 'protocol=https\\nhost=github.com\\nusername=ada\\npassword=${S1}\\n' | git credential approve`, secrets: [S1], keep: ['| git credential approve', 'host=github.com'], why: "How a password is handed to git's credential helpers (git-credential manual, input format): `password=` inside a quoted word, lines written with `\\n`." },
  { id: 'netrc-heredoc', command: `cat >> ~/.netrc <<'EOF'\nmachine api.example.com login ada password ${WORDS}\nEOF`, secrets: [WORDS], keep: ['cat >> ~/.netrc', 'machine api.example.com login ada'], debatable: true, why: 'A .netrc line names its password with a space and no sign (curl manual, .netrc). The brief names `password = …`; the secret is a word password.' },

  // ── URLs ──
  { id: 'url-user-password', command: `git clone ${userinfo('https', 'ada', S1, 'github.com/o/r.git')}`, secrets: [S1], keep: ['git clone https://', 'github.com/o/r.git'], why: 'Brief: URLs, `://user:pw@`.' },
  { id: 'url-empty-user', command: `redis-cli -u ${userinfo('redis', '', S1, 'localhost:6379/0')} ping`, secrets: [S1], keep: ['localhost:6379/0', 'ping'], why: 'Finding 1: "handle a URL with an empty user (`://:pw@host`)". Today the user part must not be empty.' },
  { id: 'url-at-in-password', command: `psql "${userinfo('postgresql', 'app', S1 + '@' + S2, 'db.example.com:5432/app')}"`, secrets: [S1, S2], keep: ['db.example.com:5432/app'], why: 'Finding 1: "mask up to the last `@` before the path". Today the mask stops at the first `@` and shows the rest.' },
  { id: 'url-several-at', command: `curl ${userinfo('https', 'ada', [S1, S2, S3].join('@'), 'host.example.com/x')}`, secrets: [S1, S2, S3], keep: ['host.example.com/x'], why: 'Finding 1: up to the last `@` before the path.' },
  { id: 'url-at-in-path', command: `curl ${userinfo('https', 'ada', S1, 'api.example.com/users/@me')}`, secrets: [S1], keep: ['api.example.com/users/@me'], why: 'The last `@` *before the path*: one in the path is part of the path.' },
  { id: 'url-at-in-query', command: `curl "${userinfo('https', 'ada', S1, 'api.example.com/x?email=a@b.example')}"`, secrets: [S1], keep: ['api.example.com/x?email=a@b.example'], why: 'An `@` in the query is after the path begins.' },
  { id: 'url-at-in-later-word', command: `curl ${userinfo('https', 'ada', S1, 'api.example.com/x')} -d @body.json`, secrets: [S1], keep: ['api.example.com/x -d @body.json'], why: 'A URL ends at a space: an `@` in the next word is not part of its password.' },
  { id: 'url-ipv6-host', command: `psql ${userinfo('postgres', 'app', S1, '[::1]:5432/app')}`, secrets: [S1], keep: ['[::1]:5432/app'], why: 'Colons in an IPv6 host come after the `@`.' },
  { id: 'url-upper-case-scheme', command: `curl ${userinfo('HTTPS', 'ada', S1, 'api.example.com/')}`, secrets: [S1], keep: ['api.example.com/'], why: 'A scheme is case-insensitive (RFC 3986, section 3.1).' },
  { id: 'url-mongodb-srv', command: `mongosh "${userinfo('mongodb+srv', 'app', S1, 'cluster0.ab12c.mongodb.net/db')}"`, secrets: [S1], keep: ['cluster0.ab12c.mongodb.net/db'], why: 'A scheme may hold `+` (RFC 3986, section 3.1).' },
  { id: 'url-percent-encoded', command: `psql ${userinfo('postgres', 'app', S1 + '%40' + S2, 'db.example.com/app')}`, secrets: [S1, S2], keep: ['db.example.com/app'], why: 'A percent-encoded `@` is part of the password.' },
  { id: 'url-colon-in-password', command: `curl ${userinfo('https', 'ada', S1 + ':' + S2, 'host.example.com/')}`, secrets: [S1, S2], keep: ['host.example.com/'], why: 'Everything after the first `:` of the user part is the password.' },
  { id: 'url-two', command: `git remote set-url origin ${userinfo('https', 'ada', S1, 'github.com/o/r.git')} && git push ${userinfo('https', 'bot', S2, 'gitlab.com/o/r.git')}`, secrets: [S1, S2], keep: ['github.com/o/r.git', '&& git push', 'gitlab.com/o/r.git'], why: 'Every URL, not the first.' },
  { id: 'url-token-as-user', command: 'git clone https://' + GHP + '@github.com/o/r.git', secrets: seen(GHP), keep: ['github.com/o/r.git'], why: 'Brief: "a token as the user (`https://<token>@host`)".' },
  { id: 'url-x-access-token', command: `git clone ${userinfo('https', 'x-access-token', GHS, 'github.com/o/r.git')}`, secrets: seen(GHS), keep: ['github.com/o/r.git'], why: "How a GitHub App's installation token goes into a clone URL (GitHub docs, authenticating as an app installation)." },
  { id: 'url-oauth2-user', command: `git clone ${userinfo('https', 'oauth2', GLPAT, 'gitlab.com/o/r.git')}`, secrets: seen(GLPAT), keep: ['gitlab.com/o/r.git'], why: "GitLab's documented clone URL with a token as the password." },
  { id: 'url-hex-token-as-user', command: 'git clone https://' + HEX40 + '@github.com/o/r.git', secrets: [HEX40], keep: ['github.com/o/r.git'], why: "Forty hex characters as a URL's user: brief, \"a token as the user (`https://<token>@host`)\". Band brief, the second net: \"a run of twelve characters or more that mixes digits with letters the way no word, path, version, date or identifier does is covered wherever it stands, whatever is before it.\" The exception is for commit ids behind `git`, and a URL's user is no commit id. Corrected: was debatable, and its token was one seed repeated." },
  { id: 'url-plain-user', command: 'git clone https://ada@github.com/o/r.git', secrets: [], keep: ['git clone https://ada@github.com/o/r.git'], debatable: true, why: 'A user name alone is not a secret; only a token as the user is. Hiding it would be safe and less readable.' },
  { id: 'url-query-token', command: `curl "https://api.example.com/v1/items?token=${S1}&page=2"`, secrets: [S1], keep: ['api.example.com/v1/items', 'page=2'], why: 'Brief: "Secret-named query values (`?token=`".' },
  { id: 'url-query-access-token', command: `curl "https://graph.example.com/me?fields=id&access_token=${S1}"`, secrets: [S1], keep: ['graph.example.com/me', 'fields=id'], why: 'Brief: `&access_token=`.' },
  { id: 'url-query-key', command: `curl "https://maps.example.com/api?key=${S1}&q=paris"`, secrets: [S1], keep: ['maps.example.com/api', 'q=paris'], why: 'Brief: `&key=`.' },
  { id: 'url-query-client-secret', command: `curl "https://auth.example.com/token?client_id=web-app&client_secret=${S1}&grant_type=client_credentials"`, secrets: [S1], keep: ['client_id=web-app', 'grant_type=client_credentials'], why: 'A secret-named query value among ordinary ones.' },
  { id: 'url-query-camel-case', command: `curl "https://api.example.com/q?apiKey=${S1}"`, secrets: [S1], keep: ['api.example.com/q'], why: 'Names in any case.' },
  { id: 'url-query-upper-case', command: `curl "https://api.example.com/q?TOKEN=${S1}"`, secrets: [S1], keep: ['api.example.com/q'], why: 'Names in any case.' },
  { id: 'url-query-password', command: `curl "https://api.example.com/login?user=ada&password=${S1}"`, secrets: [S1], keep: ['user=ada'], why: 'A secret-named query value.' },
  { id: 'url-query-unquoted', command: `curl https://api.example.com/q?token=${S1}&page=2`, secrets: [S1], keep: ['api.example.com/q'], why: 'The same with no quotes: the value ends at `&`, where the shell also ends the command, so `page=2` is asserted nowhere.' },
  { id: 'url-query-jdbc', command: `java -jar app.jar --url "jdbc:postgresql://db.example.com/app?user=app&password=${S1}"`, secrets: [S1], keep: ['db.example.com/app'], why: 'A JDBC URL carries its password in the query.' },
  { id: 'url-fragment-token', command: `open "https://app.example.com/cb#access_token=${S1}&state=x"`, secrets: [S1], keep: ['app.example.com/cb'], debatable: true, why: "OAuth's implicit flow returns the token in the fragment (RFC 6749, section 4.2.2). The brief says query." },
  { id: 'url-query-signature', command: `curl "https://bucket.s3.amazonaws.com/f?X-Amz-Credential=a&X-Amz-Signature=${HEX40}"`, secrets: [HEX40], keep: ['bucket.s3.amazonaws.com/f'], why: "A presigned URL works as a credential until it expires (AWS docs, presigned URLs). Its name is not on the brief's list, but Band brief, the second net: \"a run of twelve characters or more that mixes digits with letters the way no word, path, version, date or identifier does is covered wherever it stands, whatever is before it.\" Corrected: was debatable, and its value was one seed repeated." },
  { id: 'url-slash-in-password', command: `curl ${userinfo('https', 'ada', S1 + '/' + S2, 'host.example.com/x')}`, secrets: [S1, S2], keep: ['host.example.com/x'], debatable: true, why: 'An unencoded `/` ends the authority by RFC 3986, so a parser reads the rest as a path. The password is still written there; hiding both halves is the safe reading.' },

  // ── headers, Bearer and Basic ──
  { id: 'header-bearer-double', command: `curl -H "Authorization: Bearer ${S1}" https://api.example.com/v1/me`, secrets: [S1], keep: ['Authorization', 'https://api.example.com/v1/me'], why: 'Finding 1: "Also mask `Authorization:`, `Bearer` and `Basic` values".' },
  { id: 'header-bearer-single', command: `curl -H 'Authorization: Bearer ${S1}' https://api.example.com/v1/me`, secrets: [S1], keep: ['Authorization', 'https://api.example.com/v1/me'], why: 'The same in single quotes.' },
  { id: 'header-basic', command: `curl -H 'Authorization: Basic ${body('YWRhOlp0OHFM', 24)}==' https://api.example.com/v1/me`, secrets: seen(body('YWRhOlp0OHFM', 24)), keep: ['https://api.example.com/v1/me'], why: 'Finding 1: `Basic` values.' },
  { id: 'header-token-scheme', command: `curl -H "Authorization: token ${S1}" https://api.github.com/user`, secrets: [S1], keep: ['https://api.github.com/user'], why: "GitHub's REST docs accept `Authorization: token …`: the whole value of an `Authorization:` header is the secret, whatever its scheme." },
  { id: 'header-proxy', command: `curl -H "Proxy-Authorization: Basic ${S1}" --proxy http://proxy:3128 https://example.com`, secrets: [S1], keep: ['--proxy http://proxy:3128 https://example.com'], why: 'Brief: `Proxy-Authorization:`.' },
  { id: 'header-cookie', command: `curl -H "Cookie: session=${S1}; theme=dark" https://app.example.com`, secrets: [S1], keep: ['https://app.example.com'], why: 'Brief: `Cookie:`.' },
  { id: 'header-x-api-key', command: `curl -H "X-Api-Key: ${S1}" https://api.example.com`, secrets: [S1], keep: ['https://api.example.com'], why: 'Brief: `X-Api-Key:`.' },
  { id: 'header-lower-case', command: `curl -H "x-api-key: ${S1}" https://api.example.com`, secrets: [S1], keep: ['https://api.example.com'], why: 'Header names are case-insensitive (RFC 9110, section 5.1).' },
  { id: 'header-upper-case', command: `curl -H "AUTHORIZATION: BEARER ${S1}" https://api.example.com`, secrets: [S1], keep: ['https://api.example.com'], why: 'Header names, and the scheme (RFC 9110, section 11.1), in any case.' },
  { id: 'header-no-space', command: `curl -H 'Authorization:Bearer ${S1}' https://api.example.com`, secrets: [S1], keep: ['https://api.example.com'], why: 'The space after the colon is optional (RFC 9110, section 5.6.3).' },
  { id: 'header-joined-flag', command: `curl -H"Authorization: Bearer ${S1}" https://api.example.com`, secrets: [S1], keep: ['https://api.example.com'], why: 'curl takes `-H` joined to its value.' },
  { id: 'header-long-flag-equals', command: `curl --header="Authorization: Bearer ${S1}" https://api.example.com`, secrets: [S1], keep: ['https://api.example.com'], why: '`--header=` followed by the header.' },
  { id: 'header-wget', command: `wget --header='Authorization: Bearer ${S1}' https://api.example.com/f.zip`, secrets: [S1], keep: ['https://api.example.com/f.zip'], why: 'wget writes headers the same way.' },
  { id: 'header-escaped-spaces', command: `curl -H Authorization:\\ Bearer\\ ${S1} https://api.example.com`, secrets: [S1], keep: ['https://api.example.com'], why: 'An unquoted header with escaped spaces is one word.' },
  { id: 'header-then-more', command: `curl -H "Authorization: Bearer ${S1}" -H "Accept: application/json" -d '{"a":1}' https://api.example.com/v1`, secrets: [S1], keep: ['-H "Accept: application/json"', `-d '{"a":1}'`, 'https://api.example.com/v1'], why: "Brief: \"A header's own quotes close it, and the rest of the command stays readable.\"" },
  { id: 'header-httpie', command: `http GET api.example.com/me Authorization:'Bearer ${S1}'`, secrets: [S1], keep: ['http GET api.example.com/me'], why: 'HTTPie writes a header as `Name:value`, the value quoted (HTTPie docs, request items).' },
  { id: 'header-git-extraheader', command: `git -c http.extraheader="AUTHORIZATION: basic ${S1}" clone https://github.com/o/r.git`, secrets: [S1], keep: ['clone https://github.com/o/r.git'], why: "How actions/checkout hands its token to git: an extraheader in lower-case `basic`." },
  { id: 'header-x-auth-token', command: `curl -H "X-Auth-Token: ${S1}" https://api.example.com`, secrets: [S1], keep: ['https://api.example.com'], why: 'Brief: headers "and the like": one named for a token.' },
  { id: 'header-private-token', command: `curl -H "PRIVATE-TOKEN: ${S1}" https://gitlab.com/api/v4/user`, secrets: [S1], keep: ['https://gitlab.com/api/v4/user'], why: "Brief: headers \"`Authorization:`, `Proxy-Authorization:`, `Cookie:`, `X-Api-Key:` and the like\"; a header named for a token is one of the like, as `header-x-auth-token` holds. GitLab's REST API takes a token in `PRIVATE-TOKEN:` (GitLab docs, REST API authentication). Corrected: was debatable." },
  { id: 'header-vault-token', command: `curl -H "X-Vault-Token: ${S1}" https://vault.example.com/v1/secret/data/app`, secrets: [S1], keep: ['https://vault.example.com/v1/secret/data/app'], why: "As `header-private-token`: Vault's HTTP API takes its token in `X-Vault-Token:` (Vault docs, HTTP API). Corrected: was debatable." },
  { id: 'header-apikey', command: `curl -H "apikey: ${S1}" https://xyz.supabase.co/rest/v1/items`, secrets: [S1], keep: ['https://xyz.supabase.co/rest/v1/items'], why: "As `header-private-token`: `X-Api-Key:` without the `X-`. Supabase's REST API takes its key in `apikey:`. Corrected: was debatable." },
  { id: 'header-open-quote', command: `curl -H "Authorization: Bearer ${S1}`, secrets: [S1], keep: ['curl -H'], why: 'Brief: an open quote runs to the end.' },
  { id: 'bearer-anywhere', command: `echo "Bearer ${S1}" | pbcopy`, secrets: [S1], keep: ['| pbcopy'], why: 'Brief: "`Bearer`/`Basic` values wherever they stand".' },
  { id: 'bearer-in-json', command: `curl -d '{"auth":"Bearer ${S1}"}' https://api.example.com`, secrets: [S1], keep: ['https://api.example.com'], why: 'Brief: Bearer values wherever they stand.' },
  { id: 'bearer-jwt', command: `curl -H "Authorization: Bearer ${JWT}" https://api.example.com`, secrets: seen(JWT), keep: ['https://api.example.com'], why: 'A JSON web token as the Bearer value: dots inside are part of it.' },

  // ── JSON and form bodies ──
  { id: 'body-json-password', command: `curl -d '{"password": "${S1}", "user": "ada"}' https://api.example.com/login`, secrets: [S1], keep: ['"user": "ada"', 'https://api.example.com/login'], why: 'Brief: "JSON or form bodies on the command line: `"password": "x"`".' },
  { id: 'body-json-compact', command: `curl -d '{"api_key":"${S1}"}' https://api.example.com`, secrets: [S1], keep: ['https://api.example.com'], why: 'The same with no spaces.' },
  { id: 'body-json-escaped-quote', command: `curl -d '{"password":"${S1}\\"${S2}"}' https://api.example.com`, secrets: [S1, S2], keep: ['https://api.example.com'], why: 'An escaped quote inside a JSON string does not end it.' },
  { id: 'body-json-in-double-quotes', command: `curl -d "{\\"password\\": \\"${S1}\\"}" https://api.example.com`, secrets: [S1], keep: ['https://api.example.com'], why: 'JSON inside a double-quoted shell word: its quotes are escaped.' },
  { id: 'body-json-camel-and-snake', command: `curl -d '{"accessToken":"${S1}","refresh_token":"${S2}"}' https://api.example.com`, secrets: [S1, S2], keep: ['https://api.example.com'], why: 'Secret-named keys in any case.' },
  { id: 'body-json-nested', command: `curl -d '{"auth":{"password":"${S1}"},"page":2}' https://api.example.com`, secrets: [S1], keep: ['"page":2', 'https://api.example.com'], why: 'A secret key in a nested object; the keys after it stay.' },
  { id: 'body-json-plain', command: `curl -d '{"name":"ada","page":2}' https://api.example.com`, secrets: [], keep: [`curl -d '{"name":"ada","page":2}' https://api.example.com`], why: 'Keys that name nothing secret stay.' },
  { id: 'body-form', command: `curl -d "username=ada&password=${S1}" https://api.example.com/login`, secrets: [S1], keep: ['username=ada', 'https://api.example.com/login'], why: 'Brief: form bodies, `password=x`.' },
  { id: 'body-form-urlencode', command: `curl --data-urlencode "client_secret=${S1}" https://auth.example.com/token`, secrets: [S1], keep: ['https://auth.example.com/token'], why: 'A form field set one at a time.' },
  { id: 'body-form-bare', command: `curl -d password=${S1} https://api.example.com/login`, secrets: [S1], keep: ['https://api.example.com/login'], why: 'Brief: `password=x`, unquoted.' },
  { id: 'body-yaml', command: `echo 'password: ${S1}' >> config.yml`, secrets: [S1], keep: ['>> config.yml'], why: "Band brief, item 9, names `sed 's/password: .*/password: …/'` as a fault: `password: value` inside a quoted word is a secret. This is the same text written into a YAML file. Corrected: was debatable." },
  { id: 'body-python-dict', command: `python -c "import requests; requests.post(u, json={'password': '${S1}'})"`, secrets: [S1], keep: ['python -c'], why: "Band brief, item 9: \"A quoted name that says it's a secret, then `:`, then a value, is one wherever it stands.\" Here the name is in single quotes. Corrected: was debatable." },
  // Band brief, item 9: "`mask()` reads JSON only inside a quoted shell word … A quoted
  // name that says it's a secret, then `:`, then a value, is one wherever it stands."
  { id: 'json-heredoc', command: `curl -d @- https://api.example.com/login <<'E'\n{"user":"ada","password":"${WORDS}"}\nE`, secrets: [WORDS], keep: ['curl -d @- https://api.example.com/login', '"user":"ada"'], why: 'Band brief, item 9: "`curl -d @- … <<\'E\'` with `{"password":"hunter-two"}` on the next line is drawn as it is."' },
  { id: 'json-heredoc-unquoted-delimiter', command: `cat <<EOF > creds.json\n{"api_key": "${S1}", "region": "us-east1"}\nEOF`, secrets: [S1], keep: ['> creds.json', '"region": "us-east1"'], why: 'Item 9: JSON in a heredoc whose delimiter is bare.' },
  { id: 'json-provider-answer', command: `{"user":"ada","password":"${WORDS}"}`, secrets: [WORDS], keep: ['"user":"ada"'], why: 'Item 9: "or as a provider\'s plain answer". Services passes answers through `mask()`.' },
  { id: 'json-pretty-answer', command: `{\n  "client_id": "web-app",\n  "client_secret": "${WORDS}"\n}`, secrets: [WORDS], keep: ['"client_id": "web-app"'], why: 'Item 9: a provider\'s answer as most CLIs print it, over several lines.' },
  { id: 'json-list-under-name', command: `{"passwords": ["${WORDS}", "${WORDS2}"], "page": 2}`, secrets: [WORDS, WORDS2], keep: ['"page": 2'], why: 'Item 9: "a list under such a name, `"passwords": ["…"]`: cover all of it".' },
  { id: 'json-escaped-quote-in-double', command: `curl -d "{\\"password\\":\\"${W1} \\\\\\"${W2}\\"}" https://api.example.com`, secrets: [W1, W2], keep: ['https://api.example.com'], why: 'Item 9: "an escaped quote in a value inside double quotes, `"{\\"password\\":\\"a \\\\\\"b\\"}"`". The shell gives `{"password":"a \\"b"}`, and the value runs past `\\"`.' },
  { id: 'ruby-hash-rocket', command: `ruby -e 'Api.login(:user => "ada", :password => "${WORDS}")'`, secrets: [WORDS], keep: ['ruby -e', ':user => "ada"'], why: 'Item 9: "`:password => "…"` (Ruby)".' },
  { id: 'yq-assignment', command: `yq -i '.db.password = "${WORDS}"' config.yml`, secrets: [WORDS], keep: [' config.yml'], why: 'Item 9: "`.password = "…"` (yq, jq)".' },
  { id: 'jq-assignment', command: `jq '.auth.token = "${S1}"' in.json > out.json`, secrets: [S1], keep: ['> out.json'], why: 'Item 9: the jq form, under another secret name.' },
  { id: 'sed-password', command: `sed -i '' 's/password: .*/password: ${WORDS}/' config.yml`, secrets: [WORDS], keep: [' config.yml'], why: "Item 9: \"`sed 's/password: .*/password: …/'`\". The first `password: ` is followed by a pattern, the second by the secret." },
  { id: 'yaml-heredoc', command: `kubectl apply -f - <<'EOF'\napiVersion: v1\nkind: Secret\nstringData:\n  password: ${WORDS}\nEOF`, secrets: [WORDS], keep: ['kubectl apply -f -', 'kind: Secret'], why: 'Items 1 and 9 together: a secret name, a sign and a value in a heredoc. A Kubernetes Secret written as most people write it.' },

  // ── secrets by shape (hooks/shared/secrets.ts, TOKEN_SHAPES) ──
  { id: 'shape-ghp', command: `gh auth login --with-token <<< ${GHP}`, secrets: seen(GHP), keep: ['gh auth login --with-token <<<'], why: 'Finding 1: "known token prefixes (`ghp_`, `gho_`, `sk-`, `xox`, `AKIA` and the like)". Brief: every shape in `coverTokens`.' },
  { id: 'shape-gho', command: `echo ${GHO} | gh auth login --with-token`, secrets: seen(GHO), keep: ['| gh auth login --with-token'], why: 'Finding 1: `gho_`.' },
  { id: 'shape-ghu', command: `echo ${GHU}`, secrets: seen(GHU), keep: ['echo '], why: 'secrets.ts: `gh[pousr]_`.' },
  { id: 'shape-ghs', command: `GH_ENTERPRISE=1 tool ${GHS}`, secrets: seen(GHS), keep: ['tool '], why: 'secrets.ts: `gh[pousr]_`, as an argument.' },
  { id: 'shape-ghr', command: `tool refresh ${GHR}`, secrets: seen(GHR), keep: ['tool refresh'], why: 'secrets.ts: `gh[pousr]_`.' },
  { id: 'shape-github-pat', command: `echo ${GH_PAT} > /dev/null`, secrets: seen(GH_PAT), keep: ['> /dev/null'], why: 'secrets.ts: `github_pat_`.' },
  { id: 'shape-glpat', command: `glab auth login --token ${GLPAT}`, secrets: seen(GLPAT), keep: ['glab auth login --token'], why: 'secrets.ts: GitLab `glpat-`.' },
  { id: 'shape-anthropic', command: `tool --model x ${SK_ANT}`, secrets: seen(SK_ANT), keep: ['tool --model x'], why: 'secrets.ts: `sk-ant-`.' },
  { id: 'shape-sk-proj', command: `echo ${SK_PROJ}`, secrets: seen(SK_PROJ), keep: ['echo '], why: 'Finding 1: `sk-`; secrets.ts asks for a digit.' },
  { id: 'shape-stripe-live', command: `stripe customers list --api-key=${SK_LIVE}`, secrets: seen(SK_LIVE), keep: ['stripe customers list'], why: 'secrets.ts: Stripe `sk_live_`.' },
  { id: 'shape-stripe-restricted', command: `echo ${RK_LIVE}`, secrets: seen(RK_LIVE), keep: ['echo '], why: 'secrets.ts: Stripe `rk_live_`.' },
  { id: 'shape-stripe-test', command: `firebase functions:config:set stripe.secret="${SK_TEST}"`, secrets: seen(SK_TEST), keep: ['firebase functions:config:set'], why: 'secrets.ts: Stripe test keys are secrets too.' },
  { id: 'shape-webhook-secret', command: `echo ${WHSEC}`, secrets: seen(WHSEC), keep: ['echo '], why: 'secrets.ts: `whsec_`.' },
  { id: 'shape-slack-bot', command: `curl -d token=x ${XOXB}`, secrets: seen(XOXB), keep: ['curl -d'], why: 'Finding 1: `xox`.' },
  { id: 'shape-slack-user', command: `echo ${XOXP}`, secrets: seen(XOXP), keep: ['echo '], why: 'Finding 1: `xox`.' },
  { id: 'shape-slack-app', command: `echo ${XAPP}`, secrets: seen(XAPP), keep: ['echo '], why: 'secrets.ts: `xapp-`.' },
  { id: 'shape-slack-webhook', command: `curl -X POST -d '{"text":"hi"}' ${SLACK_HOOK}`, secrets: seen(SLACK_HOOK.slice(SLACK_HOOK.lastIndexOf('/') + 1)), keep: [`curl -X POST -d '{"text":"hi"}'`], why: 'secrets.ts: a Slack webhook URL is itself the secret.' },
  { id: 'shape-akia', command: `aws configure set aws_access_key_id ${AKIA}`, secrets: seen(AKIA), keep: ['aws configure set aws_access_key_id'], why: 'Finding 1: `AKIA`.' },
  { id: 'shape-asia', command: `echo ${ASIA}`, secrets: seen(ASIA), keep: ['echo '], why: 'secrets.ts: `ASIA`, a temporary key.' },
  { id: 'shape-google-access', command: `curl -H "x-goog-user-project: p" https://storage.googleapis.com/b?t=${YA29}`, secrets: seen(YA29), keep: ['https://storage.googleapis.com/b'], why: 'secrets.ts: `ya29.`.' },
  { id: 'shape-google-client-secret', command: `echo ${GOCSPX}`, secrets: seen(GOCSPX), keep: ['echo '], why: 'secrets.ts: `GOCSPX-`.' },
  { id: 'shape-google-refresh', command: `echo ${GOOGLE_REFRESH}`, secrets: seen(GOOGLE_REFRESH), keep: ['echo '], why: 'secrets.ts: `1//0`.' },
  { id: 'shape-npm-in-npmrc', command: `npm config set //registry.npmjs.org/:_authToken=${NPM}`, secrets: seen(NPM), keep: ['npm config set //registry.npmjs.org/:_authToken'], why: 'secrets.ts: `npm_`, in the place npm keeps it.' },
  { id: 'shape-pypi', command: `uv publish --token ${PYPI}`, secrets: seen(PYPI), keep: ['uv publish --token'], why: 'secrets.ts: `pypi-`.' },
  { id: 'shape-hugging-face', command: `huggingface-cli login --token ${HF}`, secrets: seen(HF), keep: ['huggingface-cli login --token'], why: 'secrets.ts: `hf_`.' },
  { id: 'shape-groq', command: `echo ${GSK}`, secrets: seen(GSK), keep: ['echo '], why: 'secrets.ts: `gsk_`.' },
  { id: 'shape-sendgrid', command: `echo ${SENDGRID}`, secrets: seen(SENDGRID), keep: ['echo '], why: 'secrets.ts: `SG.`.' },
  { id: 'shape-pinecone', command: `echo ${PCSK}`, secrets: seen(PCSK), keep: ['echo '], why: 'secrets.ts: `pcsk_`.' },
  { id: 'shape-neon', command: `psql -h ep-x.neon.tech -U app ${NPG}`, secrets: seen(NPG), keep: ['psql -h ep-x.neon.tech -U app'], why: 'secrets.ts: `npg_`.' },
  { id: 'shape-supabase-pat', command: `echo ${SBP}`, secrets: seen(SBP), keep: ['echo '], why: 'secrets.ts: `sbp_`.' },
  { id: 'shape-supabase-secret', command: `echo ${SB_SECRET}`, secrets: seen(SB_SECRET), keep: ['echo '], why: 'secrets.ts: `sb_secret_`.' },
  { id: 'shape-vercel', command: `vercel deploy --prod -t ${VERCEL}`, secrets: seen(VERCEL), keep: ['vercel deploy --prod -t'], why: 'secrets.ts: Vercel `vc?_`.' },
  { id: 'shape-jwt', command: `echo ${JWT} | jq -R 'split(".")'`, secrets: seen(JWT), keep: [`| jq -R 'split(".")'`], why: 'secrets.ts: a JSON web token.' },
  { id: 'shape-after-colon', command: `curl -H x-token:${GHP} https://api.example.com`, secrets: seen(GHP), keep: ['https://api.example.com'], why: 'A shape right after a `:` with no space.' },
  { id: 'shape-private-key', command: `echo "${PEM}" > k.pem`, secrets: seen(PEM.slice(PEM.indexOf('\n') + 1, PEM.lastIndexOf('\n'))), keep: ['> k.pem'], why: 'secrets.ts: a private key block.' },
  { id: 'shape-private-key-cut', command: `echo "${PEM.slice(0, 70)}`, secrets: [PEM.slice(35, 70)], keep: ['echo "'], why: 'secrets.ts: "A key block runs to its END line, or to the end of a text cut short."' },
  { id: 'shape-firebase-web-key', command: `echo ${AIZA}`, secrets: [], keep: ['echo '], why: "secrets.ts leaves `AIza…` out on purpose: a Firebase web API key is public by design, so no shape asks for it. But the band brief's second net may cover it on screen (\"covering a hash too many costs little\"), so either answer is right. Corrected: the whole command was kept, which would call a right second net a fault." },
  { id: 'shape-missing-digitalocean', command: `doctl auth init -t ${DOP}`, secrets: seen(DOP), keep: ['doctl auth init -t'], why: "Not in TOKEN_SHAPES: a DigitalOcean token (`dop_v1_`), to report. Band brief, the second net: \"a run of twelve characters or more that mixes digits with letters the way no word, path, version, date or identifier does is covered wherever it stands, whatever is before it.\" Corrected: was debatable, and its body was one seed repeated." },
  { id: 'shape-missing-shopify', command: `echo ${SHPAT}`, secrets: seen(SHPAT), keep: ['echo '], why: "Not in TOKEN_SHAPES: a Shopify admin token (`shpat_`), to report. Band brief, the second net: \"a run of twelve characters or more that mixes digits with letters the way no word, path, version, date or identifier does is covered wherever it stands, whatever is before it.\" Corrected: was debatable." },
  { id: 'shape-missing-linear', command: `echo ${LIN}`, secrets: seen(LIN), keep: ['echo '], why: "Not in TOKEN_SHAPES: a Linear API key (`lin_api_`), to report. Band brief, the second net: \"a run of twelve characters or more that mixes digits with letters the way no word, path, version, date or identifier does is covered wherever it stands, whatever is before it.\" Corrected: was debatable." },
  { id: 'shape-missing-grafana', command: `echo ${GLSA}`, secrets: seen(GLSA), keep: ['echo '], why: "Not in TOKEN_SHAPES: a Grafana service account token (`glsa_`), to report. Band brief, the second net: \"a run of twelve characters or more that mixes digits with letters the way no word, path, version, date or identifier does is covered wherever it stands, whatever is before it.\" Corrected: was debatable." },

  // ── the second net: secrets known by their look alone ──
  // Band brief: "a run of twelve characters or more that mixes digits with letters the way no word,
  // path, version, date or identifier does is covered wherever it stands, whatever is before it."
  { id: 'net-bare-argument', command: `deploy-cli login ${R24}`, secrets: seen(R24), keep: ['deploy-cli login'], why: 'The second net: no name, flag or shape before it.' },
  { id: 'net-plain-flag', command: `./configure --with-seed=${R32} --prefix=/usr/local`, secrets: seen(R32), keep: ['./configure --with-seed', '--prefix=/usr/local'], why: 'The second net, after a flag that names nothing secret.' },
  { id: 'net-plain-json-name', command: `curl -d '{"value":"${R32}"}' https://api.example.com/v1/set`, secrets: seen(R32), keep: ['https://api.example.com/v1/set'], why: 'The second net, under a JSON name that says nothing.' },
  { id: 'net-plain-header', command: `curl -H "X-Request-Sig:${R32}" https://api.example.com`, secrets: seen(R32), keep: ['https://api.example.com'], why: 'The second net, after a header whose name is not on any list.' },
  { id: 'net-hex-not-behind-git', command: `./verify.sh ${R40H} release.tar.gz`, secrets: seen(R40H), keep: ['./verify.sh', 'release.tar.gz'], why: 'The second net. Forty hex characters, but not behind `git`: the brief keeps commit ids there only.' },
  { id: 'net-url-path', command: `curl -X POST https://api.example.com/hooks/${R32}/run`, secrets: seen(R32), keep: ['https://api.example.com/hooks/', '/run'], why: 'The second net "wherever it stands": a token in a URL\'s path, as webhook URLs carry them. Unlike a UUID, nothing about it is a path\'s.' },
  { id: 'net-after-git-as-value', command: `git -c http.extraheader="X-Token: ${R32}" fetch origin`, secrets: seen(R32), keep: ['fetch origin'], why: 'The second net behind `git`, but as a header value and not a commit id.' },
  { id: 'net-two-runs', command: `printf '%s:%s' ${R24} ${R32} | base64`, secrets: [...seen(R24), ...seen(R32)], keep: ['| base64'], why: 'The second net, twice in one command.' },

  // ── several in one command ──
  { id: 'several-kinds', command: `curl -u ada:${S1} -H "X-Api-Key: ${S2}" "https://h.example.com/x?token=${S3}&page=2" -d '{"password":"${S4}"}'`, secrets: [S1, S2, S3, S4], keep: ['curl -u', 'h.example.com/x', 'page=2'], why: 'Several forms in one command: each one masked, none hiding the next.' },
  { id: 'several-env-token-url', command: `GITHUB_TOKEN=${GHP} gh release create v1 --notes "x" && git push ${userinfo('https', 'ada', S2, 'github.com/o/r.git')}`, secrets: [...seen(GHP), S2], keep: ['gh release create v1 --notes "x" && git push', 'github.com/o/r.git'], why: 'An assignment, a shape and a URL in one line.' },
  { id: 'several-same-twice', command: `TOKEN=${S1} ./a.sh --token ${S1}`, secrets: [S1], keep: ['./a.sh'], why: 'The same secret twice is masked twice.' },
  { id: 'several-compose', command: `docker run -e DB_PASSWORD=${S1} -e REDIS_URL=${userinfo('redis', '', S2, 'cache:6379')} -e STRIPE_KEY=${SK_LIVE} -p 3000:3000 app`, secrets: [S1, S2, ...seen(SK_LIVE)], keep: ['docker run -e DB_PASSWORD'], why: 'Three `-e` values of three kinds.' },
  { id: 'several-open-forms', command: `curl -su ada:${S1} -b 'session=${S2}' -H 'X-Api-Key: '${S3} https://api.example.com/v1`, secrets: [S1, S2, S3], keep: ['https://api.example.com/v1'], why: 'Band brief, still open 2 and 4, three in one command: joined flags, a cookie, a value after its quote.' },
  { id: 'several-net-and-name', command: `API_KEY=${WORDS} deploy-cli push --sig ${R24} && echo ok`, secrets: [WORDS, ...seen(R24)], keep: ['deploy-cli push --sig', '&& echo ok'], why: 'A word password known by its name and a token known by its look, in one line.' },

  // ── mask first, then shorten ──
  { id: 'cut-token-at-edge', command: 'echo ' + 'x'.repeat(30) + ' ' + GHP, cut: 48, secrets: [GHP.slice(0, 12)], keep: ['echo'], why: 'Brief: "Order matters where text is cut: mask first, then shorten. A token cut in half no longer has its shape." toolSummary cuts at 48.' },
  { id: 'cut-url-password', command: `git clone ${userinfo('https', 'ada', S1 + S2, 'github.com/o/r.git')}`, cut: 28, secrets: [S1.slice(0, 5)], keep: ['git clone'], why: 'Cut before masking, the URL loses its `@` and the start of the password shows.' },
  { id: 'cut-assignment-quote', command: `API_KEY="${W1} ${W2}" npm start`, cut: 14, secrets: [W1.slice(0, 4)], keep: ['API_KEY'], why: 'Mask first, then shorten.' },
  { id: 'cut-bearer', command: `curl -H "Authorization: Bearer ${S1}" https://x.example.com`, cut: 36, secrets: [S1.slice(0, 4)], keep: ['curl -H'], why: 'Mask first, then shorten.' },
  { id: 'cut-net-run', command: 'echo ' + 'x'.repeat(30) + ' ' + R24, cut: 48, secrets: [R24.slice(0, 8)], keep: ['echo'], why: 'Mask first, then shorten: cut first, the run may fall under twelve characters and slip past the second net.' },
  { id: 'cut-open-quote-p', command: `mysql -u root -p'${W1} ${W2}' app`, cut: 20, secrets: [W1.slice(0, 4)], keep: ['mysql'], why: 'Mask first, then shorten: a value cut short keeps its quote open.' },

  // ── 100,000 characters: linear time ──
  { id: 'long-token-value', command: '--token ' + 'a'.repeat(100_000), secrets: ['a'.repeat(64)], keep: ['--token'], isLong: true, why: 'Brief: "run in linear time (try 100,000 characters of the worst input you can think of)".' },
  { id: 'long-escaped-quotes', command: 'API_KEY="' + `${S1}\\"`.repeat(8_000), secrets: [S1], keep: ['API_KEY'], isLong: true, why: 'Brief: linear time; an open quote full of escaped quotes.' },
  { id: 'long-many-at', command: 'curl https://ada:' + '@'.repeat(100_000) + 'host.example.com/x', secrets: [], keep: ['host.example.com/x'], isLong: true, why: 'Brief: the last `@` before the path, found without going back over the text for each `@`.' },
  { id: 'long-many-colons', command: 'curl https://' + 'a:'.repeat(50_000) + 'b@host.example.com/', secrets: ['a:a:a:a:'], keep: ['host.example.com/'], isLong: true, why: 'Brief: linear time; a user part of colons.' },
  { id: 'long-no-at', command: 'curl https://' + 'a:'.repeat(50_000), secrets: [], keep: [], isLong: true, why: 'No `@`: nothing to mask, but the search for one must not go quadratic.' },
  { id: 'long-assignments', command: 'A='.repeat(50_000) + ' ls', secrets: [], keep: [' ls'], isLong: true, why: 'Brief: linear time; one name, a value of `=`.' },
  { id: 'long-headers', command: '-H "Authorization: Bearer '.repeat(4_000), secrets: [], keep: [], isLong: true, why: 'Brief: linear time; headers that never close.' },
  { id: 'long-substitutions', command: '$('.repeat(50_000) + 'x', secrets: [], keep: [], isLong: true, why: 'Brief: linear time; substitutions that never close.' },
  { id: 'long-single-quotes', command: "'".repeat(100_000), secrets: [], keep: [], isLong: true, why: 'Brief: linear time.' },
  { id: 'long-double-quotes', command: '"'.repeat(100_000), secrets: [], keep: [], isLong: true, why: 'Brief: linear time.' },
  { id: 'long-backslashes', command: '\\'.repeat(100_000), secrets: [], keep: [], isLong: true, why: 'Brief: linear time.' },
  { id: 'long-many-secrets', command: Array.from({ length: 8_000 }, (_, i) => `--token ${S1}${i}`).join(' '), secrets: [S1], keep: ['--token'], isLong: true, why: 'Brief: linear time; eight thousand values to mask.' },
  { id: 'long-plain', command: 'x'.repeat(100_000), secrets: [], keep: ['x'.repeat(100_000)], isLong: true, why: 'Brief: linear time; nothing to mask, so nothing changes.' },
  { id: 'long-url-no-credentials', command: 'https://' + 'a'.repeat(100_000), secrets: [], keep: ['https://' + 'a'.repeat(100_000)], isLong: true, why: 'Brief: linear time; a URL with no user part stays as it is.' },
  { id: 'long-bearer-words', command: 'Bearer '.repeat(15_000), secrets: [], keep: [], isLong: true, why: 'Brief: linear time.' },
  { id: 'long-token-prefix', command: j('gh', 'p_') + 'a'.repeat(100_000), secrets: ['a'.repeat(64)], keep: [], isLong: true, why: 'Brief: linear time; one shape as long as the input.' },
  { id: 'long-token-pieces', command: (j('ey', 'J') + 'a'.repeat(8) + '.').repeat(9_000), secrets: [], keep: [], isLong: true, why: 'Brief: linear time; pieces of a JSON web token, over and over.' },
  { id: 'long-query', command: 'curl "https://x.example.com/?' + 'token=&'.repeat(15_000) + '"', secrets: [], keep: ['https://x.example.com/'], isLong: true, why: 'Brief: linear time; empty secret query values.' },
  { id: 'long-spaces-then-secret', command: ' '.repeat(100_000) + `API_KEY=${S1}`, secrets: [S1], keep: ['API_KEY'], isLong: true, why: 'Brief: linear time; the secret at the very end.' },
  { id: 'long-dashes', command: '-'.repeat(100_000), secrets: [], keep: [], isLong: true, why: 'Brief: linear time; flag rule on dashes.' },
  { id: 'long-equals', command: '='.repeat(100_000), secrets: [], keep: [], isLong: true, why: 'Brief: linear time.' },
  { id: 'long-password-flags', command: '--password '.repeat(9_999) + S1, secrets: [S1], keep: [], isLong: true, why: "Brief: linear time; flags that take each other as values, a secret at the end. An odd number of flags, so the last one takes the secret whether a flag may be a value (`flag-token-then-flag`) or not. Corrected: with an even number, a rule that pairs each flag with the next word leaves the secret as a word of its own, and whether that is a leak was open." },  { id: 'long-mixed-run', command: R100K, secrets: [R100K.slice(50_000, 50_032)], keep: [], isLong: true, why: 'The second net, in linear time: one run of 100,000 that mixes digits with letters, and looks random all along.' },
  { id: 'long-near-runs', command: 'a1b2c3d4e5f '.repeat(9_000), secrets: [], keep: ['a1b2c3d4e5f a1b2c3d4e5f a1b2c3d4e5f'], isLong: true, why: 'The second net counts runs of twelve or more: these are eleven, so nothing is covered, and finding that must not go back over each.' },
  { id: 'long-json-heredoc', command: "cat <<'E'\n" + `{"password":"${WORDS}"}\n`.repeat(4_000) + 'E', secrets: [WORDS], keep: [], isLong: true, why: 'Band brief, item 9, in linear time: four thousand lines of JSON in a heredoc.' },
  { id: 'long-password-spaces', command: 'password = '.repeat(9_999) + WORDS, secrets: [WORDS], keep: [], isLong: true, why: 'Band brief, still open 1, in linear time. An odd number of names, as in `long-password-flags`.' },
  { id: 'long-sudo-chain', command: 'sudo '.repeat(20_000) + `sshpass -p ${S1} ssh h`, secrets: [S1], keep: ['ssh h'], isLong: true, why: 'Band brief, still open 3, in linear time: the program behind twenty thousand others.' },
  { id: 'long-joined-quote-flags', command: "mysql -p'".repeat(10_000), secrets: [], keep: [], isLong: true, why: 'Band brief, still open 2, in linear time: quoted values joined to flags that never close.' },
  { id: 'long-powershell-assignments', command: '$env:a=x '.repeat(11_000), secrets: [], keep: [], isLong: true, why: 'Band brief, item 11: "`$env:a=x` in a row takes 78, 298 and 1,108 ms at 10,000, 20,000 and 40,000 characters": the square. About 100,000 here.' },
  { id: 'long-powershell-joined', command: '$env:a=x'.repeat(12_500), secrets: [], keep: [], isLong: true, why: 'Band brief, item 11, the same with nothing between: each match may scan to the next blank, and there is none.' },
  { id: 'long-u-flags', command: '-u a '.repeat(20_000), secrets: [], keep: [], isLong: true, why: 'Band brief, item 11: "`-u a ` in a row 3, 14 and 50 ms", the square, from a search for a colon to the end of the command.' },
  { id: 'long-u-flags-then-colon', command: 'curl ' + '-u a '.repeat(20_000) + `-u ada:${S1} https://h.example.com`, secrets: [S1], keep: [' https://h.example.com'], isLong: true, why: 'Band brief, item 11, with the colon at the very end, and a secret after it: curl takes the last `-u` it is given.' },

]
