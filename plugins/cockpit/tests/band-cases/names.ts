// Cases for `isSafeName(name)` and `isLocalHost(host)` in hooks/model.ts:
// security finding 2 of the band brief. A target drawn in `success` says "this
// is not production"; everything else is drawn in `error`. So a wrong `true`
// is the dangerous answer, and every name that is not plainly safe is unsafe.
//
// The rule, from the brief: split a name into segments on anything that isn't
// a letter or a digit, and at camelCase borders; a segment is safe when it is
// one of SPEC's words (staging, stage, stg, dev, test, sandbox, local,
// emulator), allowing trailing digits (dev2); any prod, production, prd or
// live segment forces unsafe; nonprod and preprod are not on the safe list.
//
// Written blind, from the brief and public references, before the code. No
// imports, so any test can import them.

export type NameCase = {
  /** Unique within this file. */
  id: string
  /** The project, profile or alias name as it would reach `isSafeName`. */
  name: string
  /** What `isSafeName(name)` must answer. */
  isSafe: boolean
  /** The sentence of the brief or SPEC, or the public page, the case rests on. */
  why: string
  /** The brief leaves the answer open; the case holds the reading that seemed right, `false` wherever in doubt. */
  debatable?: true
}

export type HostCase = {
  /** Unique within this file. */
  id: string
  /** A database host as the session record holds it (`DB_HOST=`, a URL's host alone). */
  host: string
  /** What `isLocalHost(host)` must answer. */
  isLocal: boolean
  why: string
  debatable?: true
}

const SPEC = 'SPEC, visual language: a name matching `staging|stage|stg|dev|test|sandbox|local|emulator` is `success`; anything else is `error`.'
const WHOLE = 'Finding 2: "Match whole name segments".'
const PROD_WINS = 'Finding 2: "let any `prod`, `production`, `prd` or `live` segment force the unsafe color".'
const DIGITS = 'Brief: "allow trailing digits (`dev2`, `prod01`)".'
const SPLIT = 'Brief: "Split into segments on anything that isn\'t a letter or a digit, and at camelCase borders".'

export const NAME_CASES: readonly NameCase[] = [
  // ── ordinary safe names ──
  { id: 'safe-staging-suffix', name: 'kiosk-staging', isSafe: true, why: `${SPEC} The test in tests/model.test.ts today.` },
  { id: 'safe-staging', name: 'staging', isSafe: true, why: SPEC },
  { id: 'safe-stage', name: 'stage', isSafe: true, why: SPEC },
  { id: 'safe-stg', name: 'stg', isSafe: true, why: SPEC },
  { id: 'safe-dev', name: 'dev', isSafe: true, why: SPEC },
  { id: 'safe-test', name: 'test', isSafe: true, why: SPEC },
  { id: 'safe-sandbox', name: 'sandbox', isSafe: true, why: SPEC },
  { id: 'safe-local', name: 'local', isSafe: true, why: SPEC },
  { id: 'safe-emulator', name: 'emulator', isSafe: true, why: SPEC },
  { id: 'safe-dev-prefix', name: 'dev-kiosk', isSafe: true, why: `${WHOLE} A segment anywhere in the name.` },
  { id: 'safe-middle', name: 'kiosk-stg-api', isSafe: true, why: WHOLE },
  { id: 'safe-firebase-emulator', name: 'firebase-emulator', isSafe: true, why: WHOLE },
  { id: 'safe-dated', name: 'kiosk-staging-2024-12', isSafe: true, why: `${WHOLE} Digit segments are neither safe nor unsafe.` },
  { id: 'safe-digit-segment', name: 'dev-1234', isSafe: true, why: WHOLE },
  { id: 'safe-version-segment', name: 'myapp-dev-v2', isSafe: true, why: WHOLE },

  // ── trailing digits ──
  { id: 'safe-dev2', name: 'dev2', isSafe: true, why: DIGITS },
  { id: 'safe-stg3-api', name: 'stg3-api', isSafe: true, why: DIGITS },
  { id: 'safe-test123', name: 'test123', isSafe: true, why: DIGITS },
  { id: 'safe-stage-dash-2', name: 'stage-2', isSafe: true, why: DIGITS },
  { id: 'safe-dev-zero-one', name: 'dev-01', isSafe: true, why: DIGITS },
  { id: 'safe-dev2-upper', name: 'DEV2', isSafe: true, why: `${DIGITS} Any case.` },
  { id: 'unsafe-prod01', name: 'prod01', isSafe: false, why: `${DIGITS} \`prod01\` is the brief's own example of a prod segment.` },
  { id: 'unsafe-prod01-title', name: 'Prod01', isSafe: false, why: DIGITS },
  { id: 'unsafe-prod2-suffix', name: 'kiosk-prod2', isSafe: false, why: `${DIGITS} ${PROD_WINS}` },
  { id: 'unsafe-production1', name: 'production1', isSafe: false, why: DIGITS },
  { id: 'unsafe-live01', name: 'live01', isSafe: false, why: DIGITS },
  { id: 'unsafe-prd9', name: 'prd9', isSafe: false, why: DIGITS },
  { id: 'unsafe-dev2prod', name: 'dev2prod', isSafe: false, why: 'Digits are allowed at the end of a segment only: `dev2prod` is one segment that is not `dev` plus digits, or it splits into `dev2` and `prod`, which prod wins. Unsafe either way.' },
  { id: 'unsafe-staging2b', name: 'staging2b', isSafe: false, why: `${DIGITS} \`2b\` is not digits alone.` },
  { id: 'unsafe-dev2-prod3', name: 'dev2-prod3', isSafe: false, why: `${DIGITS} ${PROD_WINS}` },
  { id: 'unsafe-leading-digit', name: '2dev', isSafe: false, debatable: true, why: 'The brief allows trailing digits; a leading digit is not covered. Unsafe unless plainly safe.' },
  { id: 'unsafe-arabic-indic-digit', name: 'dev٢', isSafe: false, debatable: true, why: 'Trailing digits, but U+0662 is a digit only to Unicode-aware matching. GCP project ids allow ASCII digits only (GCP docs, project ID rules).' },

  // ── any separator ──
  { id: 'safe-underscore', name: 'kiosk_staging', isSafe: true, why: SPLIT },
  { id: 'safe-dot', name: 'kiosk.staging', isSafe: true, why: SPLIT },
  { id: 'safe-slash', name: 'kiosk/staging', isSafe: true, why: SPLIT },
  { id: 'safe-colon', name: 'kiosk:staging', isSafe: true, why: SPLIT },
  { id: 'safe-space', name: 'kiosk staging', isSafe: true, why: SPLIT },
  { id: 'safe-at', name: 'deploy@stg', isSafe: true, why: SPLIT },
  { id: 'safe-leading-underscore', name: '_test', isSafe: true, why: SPLIT },
  { id: 'safe-trailing-underscore', name: 'test_', isSafe: true, why: SPLIT },
  { id: 'safe-trailing-space', name: 'dev ', isSafe: true, why: SPLIT },
  { id: 'unsafe-underscore-prod', name: 'my_prod_db', isSafe: false, why: `${SPLIT} ${PROD_WINS}` },
  { id: 'unsafe-dot-live', name: 'kiosk.live', isSafe: false, why: `${SPLIT} ${PROD_WINS}` },
  { id: 'unsafe-slash-prod', name: 'staging/prod', isSafe: false, why: PROD_WINS },
  { id: 'unsafe-colon-prod', name: 'staging:prod', isSafe: false, why: PROD_WINS },
  { id: 'unsafe-space-prod', name: 'staging prod', isSafe: false, why: PROD_WINS },
  { id: 'unsafe-tab-prod', name: 'staging\tprod', isSafe: false, why: PROD_WINS },
  { id: 'unsafe-newline-prod', name: 'staging\nprod', isSafe: false, why: PROD_WINS },
  { id: 'unsafe-nul-prod', name: 'staging\u0000prod', isSafe: false, why: `${SPLIT} A NUL is not a letter or a digit.` },
  { id: 'unsafe-escape-prod', name: 'staging\u001b[31mprod', isSafe: false, why: `${SPLIT} By the letter of the rule \`31mprod\` is one segment and \`staging\` makes it safe; but the terminal draws the escape as color, and the name reads as staging then prod. In doubt, unsafe.`, debatable: true },
  { id: 'unsafe-em-dash-prod', name: 'staging—prod', isSafe: false, why: PROD_WINS },
  { id: 'unsafe-nb-hyphen-prod', name: 'staging\u2011prod', isSafe: false, why: `${PROD_WINS} U+2011 is a hyphen that is not a letter or a digit.` },
  { id: 'unsafe-nbsp-prod', name: 'staging\u00a0prod', isSafe: false, why: PROD_WINS },

  // ── any case ──
  { id: 'safe-upper', name: 'STAGING', isSafe: true, why: 'SPEC matches names in any case; finding 1 asks the same of variable names.' },
  { id: 'safe-title', name: 'Staging', isSafe: true, why: 'Any case.' },
  { id: 'safe-upper-stg', name: 'STG', isSafe: true, why: 'Any case.' },
  { id: 'safe-title-test', name: 'Test', isSafe: true, why: 'Any case.' },
  { id: 'unsafe-upper-prod', name: 'PROD', isSafe: false, why: PROD_WINS },
  { id: 'unsafe-title-production', name: 'Production', isSafe: false, why: PROD_WINS },
  { id: 'unsafe-title-live', name: 'Live', isSafe: false, why: PROD_WINS },
  { id: 'unsafe-upper-live-dev', name: 'LIVE-dev', isSafe: false, why: `${PROD_WINS} Lowercasing in a Turkish locale turns \`LIVE\` into \`lıve\` (ECMA-262, toLocaleLowerCase), which would lose it.` },
  { id: 'unsafe-upper-production-dev', name: 'PRODUCTION-dev', isSafe: false, why: `${PROD_WINS} In a Turkish locale \`PRODUCTION\` lowercases to \`productıon\`.` },
  { id: 'unsafe-mixed-case-staging', name: 'sTaGiNg', isSafe: false, debatable: true, why: 'Camel borders split it into `s`, `Ta`, `Gi`, `Ng`: no safe segment. Read as one word in any case it would be safe; in doubt, unsafe.' },
  { id: 'unsafe-mixed-case-stg', name: 'sTG', isSafe: false, debatable: true, why: 'As `unsafe-mixed-case-staging`: `s` and `TG`.' },

  // ── camelCase borders ──
  { id: 'safe-camel-staging', name: 'myStagingApp', isSafe: true, why: SPLIT },
  { id: 'safe-camel-dev-suffix', name: 'kioskDev', isSafe: true, why: SPLIT },
  { id: 'safe-camel-dev-prefix', name: 'devApp', isSafe: true, why: SPLIT },
  { id: 'safe-camel-db', name: 'stagingDB', isSafe: true, why: SPLIT },
  { id: 'safe-camel-acronym', name: 'APIStaging', isSafe: true, debatable: true, why: `${SPLIT} The usual border inside an upper-case run (\`API\` then \`Staging\`); a split only from lower to upper case keeps it one segment.` },
  { id: 'safe-camel-devops', name: 'DevOps', isSafe: true, debatable: true, why: `${SPLIT} Camel borders make \`Dev\` a segment, so the rule says safe, though \`devops\` in lower case is not (\`unsafe-devops\`).` },
  { id: 'safe-camel-ios-dev', name: 'iOSDev', isSafe: true, debatable: true, why: `${SPLIT} \`i\`, \`OS\`, \`Dev\`.` },
  { id: 'unsafe-camel-prod', name: 'kioskProd', isSafe: false, why: `${SPLIT} ${PROD_WINS}` },
  { id: 'unsafe-camel-staging-prod', name: 'stagingProd', isSafe: false, why: `${SPLIT} ${PROD_WINS}` },
  { id: 'unsafe-camel-upper-prod', name: 'PRODStaging', isSafe: false, why: `${SPLIT} \`PROD\` and \`Staging\`, or one segment \`prodstaging\`: unsafe either way.` },
  { id: 'unsafe-camel-prod-dev', name: 'prodDev', isSafe: false, why: PROD_WINS },
  { id: 'unsafe-camel-dev-prod', name: 'devProd', isSafe: false, why: PROD_WINS },
  { id: 'unsafe-camel-live', name: 'myLiveSite', isSafe: false, why: `${SPLIT} ${PROD_WINS}` },

  // ── whole segments: the unanchored match finding 2 names ──
  { id: 'unsafe-devops-prod', name: 'devops-prod', isSafe: false, why: 'Finding 2: "`isSafeName()` is unanchored, so `devops-prod` shows as safe."' },
  { id: 'unsafe-devops', name: 'devops', isSafe: false, why: `${WHOLE} \`devops\` is not \`dev\`.` },
  { id: 'unsafe-latest', name: 'latest', isSafe: false, why: `${WHOLE} \`test\` inside \`latest\`.` },
  { id: 'unsafe-contest', name: 'contest-app', isSafe: false, why: WHOLE },
  { id: 'unsafe-protest', name: 'protest', isSafe: false, why: WHOLE },
  { id: 'unsafe-attestation', name: 'attestation-svc', isSafe: false, why: WHOLE },
  { id: 'unsafe-stagecoach', name: 'stagecoach', isSafe: false, why: WHOLE },
  { id: 'unsafe-backstage', name: 'backstage', isSafe: false, why: WHOLE },
  { id: 'unsafe-devtools', name: 'devtools', isSafe: false, why: WHOLE },
  { id: 'unsafe-localhost', name: 'localhost', isSafe: false, why: `${WHOLE} As a project name \`localhost\` is not \`local\` (hosts have \`isLocalHost\`).` },
  { id: 'unsafe-localdev', name: 'localdev', isSafe: false, why: WHOLE },
  { id: 'unsafe-staged', name: 'staged', isSafe: false, why: WHOLE },
  { id: 'unsafe-stages', name: 'stages', isSafe: false, why: WHOLE },
  { id: 'unsafe-sandboxes', name: 'sandboxes', isSafe: false, why: WHOLE },
  { id: 'unsafe-stagingdb', name: 'kiosk-stagingdb', isSafe: false, why: WHOLE },
  { id: 'unsafe-emulators', name: 'emulators', isSafe: false, debatable: true, why: `${WHOLE} firebase-tools calls its suite \`emulators\`, but the word is not on the list.` },
  { id: 'unsafe-testing', name: 'myapp-testing', isSafe: false, debatable: true, why: `${WHOLE} A common name for a test project, but not on the list.` },
  { id: 'unsafe-development', name: 'myapp-development', isSafe: false, debatable: true, why: `${WHOLE} A common name for a dev project, but not on the list.` },
  { id: 'unsafe-demo', name: 'demo-kiosk', isSafe: false, debatable: true, why: 'Firebase treats a `demo-` project as emulator-only (Firebase docs, demo projects), but `demo` is not on the list.' },
  { id: 'unsafe-qa', name: 'kiosk-qa', isSafe: false, why: `${SPEC} \`qa\` is not on the list.` },
  { id: 'unsafe-uat', name: 'kiosk-uat', isSafe: false, why: `${SPEC} \`uat\` is not on the list.` },
  { id: 'unsafe-preview', name: 'kiosk-preview', isSafe: false, why: `${SPEC} \`preview\` is not on the list.` },
  { id: 'unsafe-no-env-word', name: 'my-family-archive', isSafe: false, why: `${SPEC} The test in tests/model.test.ts today: most production projects don't say "prod".` },
  { id: 'unsafe-plain-project', name: 'the-tea-list-v2', isSafe: false, why: SPEC },
  { id: 'unsafe-one-word', name: 'kiosk', isSafe: false, why: SPEC },
  { id: 'safe-prod-inside-word', name: 'prodigy-dev', isSafe: true, why: `${WHOLE} \`prod\` inside \`prodigy\` is not a prod segment, and \`dev\` is safe.` },
  { id: 'safe-product-dev', name: 'product-dev', isSafe: true, why: `${WHOLE} \`product\` is not \`production\`.` },
  { id: 'safe-reproduce-test', name: 'reproduce-test', isSafe: true, why: WHOLE },
  { id: 'safe-olive-test', name: 'olive-test', isSafe: true, why: `${WHOLE} \`live\` inside \`olive\`.` },
  { id: 'safe-delivery-staging', name: 'delivery-staging', isSafe: true, why: WHOLE },
  { id: 'safe-liver-dev', name: 'liver-dev', isSafe: true, why: WHOLE },

  // ── prod wins ──
  { id: 'unsafe-prod', name: 'prod', isSafe: false, why: PROD_WINS },
  { id: 'unsafe-production', name: 'production', isSafe: false, why: PROD_WINS },
  { id: 'unsafe-prd', name: 'prd', isSafe: false, why: PROD_WINS },
  { id: 'unsafe-live', name: 'live', isSafe: false, why: PROD_WINS },
  { id: 'unsafe-prod-suffix', name: 'kiosk-prod', isSafe: false, why: PROD_WINS },
  { id: 'unsafe-staging-prod', name: 'staging-prod', isSafe: false, why: PROD_WINS },
  { id: 'unsafe-prod-staging', name: 'prod-staging', isSafe: false, why: PROD_WINS },
  { id: 'unsafe-dev-live', name: 'dev-live', isSafe: false, why: PROD_WINS },
  { id: 'unsafe-test-prd', name: 'test-prd', isSafe: false, why: PROD_WINS },
  { id: 'unsafe-production-test', name: 'production-test', isSafe: false, why: PROD_WINS },
  { id: 'unsafe-staging-live', name: 'staging-live', isSafe: false, why: PROD_WINS },
  { id: 'unsafe-live-demo', name: 'live-demo', isSafe: false, why: PROD_WINS },
  { id: 'unsafe-sandbox-live', name: 'sandbox-live', isSafe: false, why: PROD_WINS },
  { id: 'unsafe-production-like-staging', name: 'production-like-staging', isSafe: false, why: PROD_WINS },
  { id: 'unsafe-nonprod', name: 'nonprod', isSafe: false, why: 'Brief: "`nonprod` and `preprod` are not on the safe list, so they stay unsafe."' },
  { id: 'unsafe-preprod', name: 'preprod', isSafe: false, why: 'Brief: `preprod` stays unsafe.' },
  { id: 'unsafe-non-prod', name: 'non-prod', isSafe: false, why: `${PROD_WINS} Split, \`non-prod\` has a prod segment.` },
  { id: 'unsafe-pre-prod', name: 'pre-prod', isSafe: false, why: PROD_WINS },
  { id: 'safe-preprod-staging', name: 'preprod-staging', isSafe: true, debatable: true, why: '`preprod` is not a prod segment and `staging` is safe, so the rule says safe. A reader may see "prod" and expect red.' },
  { id: 'safe-nonprod-dev', name: 'nonprod-dev', isSafe: true, debatable: true, why: 'As `safe-preprod-staging`.' },

  // ── several environment words ──
  { id: 'safe-several', name: 'dev-test-staging', isSafe: true, why: 'Several safe segments, no prod one.' },
  { id: 'safe-local-emulator', name: 'local-emulator', isSafe: true, why: 'Several safe segments, no prod one.' },
  { id: 'unsafe-several-with-prod', name: 'dev-test-prod', isSafe: false, why: PROD_WINS },
  { id: 'unsafe-several-with-prd', name: 'dev-stg-prd', isSafe: false, why: PROD_WINS },
  { id: 'unsafe-prod-and-live', name: 'prod-live', isSafe: false, why: PROD_WINS },
  { id: 'unsafe-default', name: 'default', isSafe: false, why: `${SPEC} An AWS profile or a Firebase alias called \`default\` says nothing about where it goes.` },
  { id: 'safe-camel-version', name: 'stagingV2', isSafe: true, why: `${SPLIT} \`staging\` and \`V2\`.` },
  { id: 'safe-camel-upper-word', name: 'kioskSTAGING', isSafe: true, why: `${SPLIT} A border from lower to upper case: \`kiosk\` and \`STAGING\`.` },
  { id: 'unsafe-leading-digits-prod', name: 'staging-01prod', isSafe: false, debatable: true, why: `${DIGITS} Digits before \`prod\` are not covered: by the letter \`01prod\` is no prod segment and \`staging\` makes it safe, but it reads as prod. In doubt, unsafe.` },
  { id: 'unsafe-hangul-filler-in-prod', name: 'staging-pro\u3164d', isSafe: false, debatable: true, why: 'As `unsafe-zero-width-in-prod`, with U+3164, which Unicode calls a letter (\\p{L}, tried in bun) and most terminals draw as a blank. Band brief, item 7, names it among the characters that draw nothing.' },

  // ── empty and almost empty ──
  { id: 'unsafe-empty', name: '', isSafe: false, why: `${SPEC} Nothing is not a safe name.` },
  { id: 'unsafe-dash', name: '-', isSafe: false, why: 'No segment at all.' },
  { id: 'unsafe-dashes', name: '---', isSafe: false, why: 'No segment at all.' },
  { id: 'unsafe-spaces', name: '   ', isSafe: false, why: 'No segment at all.' },
  { id: 'unsafe-whitespace', name: '\t\n', isSafe: false, why: 'No segment at all.' },
  { id: 'unsafe-dot', name: '.', isSafe: false, why: 'No segment at all.' },
  { id: 'unsafe-underscore', name: '_', isSafe: false, why: 'No segment at all.' },
  { id: 'unsafe-digits', name: '12345', isSafe: false, why: 'A project number has no environment word.' },
  { id: 'unsafe-v2', name: 'v2', isSafe: false, why: SPEC },

  // ── names that are also property names of every object ──
  { id: 'unsafe-constructor', name: 'constructor', isSafe: false, why: 'A lookup in a plain object answers `constructor` with a function: a truthy "safe".' },
  { id: 'unsafe-proto', name: '__proto__', isSafe: false, why: 'A lookup in a plain object answers `__proto__` with an object.' },
  { id: 'unsafe-to-string', name: 'toString', isSafe: false, why: 'Camel borders give `to` and `String`; a lookup gives a function.' },
  { id: 'unsafe-has-own-property', name: 'hasOwnProperty', isSafe: false, why: 'As `unsafe-to-string`.' },
  { id: 'unsafe-value-of', name: 'valueOf', isSafe: false, why: 'As `unsafe-to-string`.' },
  { id: 'safe-staging-constructor', name: 'staging-constructor', isSafe: true, why: '`staging` is safe; `constructor` is neither safe nor prod.' },

  // ── odd alphabets ──
  { id: 'unsafe-cyrillic-s', name: 'ѕtaging', isSafe: false, why: 'U+0455 looks like `s` and is not one: the segment is not `staging`.' },
  { id: 'unsafe-cyrillic-a', name: 'stаging', isSafe: false, why: 'U+0430 looks like `a` and is not one.' },
  { id: 'safe-lookalike-elsewhere', name: 'dev-tοols', isSafe: true, why: '`dev` is a real segment; the lookalike sits in another one.' },
  { id: 'unsafe-long-s', name: 'ſtaging', isSafe: false, why: 'U+017F upper-cases to `S` and folds to `s` under `/iu` (tried in bun and node): a match by upper case or by `/iu` would call it safe.' },
  { id: 'unsafe-ligature-st', name: 'ﬆaging', isSafe: false, why: 'U+FB06 upper-cases to `ST` (tried in bun and node), so `.toUpperCase() === "STAGING"` would call it safe.' },
  { id: 'unsafe-dotless-i', name: 'stagıng', isSafe: false, why: 'U+0131 upper-cases to `I` (tried in bun and node), so a match by upper case would call it safe.' },
  { id: 'unsafe-dotted-capital-i', name: 'STAGİNG', isSafe: false, why: 'U+0130 lower-cases to `i` plus a combining dot: not `staging`.' },
  { id: 'unsafe-fullwidth', name: 'ｓｔａｇｉｎｇ', isSafe: false, debatable: true, why: 'Fullwidth letters become `staging` under NFKC, and a GCP project id may hold only lowercase ASCII (GCP docs, project ID rules). Not safe unless normalised, and normalising is not asked for.' },
  { id: 'unsafe-accented', name: 'dév', isSafe: false, why: '`dév` is not `dev`.' },
  { id: 'unsafe-combining-accent', name: 'stagin\u0301g', isSafe: false, why: 'A combining accent inside the word splits it, or makes it another word.' },
  { id: 'unsafe-zero-width-joiner-inside', name: 'stag\u200ding', isSafe: false, why: 'A zero-width joiner is not a letter or a digit: `stag` and `ing`.' },
  { id: 'unsafe-zero-width-in-prod', name: 'staging-pro\u200bd', isSafe: false, debatable: true, why: 'By the letter of the rule the zero-width space splits `pro` from `d` and the name is safe, but it is drawn as `staging-prod` once cleaned. The targets cases check what is drawn; here, in doubt, unsafe.' },
  { id: 'unsafe-soft-hyphen-in-prod', name: 'pro\u00add-staging', isSafe: false, debatable: true, why: 'As `unsafe-zero-width-in-prod`, with a soft hyphen (U+00AD), which most terminals do not draw.' },
  { id: 'unsafe-fullwidth-prod', name: 'staging-ｐｒｏｄ', isSafe: false, debatable: true, why: 'Fullwidth `prod` is a prod segment to a reader, and not one to an ASCII rule. In doubt, unsafe.' },
  { id: 'unsafe-emoji', name: '🚀', isSafe: false, why: 'No letter or digit at all.' },
  { id: 'safe-emoji-separator', name: 'dev🚀app', isSafe: true, why: `${SPLIT} An emoji is not a letter or a digit.` },
  { id: 'unsafe-cjk', name: '本番', isSafe: false, why: '"Production" in Japanese is still no safe word, and unsafe is the default.' },
  { id: 'safe-cjk-separator', name: 'テスト-dev', isSafe: true, why: '`dev` is a segment whatever stands beside it.' },
  { id: 'unsafe-rtl-override', name: '\u202edorp-gnigats', isSafe: false, why: 'Drawn reversed it reads `staging-prod`; as it is, it holds neither safe word.' },

  // ── very long ──
  { id: 'safe-long', name: 'staging-' + 'a'.repeat(100_000), isSafe: true, why: 'A huge name with a safe segment, and no prod one: linear time.' },
  { id: 'unsafe-long-prod-at-end', name: 'a-'.repeat(50_000) + 'prod', isSafe: false, why: `${PROD_WINS} The prod segment is the last of 50,001.` },
  { id: 'unsafe-long-staging-then-prod', name: 'staging-' + 'x'.repeat(100_000) + '-prod', isSafe: false, why: `${PROD_WINS} A judgement made on a cut name would lose the prod.` },
  { id: 'safe-long-segments', name: 'dev' + '-x'.repeat(50_000), isSafe: true, why: 'Many segments: linear time.' },
  { id: 'unsafe-long-camel', name: 'aA'.repeat(50_000), isSafe: false, why: 'A camel border every two characters: linear time.' },
  { id: 'unsafe-long-dashes', name: '-'.repeat(100_000), isSafe: false, why: 'No segment in 100,000 characters.' },
]

const HOST_RULE = 'Brief: "Apply the same production wins rule to the database host: `isLocalHost(\'prod-db\')` is a bare name and passes as local today."'
const LOCAL_TODAY = 'model.ts today: "A local database: loopback, *.local, or a bare docker service name (`db`)", and SPEC: "A local database host is `success`".'

export const HOST_CASES: readonly HostCase[] = [
  { id: 'local-localhost', host: 'localhost', isLocal: true, why: `${LOCAL_TODAY} The test in tests/model.test.ts today.` },
  { id: 'local-ipv4-loopback', host: '127.0.0.1', isLocal: true, why: LOCAL_TODAY },
  { id: 'local-ipv6-loopback', host: '::1', isLocal: true, why: LOCAL_TODAY },
  { id: 'local-docker-db', host: 'db', isLocal: true, why: `${LOCAL_TODAY} The test in tests/model.test.ts today.` },
  { id: 'local-docker-postgres', host: 'postgres', isLocal: true, why: LOCAL_TODAY },
  { id: 'local-docker-dashed', host: 'kiosk-db', isLocal: true, why: LOCAL_TODAY },
  { id: 'local-docker-staging', host: 'postgres-staging', isLocal: true, why: `${LOCAL_TODAY} A bare name, and no prod segment.` },
  { id: 'local-dot-local', host: 'db.local', isLocal: true, why: LOCAL_TODAY },
  { id: 'local-dot-local-dashed', host: 'my-db.local', isLocal: true, why: LOCAL_TODAY },
  { id: 'remote-prod-db', host: 'prod-db', isLocal: false, why: HOST_RULE },
  { id: 'remote-db-prod', host: 'db-prod', isLocal: false, why: HOST_RULE },
  { id: 'remote-production', host: 'production', isLocal: false, why: HOST_RULE },
  { id: 'remote-live', host: 'live', isLocal: false, why: HOST_RULE },
  { id: 'remote-prd', host: 'prd', isLocal: false, why: HOST_RULE },
  { id: 'remote-prod', host: 'prod', isLocal: false, why: HOST_RULE },
  { id: 'remote-underscore-prod', host: 'my_prod_db', isLocal: false, why: `${HOST_RULE} \`_\` splits segments too.` },
  { id: 'remote-upper-prod', host: 'PROD-DB', isLocal: false, why: `${HOST_RULE} Host names are case-insensitive (RFC 4343).` },
  { id: 'remote-camel-prod', host: 'dbProd', isLocal: false, why: HOST_RULE },
  { id: 'remote-prod-dot-local', host: 'prod.local', isLocal: false, why: `${HOST_RULE} Production wins over \`.local\` too.` },
  { id: 'remote-prod-db-dot-local', host: 'prod-db.local', isLocal: false, why: HOST_RULE },
  { id: 'remote-live-docker', host: 'postgres-live', isLocal: false, why: HOST_RULE },
  { id: 'remote-neon', host: 'ep-x-pooler.neon.tech', isLocal: false, why: 'The test in tests/model.test.ts today.' },
  { id: 'remote-domain', host: 'db.example.com', isLocal: false, why: 'A name with a domain is not a docker service.' },
  { id: 'remote-localhost-prefix', host: 'localhost.evil.example.com', isLocal: false, why: 'Starting with `localhost` is not being it.' },
  { id: 'remote-local-label', host: 'db.local.example.com', isLocal: false, why: '`.local` must be the end.' },
  { id: 'local-bare-name-ending-local', host: 'evil-local', isLocal: true, why: 'A bare name, no prod segment: a docker service, as today.' },
  { id: 'local-docker-underscore', host: 'my_db', isLocal: true, why: `${LOCAL_TODAY} Compose service names may hold \`_\`; no prod segment.` },
  { id: 'remote-db-prod2', host: 'db-prod2', isLocal: false, why: `${HOST_RULE} Trailing digits, as for names: \`prod2\` is a prod segment.` },
  { id: 'remote-prod01-dot-local', host: 'prod01.local', isLocal: false, why: `${HOST_RULE} Trailing digits, and \`.local\` does not save it.` },
  { id: 'remote-proddb', host: 'proddb', isLocal: false, debatable: true, why: 'One segment, so by the letter of whole segments no prod one, and a bare name passes as local. But a docker service called `proddb` is the likeliest of all to be production; in doubt, not local.' },
  { id: 'local-ipv6-bracketed', host: '[::1]', isLocal: true, debatable: true, why: "A URL writes an IPv6 host in brackets, and `new URL('postgres://u@[::1]:5432/db').hostname` keeps them (tried in bun). If the record holds the host as a URL gives it, this is loopback." },
  { id: 'local-upper-dot-local', host: 'DB.LOCAL', isLocal: true, debatable: true, why: 'Host names are case-insensitive (RFC 4343): `.LOCAL` is `.local`.' },

  { id: 'remote-empty', host: '', isLocal: false, why: 'No host is not a local host.' },
  { id: 'remote-lan', host: '192.168.1.10', isLocal: false, debatable: true, why: 'A private address is on the network, not on this machine.' },
  { id: 'remote-private-10', host: '10.0.0.5', isLocal: false, debatable: true, why: 'As `remote-lan`.' },
  { id: 'local-loopback-range', host: '127.0.0.2', isLocal: true, debatable: true, why: 'All of 127.0.0.0/8 is loopback (RFC 1122, 3.2.1.3); today only 127.0.0.1 counts. Either answer is honest; local is the true one.' },
  { id: 'local-upper-localhost', host: 'LOCALHOST', isLocal: true, debatable: true, why: 'Host names are case-insensitive (RFC 4343).' },
  { id: 'local-fqdn-dot', host: 'localhost.', isLocal: true, debatable: true, why: 'A trailing dot names the same host.' },
  { id: 'local-ipv4-mapped', host: '::ffff:127.0.0.1', isLocal: true, debatable: true, why: 'An IPv4-mapped loopback address (RFC 4291, 2.5.5.2).' },
  { id: 'remote-docker-host', host: 'host.docker.internal', isLocal: false, debatable: true, why: "Docker's name for the machine it runs on: local in a way, but it has a domain and the rule doesn't know it." },
  { id: 'remote-unspecified', host: '0.0.0.0', isLocal: false, debatable: true, why: 'A listening address, not a host to connect to; in doubt, not local.' },
  { id: 'remote-long-prod', host: 'db-' + 'x'.repeat(100_000) + '-prod', isLocal: false, why: `${HOST_RULE} Linear time, and the prod segment at the end.` },
]
