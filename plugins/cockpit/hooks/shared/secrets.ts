// Strings that are credentials by their shape alone, wherever they stand. One
// list serves both what the cockpit masks as it draws and what the redactor
// keeps from the model, so the two can't drift apart.
//
// A shape is here if whoever holds it gets in and nothing public looks the
// same. Prefixes come from the providers' own pages; where those give no
// length or no prefix at all, from the rules public secret scanners use.
//
// Left out on purpose:
// - Google's `AIza…`: a Firebase web API key has that shape and is public by
//   design. A reCAPTCHA or Turnstile secret can't be told from its public twin
//   either.
// - What is made to be public: `pk_live_…`, `sb_publishable_…`, `phc_…`.
// - The signature in a signed link: the link is made to be passed on, and it
//   runs out.
//
// Every pattern reads a text in time that grows with its length and no faster,
// since a file or a command's output can be a megabyte of one letter. So
// nothing may look ahead without a limit from a place that can come again
// within one run of letters: after a `-`, where `sk-sk-sk-…` starts anew at each
// step, the look ahead stops after a while. A prefix and then one open run is
// always safe; what needs an ending has a fixed length before it.
//
// A private key's block is no shape: `keyBlocks` below follows it line by line.

export type TokenShape = { kind: string; pattern: RegExp }

export const TOKEN_SHAPES: readonly TokenShape[] = [
  // ── key files ──
  // The same in base64, as a kubeconfig holds it: "PRIVATE KEY" reads one of three ways, by where it falls.
  // Where it's wrapped, each further line may be indented or have a line number in front, and a short last one ends in `=` or stands alone.
  // What ends in `=` is at its end: a line below it is another key.
  { kind: 'private key', pattern: /\bLS0tLS1CRUdJTi[A-Za-z0-9+/]{1,24}?(?:UFJJVkFURSBLRV|BSSVZBVEUgS0VZ|QUklWQVRFIEtFW)[A-Za-z0-9+/]*(?:(?:(?:\r?\n|\\r\\n|\\n)(?:[ \t]{0,20}\d{1,7}[→\t])?[ \t]{0,40}[A-Za-z0-9+/]{40,})+(?:(?:\r?\n|\\r\\n|\\n)(?:[ \t]{0,20}\d{1,7}[→\t])?[ \t]{0,40}[A-Za-z0-9+/]{1,39}(?==|[ \t]*(?:[\r\n"'\\]|$)))?)?={0,2}/g },
  { kind: 'private key', pattern: /\bAGE-SECRET-KEY-(?:PQ-)?1[A-Z0-9]{40,}/g },

  // ── code hosts and packages ──
  // An app's `ghs_` token can carry a JSON web token, dots included.
  // A long name is no key: words in small letters joined by underscores, as in
  // `ghp_token_environment_variable_name`. A key has no such run of short words to its end.
  { kind: 'GitHub token', pattern: /\bgh[pousr]_(?![a-z]{1,20}(?:_[a-z]{1,20}){1,8}(?![A-Za-z0-9_-]))[A-Za-z0-9_-]{20,}(?:\.[A-Za-z0-9_-]+){0,2}/g },
  { kind: 'GitHub token', pattern: /\bgithub_pat_(?![a-z]{1,20}(?:_[a-z]{1,20}){1,8}(?![A-Za-z0-9_]))[A-Za-z0-9_]{20,}/g },
  { kind: 'GitLab token', pattern: /\bgl(?:pat|ptt|dt|rtr?|cbt|jsrt|oas|soat|agent|ft|imt|wt|ffct|hcat)-[A-Za-z0-9_-]{20,}(?:\.[A-Za-z0-9_-]+){0,2}/g },
  { kind: 'GitLab token', pattern: /\bGR1348941[A-Za-z0-9_-]{20,}/g },
  { kind: 'Atlassian token', pattern: /\bAT[AC]TT3[A-Za-z0-9_=-]{60,}/g },
  { kind: 'npm token', pattern: /\bnpm_[A-Za-z0-9]{36}\b/g },
  // `pypi-simple-index-mirror-with-cache` is a package: words in small letters joined by hyphens.
  { kind: 'PyPI token', pattern: /\bpypi-(?![a-z]{1,20}(?:-[a-z]{1,20}){1,12}(?![A-Za-z0-9_-]))[A-Za-z0-9_-]{40,}/g },
  { kind: 'RubyGems key', pattern: /\brubygems_[a-f0-9]{48}/g },
  { kind: 'NuGet key', pattern: /\boy2[a-z2-7]{43}\b/g },
  { kind: 'JFrog token', pattern: /\b(?:cmVmd[A-Za-z0-9]{59}|AKCp[A-Za-z0-9]{69})\b/g },
  { kind: 'Docker Hub token', pattern: /\bdckr_[op]at_[A-Za-z0-9_-]{20,}/g },
  { kind: 'CircleCI token', pattern: /\bCCIP(?:AT|RJ)_[A-Za-z0-9]{20,24}_[a-f0-9]{40}/g },
  { kind: 'Buildkite token', pattern: /\bbk(?:ua|aa|aj|ar|ct|pt|pat|ps|jat|tx|wi)_[A-Za-z0-9]{30,}/g },
  { kind: 'SonarQube token', pattern: /\bsq[uap]_[a-f0-9]{40}\b/g },

  // ── models and what surrounds them ──
  { kind: 'Anthropic key', pattern: /\bsk-ant-[A-Za-z0-9_-]{16,}/g },
  // OpenAI and those that copied its prefix. A digit tells a key from words joined by
  // hyphens, and a branch or a class is words and numbers: `sk-1234-fix-login-v2`,
  // `sk-2026-Q4-Migrate-Auth`, `sk-loader-3d-x2`.
  { kind: 'API key', pattern: /(?:(?<![A-Za-z0-9_-])sk-(?=[A-Za-z0-9_-]*\d)|(?<=-)sk-(?=[A-Za-z0-9_-]{0,200}\d))(?!(?:(?:\d{1,8}|\d{0,4}[A-Za-z][a-z]{0,11}\d{0,3}|[A-Z]{2,5}\d{0,3})(?:-|(?![A-Za-z0-9_-]))){1,16}(?![A-Za-z0-9_-]))[A-Za-z0-9_-]{20,}/g },
  { kind: 'Groq key', pattern: /\bgsk_[A-Za-z0-9]{30,}/g },
  { kind: 'Hugging Face token', pattern: /\b(?:hf|api_org)_[A-Za-z0-9]{30,}/g },
  { kind: 'Hugging Face token', pattern: /\bhf_oauth_[A-Za-z0-9_-]{16,}(?:\.[A-Za-z0-9_-]+){0,2}/g },
  { kind: 'Pinecone key', pattern: /\bpc(?:sk|key)_[A-Za-z0-9_-]{20,}/g },
  { kind: 'Replicate token', pattern: /\br8_[A-Za-z0-9]{37}\b/g },
  { kind: 'xAI key', pattern: /\bxai-[A-Za-z0-9]{60,}/g },
  { kind: 'Perplexity key', pattern: /\bpplx-[A-Za-z0-9]{40,}/g },
  { kind: 'Together key', pattern: /\btg[op]_v1_[A-Za-z0-9_-]{40,}/g },
  { kind: 'Cerebras key', pattern: /\bcsk-[A-Za-z0-9]{40,}/g },
  { kind: 'ElevenLabs key', pattern: /\bsk_[a-f0-9]{48}\b/g },
  { kind: 'Jina key', pattern: /\bjina_[A-Za-z0-9_-]{50,}/g },
  { kind: 'LangSmith key', pattern: /\blsv2_(?:pt|sk|tr)_[a-f0-9]{32}_[a-f0-9]{10}/g },
  { kind: 'Tavily key', pattern: /\btvly-(?![a-z]{1,20}(?:-[a-z]{1,20}){1,12}(?![A-Za-z0-9_-]))[A-Za-z0-9_-]{24,}/g },
  { kind: 'Firecrawl key', pattern: /(?<![A-Za-z0-9_-])fc-[a-f0-9]{32}\b/g },
  { kind: 'Weights & Biases key', pattern: /\bwandb_v1_[A-Za-z0-9_]{60,}/g },
  { kind: 'Cursor key', pattern: /\bcrsr_[A-Za-z0-9]{50,}/g },
  { kind: 'Kaggle token', pattern: /\bKG[AR]T_[A-Za-z0-9]{20,}/g },
  { kind: 'Prefect key', pattern: /\bpn[ub]_[A-Za-z0-9]{36}\b/g },

  // ── clouds, hosts and databases ──
  { kind: 'AWS access key', pattern: /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g },
  { kind: 'Amazon Bedrock key', pattern: /\b(?:ABSK[A-Za-z0-9+/]{100,}|bedrock-api-key-[A-Za-z0-9+/]{60,})={0,2}/g },
  { kind: 'Google token', pattern: /\bya29\.[A-Za-z0-9_-]{20,}/g },
  { kind: 'Google client secret', pattern: /\bGOCSPX-[A-Za-z0-9_-]{20,}/g },
  { kind: 'Google refresh token', pattern: /\b1\/\/0[A-Za-z0-9_-]{20,}/g },
  // A Gemini key bound to a service account. The older ones start `AIza`, as public keys do.
  { kind: 'Google key', pattern: /\bAQ\.(?=[A-Za-z0-9_-]{0,30}\d)[A-Za-z0-9_-]{40,}/g },
  // Azure's keys carry a mark at a fixed place, not a prefix: 88 and 44 long, then those of Functions, Search and the registry, then the common form of 84.
  { kind: 'Azure key', pattern: /(?<![A-Za-z0-9+/])(?:[A-Za-z0-9+/]{76}(?:\+ASt|ACDb|\+ABa|\+AMC|APIM)[A-Za-z0-9+/]{5}[AQgw]==|[A-Za-z0-9+/]{33}(?:\+ASb|\+AEh|\+ARm|AIoT|AzCa|AZEG)[A-P][A-Za-z0-9+/]{5}=)/g },
  { kind: 'Azure key', pattern: /(?<![A-Za-z0-9+/_-])(?:[A-Za-z0-9_-]{44}AzFu[A-Za-z0-9_-]{5}[AQgw]==|[A-Za-z0-9+/]{42}(?:AzSe|\+ACR)[A-D][A-Za-z0-9+/]{5}(?![A-Za-z0-9+/]))/g },
  { kind: 'Azure key', pattern: /(?<![A-Za-z0-9])(?:[A-Za-z0-9]{52}JQQJ9[9DH][A-Za-z0-9][A-L][A-Za-z0-9]{24}|[A-Za-z0-9]{76}AZDO[A-Za-z0-9]{4})(?![A-Za-z0-9])/g },
  // An older one says nothing by itself, only by its name in a connection string.
  { kind: 'Azure key', pattern: /(?<=\b(?:Account|(?:Shared)?Access)Key=|\baccesskey=)[A-Za-z0-9+/]{40,}={1,2}/g },
  { kind: 'Azure client secret', pattern: /(?<![A-Za-z0-9~._-])[A-Za-z0-9~._-]{3}[78]Q~[A-Za-z0-9~._-]{31,34}/g },
  { kind: 'Cloudflare token', pattern: /\bcf(?:k|ut|at|ast|oat)_[A-Za-z0-9_-]{40,}/g },
  { kind: 'Vercel token', pattern: /\bvc[aciprk]_[A-Za-z0-9]{24,}/g },
  { kind: 'Vercel Blob token', pattern: /\bvercel_blob_(?:rw|client)_[A-Za-z0-9+/_-]{24,}={0,2}/g },
  { kind: 'Netlify token', pattern: /\bnf[pcoub]_[A-Za-z0-9]{36,}/g },
  { kind: 'Render key', pattern: /\brnd_(?=[A-Za-z0-9]{0,30}\d)[A-Za-z0-9]{28,}/g },
  { kind: 'Heroku token', pattern: /\bHRKU-[A-Za-z0-9_-]{30,}/g },
  { kind: 'Fly.io token', pattern: /\bfm(?:1[ra]|2)_[A-Za-z0-9+/]{40,}={0,2}/g },
  { kind: 'Fly.io token', pattern: /\bfo1_[A-Za-z0-9_-]{40,}/g },
  { kind: 'DigitalOcean token', pattern: /\bdo[opr]_v1_[a-f0-9]{40,}/g },
  { kind: 'Supabase key', pattern: /\b(?:sbp_(?:[a-f0-9]{40}\b|fc[A-Za-z0-9_-]{30,})|sb_secret_[A-Za-z0-9_-]{20,})/g },
  { kind: 'Neon password', pattern: /\bnpg_[A-Za-z0-9]{10,}/g },
  { kind: 'Neon key', pattern: /\bnapi_[A-Za-z0-9]{50,}/g },
  { kind: 'PlanetScale credential', pattern: /\bpscale_(?:tkn|pw|oauth(?:_refresh)?)_[A-Za-z0-9_.=-]{30,}/g },
  { kind: 'MongoDB Atlas secret', pattern: /\bmdb_sa_sk_[A-Za-z0-9_-]{20,}/g },
  { kind: 'Upstash token', pattern: /\beyJVc2VySUQiOi[A-Za-z0-9+/]{30,}={0,2}/g },
  { kind: 'Convex key', pattern: /\b(?:(?:prod|dev|preview|project):[A-Za-z0-9:_-]{3,80}\|[A-Za-z0-9+/]{20,}={0,2}|[a-z]{1,30}-[a-z]{1,30}-\d{1,6}\|01[a-f0-9]{40,})/g },
  { kind: 'Databricks token', pattern: /\bd(?:api|ose)[a-f0-9]{32}(?:-\d)?\b/g },
  { kind: 'Pulumi token', pattern: /(?<![A-Za-z0-9_-])pul-[a-f0-9]{40}\b/g },
  { kind: 'Terraform token', pattern: /\b[A-Za-z0-9]{14}\.atlasv1\.[A-Za-z0-9_-]{60,}/g },
  { kind: 'Vault token', pattern: /\bhv[sbr]\.[A-Za-z0-9_-]{20,}/g },
  { kind: 'Doppler token', pattern: /\bdp\.(?:ct|pt|st|sa|said|scim|audit)\.(?:[a-z0-9_-]{2,35}\.)?[A-Za-z0-9]{40,}/g },
  { kind: '1Password token', pattern: /\bops_eyJ[A-Za-z0-9+/_-]{100,}={0,2}/g },
  { kind: 'Tailscale key', pattern: /\btskey-(?:[a-z]{1,12}-)?[A-Za-z0-9]{6,40}-[A-Za-z0-9]{12,}/g },

  // ── money, mail and messages ──
  // Clerk took Stripe's prefix, so the shape can't say which of the two it is.
  { kind: 'Stripe or Clerk key', pattern: /\bsk_(?:live|test)_[A-Za-z0-9]{16,}/g },
  { kind: 'Stripe key', pattern: /\b(?:rk|sk_org)_(?:live|test)_[A-Za-z0-9]{16,}/g },
  { kind: 'webhook secret', pattern: /\bwhsec_[A-Za-z0-9+/=]{20,}/g },
  { kind: 'Paddle key', pattern: /\bpdl_(?:live|sdbx)_apikey_[A-Za-z0-9_]{40,}/g },
  { kind: 'Square secret', pattern: /\bsq0(?:csp|atp|cgb)-[A-Za-z0-9_-]{20,}/g },
  { kind: 'Square token', pattern: /(?<![A-Za-z0-9+/_-])E[AQ]AA[A-Za-z0-9_-]{60}(?![A-Za-z0-9+/=_-])/g },
  { kind: 'Shopify token', pattern: /\bshp(?:at|ca|pa|ss|ua|rt)_[A-Za-z0-9]{32,}/g },
  // The browser's cookie is base64 as an address holds it: `%2B` for a plus.
  { kind: 'Slack token', pattern: /\bxoxd-(?![a-z]{1,20}(?:-[a-z]{1,20}){1,8}(?![A-Za-z0-9+/_%-]))[A-Za-z0-9+/_%-]{20,}={0,2}/g },
  // `xapp-install-directory` is a folder: words in small letters joined by hyphens.
  { kind: 'Slack token', pattern: /\b(?:xoxe\.)?(?:xox[a-z]|xapp|xwfp)-(?![a-z]{1,20}(?:-[a-z]{1,20}){1,8}(?![A-Za-z0-9-]))[A-Za-z0-9-]{10,}/g },
  { kind: 'Slack webhook', pattern: /https:\/\/hooks\.slack\.com\/(?:services|workflows|triggers)\/[A-Za-z0-9/_-]{20,}/g },
  // Its first part is the bot's number in base64, and a digit there starts M, N or O.
  { kind: 'Discord token', pattern: /(?<![A-Za-z0-9_.-])[MNO][A-Za-z0-9_-]{22,27}\.[A-Za-z0-9_-]{6}\.[A-Za-z0-9_-]{27,}/g },
  { kind: 'Discord webhook', pattern: /https:\/\/(?:(?:canary|ptb)\.)?discord(?:app)?\.com\/api\/(?:v\d{1,2}\/)?webhooks\/\d{15,21}\/[A-Za-z0-9_-]{40,}/g },
  // In the address it is used in, `bot` stands right before it.
  { kind: 'Telegram token', pattern: /(?:\b|(?<=\bbot))\d{8,10}:AA[A-Za-z0-9_-]{32,33}(?![A-Za-z0-9_-])/g },
  { kind: 'SendGrid key', pattern: /\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}/g },
  { kind: 'Resend key', pattern: /\bre_[A-Za-z0-9]{8}_[A-Za-z0-9]{24}\b/g },
  { kind: 'Mailgun key', pattern: /(?<![A-Za-z0-9_-])key-[a-f0-9]{32}\b/g },
  { kind: 'Brevo key', pattern: /\bx(?:key|smtp)sib-[a-f0-9]{64}-[A-Za-z0-9]{16}/g },

  // ── what a team works and watches with ──
  { kind: 'Sentry token', pattern: /\bsntry[a-z]_[A-Za-z0-9+/_-]{40,}={0,2}(?:_[A-Za-z0-9+/_-]{20,}={0,2})?/g },
  { kind: 'PostHog key', pattern: /\bph[xsar]_[A-Za-z0-9]{40,}/g },
  { kind: 'Datadog key', pattern: /\bdd(?:pat|sat|app)_[A-Za-z0-9_]{30,}/g },
  { kind: 'Grafana token', pattern: /\bgl(?:sa_[A-Za-z0-9]{32}_[a-f0-9]{8}|c_[A-Za-z0-9+/]{32,}={0,2})/g },
  { kind: 'Grafana token', pattern: /\beyJrIjoi[A-Za-z0-9+/]{40,}={0,2}/g },
  { kind: 'New Relic key', pattern: /\b(?:NRAK-[A-Z0-9]{27}|NRII-[A-Za-z0-9_-]{32}|[A-Za-z0-9]{36}NRAL\b)/g },
  { kind: 'LaunchDarkly key', pattern: /(?<![A-Za-z0-9_-])sdk-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\b/g },
  { kind: 'Statsig key', pattern: /(?<![A-Za-z0-9_-])secret-[A-Za-z0-9]{40,}/g },
  { kind: 'Trigger.dev key', pattern: /\btr_(?:dev|stg|prod|preview|pat|oat)_(?:sk_)?[A-Za-z0-9]{20,}/g },
  { kind: 'Inngest key', pattern: /\bsignkey-[a-z0-9]{1,20}-[a-f0-9]{32,}/g },
  { kind: 'Notion token', pattern: /\b(?:ntn_[A-Za-z0-9]{40,}|secret_[A-Za-z0-9]{43}\b)/g },
  { kind: 'Airtable token', pattern: /\bpat[A-Za-z0-9]{14}\.[a-f0-9]{64}/g },
  { kind: 'Linear key', pattern: /\blin_(?:api|oauth)_[A-Za-z0-9]{32,}/g },
  { kind: 'Figma token', pattern: /\bfigd_[A-Za-z0-9_-]{36,}/g },
  { kind: 'Postman key', pattern: /\bPMAK-[a-f0-9]{24}-[a-f0-9]{34}/g },
  { kind: 'Contentful token', pattern: /\bCFPAT-[A-Za-z0-9_-]{40,}/g },
  // Its public twin starts `pk.`.
  { kind: 'Mapbox token', pattern: /\b[st]k\.eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}/g },

  { kind: 'JSON web token', pattern: /(?:(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{8,}|(?<=[_-])eyJ[A-Za-z0-9_-]{8,1000})\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g },
]

// What a drawing leaves out: a terminal's color codes and its other escape
// sequences, control characters but tabs and line breaks, and characters that
// draw nothing. A string escape (a link's address, a window's title) goes with
// its text only where it ends: what follows an open one is drawn. For `replace` and
// `matchAll` only: `test` would remember where it stopped.
export const UNSEEN =
  // eslint-disable-next-line no-control-regex
  /(?:\u001b\[|\u009b)[0-?]*[ -/]*[@-~]|(?:\u001b[\]PX^_]|[\u0090\u0098\u009d-\u009f])[^\u0007\u001b\u0080-\u009f]*(?:\u0007|\u001b\\|\u009c)|\u001b[ -/]*[0-~]|(?![\t\n\r])[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/gu

/** A text as it is drawn: without color codes, other escape sequences and characters that draw nothing. */
export function seen(text: string): string {
  return text.replace(UNSEEN, '')
}

// A character written out instead of put down: `\n` and `\t` in JSON, `\u001b[0m` for a
// color, `%20` in an address. The letter it ends on touches the key that follows, so no
// shape would start there. In JSON kept inside JSON more backslashes stand before it, and the
// last of them with its letter is still the escape; `%25` before a percent escape is the same.
// `cat -v` and `less` write a color as `^[[0m`, some terminals as `␛[0m`, and PowerShell a break as `` `n ``.
// `\e` and `%ab` in a path or a sum are blanked too, which costs nothing: this reading only adds.
const WRITTEN =
  /\\(?:(?:u001b|u\{1b\}|x1b|033|e)\[[0-?]*[ -/]*[@-~]|u[0-9a-f]{4}|u\{[0-9a-f]{1,6}\}|x[0-9a-f]{2}|[0-3][0-7]{2}|[nrtfvbae0"'/])|(?:\^\[|␛)\[[0-?]*[ -/]*[@-~]|`[nrt0ae]|%(?:25){0,4}[0-9a-f]{2}/gi

// A long word folded over several lines, by `fold`, a mail program, a YAML scalar or a
// copy from a terminal: lines of one width, each a single word, and a shorter one last.
// - ROWS: where a line ends, really or as JSON writes it.
// - INDENT: the number a read puts before a line, and an indent.
// - MARK: a diff's or a quote's sign. It counts where the line above has the same: a key's own
//   line can begin with a `+` or a `-`.
// - TRAIL: what a line ends on where the word goes on below: a blank, the shell's backslash (and
//   those left of a written break), a mail's `=`, a string's quote before its `+`.
// - AFTER: what may follow the last line's word.
const ROWS = /\r?\n|\\r\\n|\\n/g
const INDENT = /^(?:[ \t]{0,20}\d{1,7}[→\t])?[ \t]*/
const MARK = /^(?:[+>|-][ \t]{0,4}){1,6}/
const TRAIL = /(?:['"\x60][ \t]?[+.,]|\\+|=)$/
const WORD = /^[A-Za-z0-9+/_.-]+={0,2}/
const AFTER = /^(?:['"\x60<\\]|[ \t]*$)/
const ENDS_IN_A_WORD = /^[A-Za-z0-9+/_.=-]{20}$/
// A short last line counts only if it reads like chance: `done` below a key is a word.
const BY_CHANCE = /\d[A-Za-z]|[A-Za-z]\d|[a-z][A-Z]/
// A line this long is looked at, and from 40 on one that ends like chance.
const NARROWEST = { any: 60, byChance: 40 }

/** A credential in a text, from its first character to just after its last. */
export type Token = { kind: string; from: number; to: number }
/** Whether what has a credential's shape is none: an example from a handbook, a key that is public. */
export type Excuse = (kind: string, token: string) => boolean
type Span = { from: number; to: number }

const inOrder = (tokens: Token[]) => tokens.sort((a, b) => a.from - b.from)
const blank = (hit: string) => ' '.repeat(hit.length)

// ── a private key, line by line ──
// A key block is printed in more ways than a shape can list: with a file's name and a number
// before each line (`grep -n`), a time (`docker logs`), who wrote it (`git blame`), a comment sign,
// as strings added up, as a list. The key is the same in all of them: long runs of base64, one
// below the other, with the same before each. So a block is followed from run to run, for as long
// as what stands between is what stood between the last two. This is a search and not one more
// shape, because the engine gives up on a pattern that has this much to keep in mind: in a long
// text it finds nothing, and doesn't say so.

// Any block's first and last line, ssh.com's with its blanks too, and where PuTTY's private lines
// start. A key never goes on past the next one.
const EDGE = /-{4,5} ?(BEGIN|END) {1,3}([A-Z0-9][A-Z0-9 ]{0,60}?) ?-{4,5}|\bPrivate-Lines: \d{1,4}/g
const RUN = /[A-Za-z0-9+/]{40,}={0,2}/g
// Chance goes from small letters to capitals to digits at every second place or so, in a path or a
// long name they seldom change; and a sum or a commit has only two of the three.
const CHANGES = /[a-z](?=[A-Z\d])|[A-Z](?=[a-z\d])|\d(?=[A-Za-z])/g
const isKeyLike = (run: string) => /[a-z]/.test(run) && /[A-Z]/.test(run) && /\d/.test(run) && run.match(CHANGES)!.length > run.length / 4
// How far apart two runs may be, in characters: from one line of a key to the next, and between a
// first line and its last where only the runs between them are taken.
const NEAR = { whole: 2000, part: 600 }
// What is right below a key's last long line: more lines of twenty characters at least, a short
// one, PGP's checksum of four.
// - BREAK: a line break, real or as JSON writes it, with what may stand before the next line's
//   text (the number a read puts there, an indent, a diff's or a quote's mark), or the blank a
//   break became in a variable.
// - LINE: a whole line of the block: nothing but a break, a quote or the END line follows it.
// - LAST: a short one, which counts only where it stands alone.
const NEWLINE = String.raw`(?:\r?\n|\\r\\n|\\n)`
const BREAK = String.raw`(?:${NEWLINE}(?:[ \t]{0,20}\d{1,7}[→\t])?[ \t]{0,40}(?:[+>|-][ \t]{0,4})?|[ \t]{1,40})`
const LINE = String.raw`[A-Za-z0-9+/]{20,}={0,2}(?=[\s"'\x60\\<&]|-----|$)`
const LAST = String.raw`[A-Za-z0-9+/]{1,19}={0,2}(?=[ \t]*(?:[\r\n"'\x60\\]|$|-----END ))`
const SUM = String.raw`=[A-Za-z0-9+/]{4}(?![A-Za-z0-9+/=])`
const MORE = `(?:${BREAK}${LAST})?(?:${BREAK}${SUM})?`
const REST = new RegExp(`(?:${BREAK}${LINE})*${MORE}`, 'y')
// The same right below a key's first line, where none of the lines is long, after what may stand
// above them: `Proc-Type: 4,ENCRYPTED`, `Version: …`, an empty line.
const ABOUT = String.raw`(?:${NEWLINE}[ \t]{0,40}(?:[A-Za-z][A-Za-z0-9-]{0,30}: [^\r\n\\]{0,200})?){0,8}`
const BELOW = new RegExp(`${ABOUT}(?:${BREAK}${LINE})+${MORE}`, 'y')
// After PuTTY's stands a checksum of its own.
const PUTTY_REST = /[^]{0,200}?Private-MAC: [a-f0-9]+/y
// A line of a block folded so narrow that none of its lines is a run: one word, whatever its length,
// after what may stand before it. Each sign has one way to be read, or many lines would take for ever.
const NARROW = /^(?:[ \t]*\d{1,7}[→\t])?[ \t]*(?:[>|-][ \t]*|\+[ \t]+)?=?[A-Za-z0-9+/]+={0,2}[ \t]*$/
const HEADER = /^[ \t]*(?:[A-Za-z][A-Za-z0-9-]{0,30}: .*)?$/
// The same with a frame around each line, as a search or a log prints it: the first line's own
// frame, and inside it one word. Here one of the words has to read as a key's line does, since a
// frame can hold a list of names as well.
const BARE_WORD = /^=?[A-Za-z0-9+/]+={0,2}/
const isNarrow = (text: string, first: Span, last: Span) => {
  const lines = text.slice(first.to, last.from).split(/\r?\n|\\r\\n|\\n/)
  const after = lines[0]!
  const inner = lines.slice(1, -1)
  while (inner.length && HEADER.test(inner[0]!)) inner.shift()
  if (inner.length > 0 && inner.every(line => NARROW.test(line))) return true
  const mark = before(text, first.from)
  let isChance = false
  for (const line of lines.slice(1, -1)) {
    if (!line.trim()) continue
    const at = mark === undefined ? -1 : standsAt(mark, line)
    const word = at < 0 ? undefined : BARE_WORD.exec(line.slice(at, at + 400))?.[0]
    if (!word || alike(line.slice(at + word.length).trimEnd()) !== alike(after.trimEnd())) return false
    isChance ||= word.length >= 16 && isKeyLike(word)
  }
  return isChance
}

// A key's lines are printed alike: each has before it what the one above has, but for the numbers
// (`a.pem:9:`, `a.pem:10:`) and for the sign grep puts after them (`a.pem-11-`).
const alike = (mark: string) => mark.replace(/\d+/g, '0').replace(/-/g, ':')
// What stands before a place on its own line, or undefined where that is more than anything prints
// there. Only so far back is looked: a megabyte on one line is not searched for its start each time.
const before = (text: string, at: number) => {
  const near = text.slice(Math.max(0, at - 301), at)
  const from = near.lastIndexOf('\n') + 1
  return from === 0 && at > 300 ? undefined : near.slice(from)
}
/**
 * Where in `line` its part of a key begins, if the line is printed as the one that has `mark` before
 * its own part: with the same before it but for the numbers, or, where a name or a word differs from
 * line to line (`git blame`, an id in a log), at the same place and after the same sign. -1 if not.
 * Walked and not matched: a pattern made of a mark would be read anew for every line.
 */
function standsAt(mark: string, line: string, isSamePlaceEnough = true): number {
  const isDigit = (c: string | undefined) => c !== undefined && c >= '0' && c <= '9'
  let [i, j] = [0, 0]
  while (i < mark.length) {
    const [a, b] = [mark[i]!, line[j]]
    if (isDigit(a)) {
      if (!isDigit(b)) break
      while (isDigit(mark[i])) i += 1
      while (isDigit(line[j])) j += 1
    } else if (a === b || ((a === ':' || a === '-') && (b === ':' || b === '-'))) {
      i += 1
      j += 1
    } else break
  }
  if (i === mark.length) return j
  return isSamePlaceEnough && line.length > mark.length && line[mark.length - 1] === mark.at(-1) ? mark.length : -1
}
// What a read, an indent, a diff or a quote puts before a line: a key set below `KEY="` has no more than that.
const PLAIN = /^(?:[ \t]{0,20}\d{1,7}[→\t])?[ \t]{0,40}(?:[+>|-][ \t]{0,4})?$/
// Signs, and words only as a break is written (`\n`, `<br>`, `&#10;`) or as chance makes them: the
// short last line, a checksum. `curl`, `deploy` and `main` are words, and no part of a key.
const isLoose = (text: string) => text.split(/[^A-Za-z0-9+/=]+/).every(word => word.length <= 3 || word.endsWith('=') || BY_CHANCE.test(word))
// A whole line between two runs: a short line of the key or its checksum, with what the other lines end
// on. Above the first run, also what OpenSSL and PGP write there: `Proc-Type: 4,ENCRYPTED`, `Comment: …`.
const SHORT = String.raw`([A-Za-z0-9+/]*={0,2}|=[A-Za-z0-9+/]{4})([^\n]*)$`
const ABOVE = String.raw`(?:[A-Za-z][A-Za-z0-9-]{0,30}: [^\n]*|${SHORT})`
const framed = (frame: string, isFirst: boolean) =>
  new RegExp('^' + frame.replace(/\d+|[^A-Za-z\s]/g, hit => (/\d/.test(hit) ? String.raw`\d+` : hit === ':' || hit === '-' ? '[:-]' : `\\${hit}`)) + (isFirst ? ABOVE : SHORT))

/**
 * Whether `b` is the next line of the key that `a` is a line of. The first line of a block names a
 * key and is none: code and documents name it too, and a command can name it and its END line with
 * anything between. So what stands between two lines is looked at, and is a line's end, a break and
 * a line's start, or nothing that could be read: never a command, a sentence or a line of code.
 */
function isNext(text: string, a: Span, b: Span, isFirst: boolean): boolean {
  if (b.from - a.to > NEAR.part) return false
  const lines = text.slice(a.to, b.from).split('\n')
  const frame = lines.pop()!
  // On one line: a blank, a written break, nothing.
  if (!lines.length) return isLoose(frame)
  if (!isLoose(lines.shift()!)) return false
  const above = text.slice(Math.max(0, a.from - NEAR.part), a.from)
  // A diff's `+` reads as base64 and is at the start of the run, not before it.
  let signs = frame.length
  while (signs > 0 && (frame[signs - 1] === '+' || frame[signs - 1] === '/')) signs -= 1
  const sign = frame.slice(signs)
  const mark = alike(above.slice(above.lastIndexOf('\n') + 1) + (text.startsWith(sign, a.from) ? sign : ''))
  if (mark !== alike(frame) && !(isFirst && (PLAIN.test(frame) || (frame.trim() && mark.startsWith(alike(frame)))))) return false
  const within = lines.some(line => line.trim()) ? framed(frame, isFirst) : undefined
  return lines.every(line => {
    if (!line.trim()) return true
    const hit = within!.exec(line)
    return hit !== null && isLoose(hit[2] ?? '')
  })
}

/** Where private keys stand, from the first line to the last, or as much of one as is there. */
function keyBlocks(text: string): Span[] {
  if (!/PRIVATE {1,3}KEY|Private-Lines/.test(text)) return []
  const found: Span[] = []
  const edges = [...text.matchAll(EDGE)].map(hit => ({
    from: hit.index,
    to: hit.index + hit[0].length,
    isKey: hit[2] === undefined || /PRIVATE {1,3}KEY/.test(hit[2]),
    isFirst: hit[1] !== 'END',
  }))
  const runs = [...text.matchAll(RUN)].filter(hit => isKeyLike(hit[0])).map(hit => ({ from: hit.index, to: hit.index + hit[0].length }))
  let next = 0
  // One stretch after the other, from an edge to the next, with the runs in it.
  for (let n = 0; n <= edges.length; n++) {
    const [above, below] = [edges[n - 1], edges[n]]
    const inside: Span[] = []
    for (; next < runs.length && runs[next]!.from < (below?.from ?? text.length); next++) inside.push(runs[next]!)
    const first = above?.isKey && above.isFirst ? above : undefined
    const last = below?.isKey && !below.isFirst ? below : undefined
    if (!inside.length) {
      if (first && last && isNarrow(text, first, last)) found.push({ from: first.from, to: last.to })
      else if (first) {
        BELOW.lastIndex = first.to
        const hit = BELOW.exec(text)
        if (hit) found.push({ from: first.from, to: first.to + hit[0].length })
      }
      continue
    }
    const parts: Span[] = []
    if (first) {
      let end = first as Span
      for (const run of inside) {
        if (!isNext(text, end, run, end === first)) break
        end = run
      }
      if (end !== first) parts.push({ from: first.from, to: Math.min(restOf(text, end), below?.from ?? text.length) })
    }
    if (last) {
      // From the END line upwards: the end of a key that has no beginning, as `tail` shows it.
      let start = last as Span
      for (const run of [...inside].reverse()) {
        if (!isNext(text, run, start, false)) break
        start = run
      }
      if (start !== last) parts.push({ from: start.from, to: last.to })
    }
    // Printed alike or not: a run near a first line or an END line is taken for the key's, by
    // itself. What stands around it is not printed as a key's lines are, and stays.
    const isWhole = first && last && [...inside, last].every((span, i) => span.from - (inside[i - 1] ?? first).to <= NEAR.whole)
    if (isWhole) parts.push(...inside, ...shortBelow(text, inside.at(-1)!, last.from, true))
    else {
      if (first) {
        const near = inside.slice(0, inside.findIndex((run, i) => run.from - (inside[i - 1] ?? first).to > NEAR.part) >>> 0)
        parts.push(...near, ...(near.length === inside.length ? shortBelow(text, near.at(-1)!, below?.from ?? text.length, false) : []))
      }
      if (last) {
        const near = inside.slice(inside.findLastIndex((run, i) => (inside[i + 1] ?? last).from - run.to > NEAR.part) + 1)
        parts.push(...near, ...(near.length ? shortBelow(text, near.at(-1)!, last.from, true) : []))
      }
    }
    found.push(...apart(parts))
  }
  return found
}

// A key's last line is a short one, and no run. Between the last run and the END line it is the word
// that stands in its line where the run stands in its own, and reads like chance or ends as base64
// does; PGP's checksum below it is another. Three lines are looked at, and no more. With no END line
// below, a word after another name than the run has before it (`b.txt:1:` below `a.pem:9:`) counts
// only if it ends as base64 does.
function shortBelow(text: string, run: Span, end: number, hasEnd: boolean): Span[] {
  const found: Span[] = []
  const mark = before(text, run.from)
  if (mark === undefined) return found
  // What is right below, cut out once: a text with no line break in it is not searched to its end for one.
  const reach = Math.min(end, run.to + 2000)
  const below = text.slice(run.to, reach).split('\n')
  if (reach < end) below.pop()
  let from = run.to + (below[0]?.length ?? 0) + 1
  let looked = 0
  for (const line of below.slice(1)) {
    if (line.trim()) {
      if (++looked > 3) break
      const start = standsAt(mark, line)
      const word = start < 0 ? undefined : /^=?[A-Za-z0-9+/]{1,63}={0,2}(?![A-Za-z0-9+/=])/.exec(line.slice(start))?.[0]
      const isSure = hasEnd || standsAt(mark, line, false) >= 0
      if (word && (/^=|=$/.test(word) || (isSure && BY_CHANCE.test(word)))) found.push({ from: from + start, to: from + start + word.length })
    }
    from += line.length + 1
  }
  return found
}

// Spans in order, and those that overlap as one.
function apart(spans: Span[]): Span[] {
  const all: Span[] = []
  for (const span of spans.sort((a, b) => a.from - b.from)) {
    const last = all.at(-1)
    if (last && span.from <= last.to) last.to = Math.max(last.to, span.to)
    else all.push({ ...span })
  }
  return all
}

// Where a key that is cut short ends: after the short lines below its last run, or after one that
// stands as that run does: the same before it, but for the numbers (`a.pem:9:`, `a.pem:10:`), and
// the same after it, but for a comma or a quote.
function restOf(text: string, run: Span): number {
  for (const rest of [PUTTY_REST, REST]) {
    rest.lastIndex = run.to
    const hit = rest.exec(text)
    if (hit?.[0]) return run.to + hit[0].length
  }
  const mark = text.slice(Math.max(0, run.from - 300), run.from).split('\n').at(-1)!
  const [, ending = '', breaks = '', line = ''] = /^([^\r\n]*)(\r?\n(?:[ \t\r]*\n)*)([^\r\n]*)/.exec(text.slice(run.to, run.to + 600)) ?? []
  const word = /[A-Za-z0-9+/]{1,63}={0,2}(?=[^A-Za-z0-9+/=]{0,8}$)/.exec(ending && line.endsWith(ending) ? line.slice(0, -ending.length) : line)
  if (!word || alike(line.slice(0, word.index)) !== alike(mark) || !(word[0].endsWith('=') || BY_CHANCE.test(word[0]))) return run.to
  return run.to + ending.length + breaks.length + word.index + word[0].length
}

// Each shape is held against the whole text, whatever another has found in it: one key may run
// into the next with nothing between. Those that overlap are one, under the name of the first.
function byShape(text: string, isExcused: Excuse): Token[] {
  const found: Token[] = keyBlocks(text).map(span => ({ kind: 'private key', ...span }))
  for (const { kind, pattern } of TOKEN_SHAPES) {
    for (const hit of text.matchAll(pattern)) found.push({ kind, from: hit.index, to: hit.index + hit[0].length })
  }
  return asOne(found.filter(({ kind, from, to }) => !isExcused(kind, text.slice(from, to))))
}

// Where one line ends in the middle of a word and the next goes on with it: the line break
// and whatever stands before the next line's text.
function folds(text: string): Span[] {
  const found: Span[] = []
  if (!text.includes('\n') && !text.includes('\\n')) return found
  let at = 0
  let above: { end: number; width: number; mark: string; hasQuote: boolean } | undefined
  const look = (row: string, from: number) => {
    // Only a long line is looked at closely, so a text of short lines costs nothing.
    if (!above && row.length < NARROWEST.byChance) return
    const indent = INDENT.exec(row)![0].length
    const mark = MARK.exec(row.slice(indent))?.[0] ?? ''
    if (above) {
      const signs = mark && mark === above.mark ? mark.length : 0
      const lead = indent + signs + (above.hasQuote && /['"\x60]/.test(row[indent + signs] ?? '') ? 1 : 0)
      const word = WORD.exec(row.slice(lead))?.[0]
      const width = above.width - signs
      // Without the `=` it ends on, which the line above was measured without.
      const size = word?.replace(/=+$/, '').length ?? 0
      if (word && size <= width && AFTER.test(row.slice(lead + word.length)) && (size === width || size >= NARROWEST.any || BY_CHANCE.test(word)))
        found.push({ from: above.end, to: from + lead })
    }
    // Counted and not matched: a pattern that looks for blanks at the end would start anew at every blank of a long row of them.
    let last = row.length
    while (last > indent && (row[last - 1] === ' ' || row[last - 1] === '\t')) last -= 1
    const trail = TRAIL.exec(row.slice(Math.max(indent, last - 40), last))?.[0] ?? ''
    const kept = row.slice(indent, last - trail.length)
    const end = kept.slice(-20)
    const isOpen = ENDS_IN_A_WORD.test(end) && (kept.length >= NARROWEST.any || (kept.length >= NARROWEST.byChance && BY_CHANCE.test(end)))
    above = isOpen ? { end: from + indent + kept.length, width: kept.length, mark, hasQuote: /^['"\x60]/.test(trail) } : undefined
  }
  for (const hit of text.matchAll(ROWS)) {
    look(text.slice(at, hit.index), at)
    at = hit.index + hit[0].length
  }
  look(text.slice(at), at)
  return found
}

// A text without some of its parts, and where a place in it lies in the text as it was.
function without(text: string, spans: readonly Span[]) {
  const kept: string[] = []
  // From `at` on in the shorter text, `gone` characters are missing before.
  const gaps: { at: number; gone: number }[] = []
  let next = 0
  let gone = 0
  for (const { from, to } of spans) {
    kept.push(text.slice(next, from))
    next = to
    gone += to - from
    gaps.push({ at: next - gone, gone })
  }
  const shorter = kept.join('') + text.slice(next)
  // Tokens come in order, so one walk along the gaps places them all.
  const placed = (tokens: Token[]): Token[] => {
    let passed = 0
    const place = (at: number) => {
      while (passed < gaps.length && gaps[passed]!.at <= at) passed += 1
      return at + (gaps[passed - 1]?.gone ?? 0)
    }
    return tokens.map(t => ({ kind: t.kind, from: place(t.from), to: place(t.to - 1) + 1 }))
  }
  return { text: shorter, placed }
}

/**
 * Where the credentials stand in a text, in order. A key is not always written
 * as its shape has it, so a text is read in each way that it can be drawn or
 * taken, and what any reading finds is named by its place in the text as it is:
 *
 * - as it stands;
 * - without what isn't drawn: the color `grep` gives a key's first letters is
 *   inside the key, and the key is whole again on the screen;
 * - with a blank for what isn't drawn and for each character written out as an
 *   escape, since a color code, `\n` or `%20` between a word and a key keeps
 *   the two apart;
 * - with folded lines joined, for a key that runs over several lines.
 *
 * `isExcused` is asked for each hit of each reading by itself: a key with the word
 * `example` right after its color code is an example in one reading only, and stays.
 */
export function findTokens(text: string, isExcused: Excuse = () => false): Token[] {
  const readings = [byShape(text, isExcused)]
  const unseen = [...text.matchAll(UNSEEN)].map(hit => ({ from: hit.index, to: hit.index + hit[0].length }))
  const drawn = unseen.length ? without(text, unseen) : undefined
  if (drawn) readings.push(drawn.placed(byShape(drawn.text, isExcused)))
  const apart = text.replace(UNSEEN, blank).replace(WRITTEN, blank)
  if (apart !== text) readings.push(byShape(apart, isExcused))
  const drawnApart = drawn?.text.replace(WRITTEN, blank)
  if (drawn && drawnApart !== drawn.text) readings.push(drawn.placed(byShape(drawnApart!, isExcused)))
  const known = readings.length === 1 ? readings[0]! : asOne(readings.flat())
  const folded = folds(text)
  if (!folded.length) return known
  // Two keys, one below the other, are two keys: a join counts only where it finds more
  // than the lines hold one by one.
  const joined = without(text, folded)
  const more = joined.placed(byShape(joined.text, isExcused)).filter(token => within(folded, token) > 0 && within(known, token) + within(folded, token) < token.to - token.from)
  return more.length ? asOne([...known, ...more]) : known
}

// Tokens in order, and those that overlap as one.
function asOne(tokens: Token[]): Token[] {
  const all: Token[] = []
  for (const token of inOrder(tokens)) {
    const last = all.at(-1)
    if (last && token.from < last.to) last.to = Math.max(last.to, token.to)
    else all.push({ ...token })
  }
  return all
}

// How much of a stretch the spans take up. They are in order and apart, so the first one that
// reaches into the stretch is found by halving.
function within(spans: readonly Span[], { from, to }: Span): number {
  let low = 0
  let high = spans.length
  while (low < high) {
    const mid = (low + high) >> 1
    if (spans[mid]!.to <= from) low = mid + 1
    else high = mid
  }
  let sum = 0
  for (let at = low; at < spans.length && spans[at]!.from < to; at++) sum += Math.min(to, spans[at]!.to) - Math.max(from, spans[at]!.from)
  return sum
}

/** The text with every credential in it replaced: by `…`, or by what `cover` says for its kind. Nothing else changes. */
export function coverTokens(text: string, cover: (kind: string) => string = () => '…'): string {
  let out = ''
  let next = 0
  for (const { kind, from, to } of findTokens(text)) {
    out += text.slice(next, from) + cover(kind)
    next = to
  }
  return out + text.slice(next)
}
