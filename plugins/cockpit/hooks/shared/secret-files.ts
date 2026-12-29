// Which files hold secrets, told by their path alone. One list for every tab
// that shows, names or copies files, since such a tab has to decide before it
// opens anything. A lock on an ordinary file costs a preview; a missing one
// puts a key on the screen, in a snapshot or in Claude's prompt. So a data
// file whose name says credentials is locked, and source code, documents and
// examples that only talk about them stay open.

// Two names the person's own settings never let Claude read, not even as an example.
const NEVER = /^credentials\.json$|^service-account.*\.json$/

// An example shows which names are needed, never the values. A store that is all
// or nothing, `old.sample.kdbx`, has no such thing.
const EXAMPLE = /\.(example|sample|template|tmpl|dist)(\.(?!(kdbx?|psafe3|1pux|keyring|keychain|tfstate|tfplan|ovpn|nmconnection|mobileconfig|rdp|publishsettings|har|session|token|crt|cer|der)$)[a-z0-9]+)?$/

// Prose, styles and pictures are open wherever they lie.
const PAGE = /\.(md|mdx|rst|adoc|po|html?|css|scss|sass|less|styl|png|jpe?g|gif|webp|svg|ico)$/

// So is source code: `secrets.ts` is a module. Only among a person's settings
// is it one of them, and `~/.gradle/init.gradle` holds a password.
const CODE =
  /\.(ts|tsx|mts|cts|gts|js|jsx|mjs|cjs|gjs|coffee|vue|svelte|astro|py|pyi|rb|php|pl|pm|lua|go|rs|java|kt|kts|groovy|gradle|scala|clj|cs|fs|vb|swift|m|mm|dart|c|h|cc|cpp|hpp|s|asm|zig|nix|hs|ml|erl|ex|exs|jl|r|sol|sql|tf|hcl|cue|rego|proto|graphql|cmake|patch|diff|hbs|haml|erb|ejs|pug|twig|liquid|j2|snap)$/

// Code all the same, but where a framework, a site, a board's sketch or an app
// keeps its passwords. In half a million public file names there is no
// `secrets.py`, `.php` or `.swift` at all, and forty `secret.go` and `secrets.ts`, all modules.
const CODE_WITH_LOGINS =
  /(^|\/)((wp-config|localsettings|config\.inc|app\/etc\/env|sites\/[^/]+\/settings(\.local)?)\.php|(local_settings|settings_local|instance\/config)\.py|\.chef\/(knife|config)\.rb|([^/]*[-_])?secret_token\.rb|[^/]+\.secret\.exs|secrets\.(py|php|swift|lua)|(([^/]*[-_])?secrets|wifi[-_]?(credentials|passwords?))\.(h|hpp|ino))$/

// Tools' own files, by their whole name.
const NAMES = new Set([
  // logins on the command line
  '.netrc', '_netrc', '.authinfo', '.npmrc', '.yarnrc.yml', '.pypirc', 'pip.conf', '.pgpass', 'pgpass.conf', '.pg_service.conf', 'pg_service.conf', '.my.cnf', '.mylogin.cnf', '.htpasswd',
  '.dockercfg', '.s3cfg', '.boto', '.passwd-s3fs', '.databrickscfg', '.vault-token', '.terraformrc', 'terraform.rc', 'rclone.conf', 'kaggle.json', 'cookies.txt',
  '.sentryclirc', 'sentry.properties', '.clasprc.json', 'ngrok.yml', 'ngrok.yaml', 'cloudflare.ini', 'clouds.yaml', 'clouds.yml', '.edgerc', '.cdsapirc', '.modal.toml',
  '.renviron', '.rbenv-vars', '.smbcredentials', '.claude.json', 'claude_desktop_config.json', '.mcp.json', 'mcp.json', '.msmtprc', '.fetchmailrc', '.mbsyncrc', '.offlineimaprc', '.muttrc',
  // Google's sign-in samples and Firebase's command line keep a refresh token in these, and a service account's key gets a short name
  'key.json', 'keyfile.json', 'sa.json', 'token.json', 'token.pickle', 'authorized_user.json', 'firebase-tools.json', '.runtimeconfig.json',
  // servers, databases, and the programs that connect to them
  'tomcat-users.xml', 'airflow.cfg', 'profiles.yml', 'k3s.yaml', 'admin.conf', 'super-admin.conf', 'local.settings.json', 'config_variables.yml', 'wpa_supplicant.conf', 'pgadmin4.db', 'robomongo.json', '.dbeaver-data-sources.xml',
  'datasources.local.xml', 'favorites.plist', 'sftp-config.json', '.ftpconfig', '.ftppass', 'webservers.xml', 'sitemanager.xml', 'recentservers.xml', 'filezilla.xml', 'winscp.ini',
  // signing, wallets, a browser's key
  'key.properties', 'keystore.properties', 'signing.properties', 'wallet.dat', 'cwallet.sso', 'key3.db', 'key4.db',
])

// Keys by their ending, which says more than the middle of a name: `server.dist.pem` is no example.
const KEY = /\.(pem|key|private|p8|pk8|p12|pfx|jks|jceks|bks|keystore|ppk|snk|jwk|keytab|gpg|pgp|asc|agekey)$|^keys?\.txt$/

type Rule = readonly [shape: RegExp, looksLike: string]

// The rest by the shape of the name. A name is judged as `plainName()` gives it.
// These shapes name one kind of file and nothing else.
const SHAPES: readonly Rule[] = [
  // `web.env`, `prod.env.local`, `env.production`; `.env` and its kin come first, in secretFile()
  [/\.env([._-][^/]*)?$/, 'an .env file'],
  [/^env\.(local|prod|production|staging|dev|development|test)(\.local)?$/, 'an .env file'],
  [/^\.dev\.vars(\..+)?$/, 'an .env file'],
  // where mise keeps what is for this computer alone
  [/^\.?mise\.([a-z0-9_-]+\.)?local\.toml$/, 'a credentials file'],
  // made to be shown, but some tools write the key into the same file
  [/\.(crt|cer|der)$/, 'a certificate'],
  [/\.(kdbx?|psafe3|1pux|opvault|agilekeychain|keyring|keychain|keychain-db)$/, 'a password store'],
  [/^(bitwarden|lastpass|dashlane|1password|keepass|nordpass|proton[-_ ]?pass|enpass|roboform)([-_. ].*)?\.(csv|json|xml|txt|zip|1pif)$/, "a password manager's export"],
  // a saved connection, a browser's recorded traffic, a signed-in session
  [/\.(ovpn|nmconnection|mobileconfig|rdp|publishsettings|har|session|token)$|\.postman_(environment|globals)\.json$|^wg[-_a-z0-9]*\.conf$|^krb5cc_/, 'a file with a login in it'],
  [/^(.*[-_. ])?(id_(rsa|dsa|ecdsa|ed25519)|ssh_host_[a-z0-9]+_key)([._-](?!.*pub$).*)?$|^(.*[-_. ])?key[-_]?pair\.(json|txt)$/, 'a private key'],
  // service accounts and sign-in clients, under all the names they're downloaded with
  [/(service|svc)[-_ ]?(account|acct).*\.json$|(gcp|gcloud|google|firebase)[-_ ]?sa([-_. ].*)?\.json$|adminsdk.*\.json$|^client[-_]?secrets?.*\.json$/, 'a credentials file'],
  [/^(.*[-_. ])?(sa|gcp|gcloud|google|firebase|service|admin)[-_ ]?keys?\.json$|^(?![0-9a-f]{8}-)[a-z][a-z0-9-]*-[0-9a-f]{12}\.json$/, 'a credentials file'],
  [/^(.*[-_. ])?(access[-_]?keys?|rootkey)\.csv$|^(.*[-_.])?openrc(\.sh)?$/, 'a credentials file'],
  [/^\.?([a-z0-9_. -]*[-_. ])?kubeconfig(\.ya?ml)?$/, 'a credentials file'],
  [/\.tfstate(\..+)?$|\.tfvars(\.json)?$|\.tfplan$/, 'a Terraform state, plan or variables file'],
  [/^\.[a-z_]*history$/, "a shell's history"],
]

// Everyday words, which a page or a script uses as well.
const WORDS: readonly Rule[] = [
  // `secrets.yaml`, `.secret.local`, `k8s-secrets.prod.json`, `appsecrets.json`; not `secret-scan.yml`
  [/^(.*[-_. ])?(app|client|db|local|prod|my)?secrets?([-_.](local|prod|production|staging|dev|development|test|default|private|master|backup|dec))*(\.(json5?|ya?ml|toml|ini|conf|cfg|properties|xml|csv|txt|sh|bash|zsh|fish|ps1|psd1|bat|cmd|enc|zip|tar|gz|tgz|7z))*$/, 'a secrets file'],
  [/^(.*[-_. ])?(passwords?|passwd)(\.(txt|csv|json|ya?ml|xlsx?|numbers|docx?|pdf|zip))?$|^\.?vault[-_]?pass(\.txt)?$/, 'a passwords file'],
  [/^\.?([a-z0-9_. -]*[-_. ])?(credentials?|creds?)([-_. ].*)?$/, 'a credentials file'],
  // the codes that stand in for a phone, and the words that open a wallet
  [/^(.*[-_ ])?(recovery|backup|scratch|2fa|mfa)[-_ ]?codes?([-_. ].*)?$/, 'a list of recovery codes'],
  [/^(.*[-_. ])?(mnemonic|(seed|recovery|secret)[-_ ]?phrase)(\.(txt|json|csv|pdf))?$|^utc--.+--[0-9a-f]{40}(\.json)?$/, "a wallet's key"],
  // `token`, `.api_key`, `openai-api-keys.txt`: a name that says nothing else, not `tokens.json`
  [/^\.?([a-z0-9]+[-_])*(access|auth|api|refresh|bearer|secrets?|private|deploy|ssh|signing|encryption|master|unseal|webhook|jwt)[-_]?(token|key)s?(\.(txt|json|ya?ml|csv))?$|^\.?([a-z0-9]+[-_])*pat(\.txt)?$|^\.?token(\.txt)?$/, 'a credentials file'],
]
const ALL = [...SHAPES, ...WORDS]

// A page's words in another language, `locales/de/password.json`, with nothing between
// the two folders and no `lang/db/`, which speaks none; a script or
// a playbook that does something with secrets, `rotate-secrets.sh`; and a
// Kubernetes object that only stands for one, `external-secret.yaml`, but not
// the key that opens them all, `sealed-secrets-key.yaml`.
const TRANSLATION = /(^|\/)(locales?|i18n|l10n|lang|translations?)\/(?!(ci|db|qa|ui|vm)[-_/])[a-z]{2}([-_](hans|hant|latn|cyrl|arab|[a-z]{2}|[0-9]{3}))*\/(.*\/)?[^/]+\.(json|ya?ml|properties)$/
const ABOUT_THEM = /^(rotate|scan|detect|check|audit|verify|validate|fetch|get|list|sync|generate|encrypt|decrypt|mask|hash|reset|forgot|change|delete|remove)[-_ ].*\.(sh|bash|zsh|fish|ps1|bat|cmd|ya?ml)$|^(external|sealed)[-_ ]?secrets?(?!.*(key|token|cred|password|private|master|backup))([-_.].*)?\.ya?ml$/

// Folders a tool keeps its credentials in, whatever the files are called.
const FOLDERS = new Set(['.ssh', '.gnupg', '.aws', '.azure', '.gcp', '.gcloud', '.kube', '.oci', '.snowsql', '.snowflake', '.password-store', '.envs'])
const CONFIG_FOLDERS = new Set(['gcloud', 'gh', 'glab-cli', 'github-copilot', 'configstore', 'op', 'doctl', 'hcloud', 'stripe', 'containers', 'openstack', 'argocd', 'turso', 'gspread', 'sops', 'solana', 'borg'])

// GitHub's workflows and actions name the secrets they use and hold none: `deploy-secrets.yml`.
const WORKFLOW = /^\.github\/(workflows\/[^/]+|actions\/(.*\/)?action)\.ya?ml$/

// What a package called `secrets` has beside its code.
const OF_A_PACKAGE = /^(package(-lock)?\.json|tsconfig[^/]*\.json|go\.(mod|sum)|cargo\.toml|pyproject\.toml|makefile|dockerfile|license|readme|owners|\.git(ignore|keep|attributes))$/

// One file in a folder that also holds ordinary ones.
const PLACES = new RegExp(
  `(^|/)(${[
    '\\.docker/(config\\.json|\\.token_seed)', '\\.gradle/gradle\\.properties', '\\.m2/settings(-security)?\\.xml', '\\.config/hub', 'library/keychains/.*',
    '\\.vscode/sftp\\.json', '\\.claude/settings\\.local\\.json', '\\.?mise/config(\\.[^/]+)?\\.local\\.toml', '\\.dvc/config\\.local',
    // a remote's address may have a token in it
    '\\.git/(.*/)?config(\\.worktree)?', '\\.wrangler/config/[^/]+\\.toml', '\\.fly/config\\.yml', '\\.(railway|netlify)/config\\.json',
    '(group|host)_vars/(.*/)?vault(\\.ya?ml)?', 'app/config/parameters\\.ya?ml',
    // Figaro's, or Spring's beside the program; a Spring project's own is in `resources/`
    '(?<!resources/)config/application\\.ya?ml',
    'etc/g?shadow-?', 'kubernetes/(kubelet|scheduler|controller-manager)\\.conf', 'gitlab-runner/config\\.toml', 'wireguard/[^/]+\\.conf', '_lima/_config/user',
    'aerc/accounts\\.conf', '\\.purple/accounts\\.xml', '\\.irssi/config', '\\.?weechat/sec\\.conf',
  ].join('|')})$`,
)

// Someone's home folder, as a path starts, and a program's own folder in it.
// Where a path climbs out of a project that nobody named, it may be one too.
const HOME = /^(~|(\.\.\/)*\.\.|(\/system\/volumes\/data)?(\/users|(\/(var|usr|export))?\/home)\/[^/]+|\/(private\/)?(var\/)?root)\//
const PROGRAM = /^((\.config|\.local\/[^/]+|library\/[^/]+)\/[^/]+|\.[^/]+)\//

/**
 * A part of a path as a Mac's disk compares it: `.ENV` opens `.env`, and
 * `.\u00dfh` opens `.ssh`. Asked of the disk, those and nine more characters
 * stand for plain letters, and this folds them all. It also drops what draws
 * nothing, which the disk keeps and a reader can't see.
 */
function folded(part: string): string {
  return part.normalize('NFKC').toLowerCase().replaceAll('\u00df', 'ss').replace(/[\p{Default_Ignorable_Code_Point}\p{Cf}\p{Cc}]/gu, '')
}

/** A name as it is judged: folded, and without what an editor, a browser or Finder adds to a copy's. */
function plainName(part: string): string {
  let name = folded(part).replace(/^[\s#]+/, '')
  // A copy of a copy of a copy, though nobody makes twenty.
  for (let pass = 0; pass < 20; pass++) {
    const less = name
      .replace(/\.(bak|backup|old|orig|save|sw[a-p]|tmp|copy|\d{1,3})$/, '')
      .replace(/( copy| \(\d+\)| \d+)(?=(\.[a-z0-9]+){0,2}$)/, '')
      .replace(/[\s#.~]+$/, '')
    if (less === name || !less) break
    name = less
  }
  return name
}

/** The parts of a path once `.`, `..` and doubled slashes are followed. A `..` that leads out of all that is known stays. */
function partsOf(path: string): string[] {
  const parts: string[] = []
  path.split('/').forEach((part, at, all) => {
    const last = parts.at(-1)
    if (part === '..' && last !== undefined && last !== '..' && last !== '~') {
      if (last) parts.pop()
    } else if (part ? part !== '.' : at === 0 || at === all.length - 1) parts.push(part)
  })
  return parts
}

const IN_FOLDER = 'is in a folder that keeps credentials'
const AMONG_SETTINGS = 'is where programs keep their logins'
// Nothing on a disk has a longer path, but a link in a stranger's text can.
const LONGEST = 4096
const TOO_LONG = 'has a longer path than any file can have'

function folderReason(parts: readonly string[]): string | undefined {
  const isIt = parts.some((part, at) => FOLDERS.has(part) || /^\.env([._-].*)?$/.test(part) || (parts[at - 1] === '.config' && CONFIG_FOLDERS.has(part)) || /\.(opvault|agilekeychain)$/.test(part))
  return isIt ? IN_FOLDER : undefined
}

/**
 * Whether a file is a program's own: hidden in someone's home folder, or in its
 * `Library`. Dozens of programs keep a login there under names that say
 * nothing, and no list has them all. A project that lies in such a folder,
 * `~/.dotfiles` say, is judged like any other.
 */
function isAmongSettings(parts: readonly string[], top: readonly string[]): boolean {
  const path = parts.map(folded).join('/')
  const home = HOME.exec(path)?.[0]
  if (!home) return false
  const rest = path.slice(home.length)
  if (!/^(\.|library\/(?!mobile documents\/|cloudstorage\/))/.test(rest)) return false
  const own = PROGRAM.exec(rest)?.[0]
  return !(own && `${top.map(folded).join('/')}/`.startsWith(home + own))
}

/** Why what is in a folder stays closed, in words that follow "it"; undefined for any other folder. */
export function secretFolder(path: string): string | undefined {
  if (path.length > LONGEST) return TOO_LONG
  return folderReason(partsOf(path).map(plainName))
}

/**
 * Why a file stays closed, in words that follow "it": `looks like a private
 * key`. Undefined for a file that may be read. The person's own rule comes
 * first: every name that starts with `.env` is locked but `.env.example`.
 *
 * `path` is whole, or starts in the project's folder. Give that folder as
 * `root`, too: a project may itself be called `secrets` without a lock on all
 * it holds, and where nobody says what the project is, such a folder locks.
 */
export function secretFile(path: string, root = ''): string | undefined {
  const top = partsOf(root.replace(/\/+$/, ''))
  const isKnown = top.join('') !== ''
  const full = isKnown && !/^~?\//.test(path) ? `${top.join('/')}/${path}` : path
  if (full.length > LONGEST) return TOO_LONG
  const parts = partsOf(full)
  const isInside = isKnown && top.every((part, at) => part === parts[at])
  const folders = parts.map(plainName)
  const name = folders.pop() ?? ''
  const all = [...folders, name].join('/')
  const inside = folders.slice(isInside ? top.length : 0)
  const local = [...inside, name].join('/')

  if (folderReason(folders)) return IN_FOLDER
  if (name.startsWith('.env') && parts.at(-1)?.toLowerCase() !== '.env.example') return 'looks like an .env file'
  if (NEVER.test(name) || NAMES.has(name) || PLACES.test(all) || CODE_WITH_LOGINS.test(all)) return 'looks like a credentials file'
  // `auth.json` holds a login in a tool's own folder, and translations in
  // `locales/en/`. A whole path outside any known project may be either.
  const isUnplaced = !isKnown && /^~?\//.test(path) && !TRANSLATION.test(local)
  if (name === 'auth.json' && (inside.length === 0 || isUnplaced || folders.some(part => part.includes('.')))) return 'looks like a credentials file'
  if (KEY.test(name)) return 'looks like a key file'
  const isSetting = isAmongSettings(parts, top)
  if (EXAMPLE.test(name) || PAGE.test(name) || WORKFLOW.test(local) || (CODE.test(name) && !isSetting)) return undefined

  const rules = TRANSLATION.test(local) || ABOUT_THEM.test(name) ? SHAPES : ALL
  const shape = rules.find(([pattern]) => pattern.test(name))
  if (shape) return `looks like ${shape[1]}`
  // `secrets/db_password.txt`, as Docker has it.
  if (inside.some(part => /^\.?(secrets?|credentials?)$/.test(part)) && !OF_A_PACKAGE.test(name)) return IN_FOLDER
  // A paper or a picture is no program's setting.
  if (isSetting && !/\.(pdf|tex|typ|mmd|heic|tiff?|avif|bmp)$/.test(name)) return AMONG_SETTINGS
  return undefined
}
