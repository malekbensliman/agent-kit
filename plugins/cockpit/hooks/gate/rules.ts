// What the gate asks about: deploys, migrations, pushes to main and publishes,
// as a table that reads like one. It judges the programs a command really runs
// (calls.ts), not its text, and it only ever says "ask": what runs is the
// person's to allow.
//
// No `$` here. What a rule can't know from the command (the branch git is on,
// the project gcloud reads) the gate works out afterwards (resolve.ts).
import { mask, plain } from '../model'
import { coverTokens } from '../shared/secrets'
import { INTERPRETERS, packageBin, programName, readCalls, sqliteDots } from './calls'
import { AWKS, scriptRuns, SEDS } from './make'
import { actOfName, asProgram, count, mentionsIn, mentionsOf, nameParts, scanWords, spoken, unaccounted } from './mentions'
import type { Mention, Watched } from './mentions'
import type { Call, Calls } from './calls'
import { byHost, saysProduction } from './target'

export type Kind = 'Firebase' | 'Google Cloud' | 'Migrations' | 'Pushes to main' | 'Publishes' | 'Other deploys' | 'Tasks' | 'MCP tools' | 'Unreadable'

/** Whose target a rule names, which says how the gate works it out. */
export type TargetKind =
  | 'firebase' // a Firebase project: -P/--project, else the folder's .firebaserc
  | 'gcloud' // a Google Cloud project: --project, CLOUDSDK_CORE_PROJECT=, else gcloud under the session record
  | 'db' // a database host: DATABASE_URL= and --url, else the session record's DB_HOST
  | 'git' // a branch of a remote: the refspec, else what git says
  | 'github' // a GitHub repository: -R/--repo, else the folder's remote
  | 'registry' // where a package goes: --registry and friends, else the public one
  | 'host' // a hosting service's app, project or environment, from its flags
  | 'task' // what a task's own name says (`deploy:prod`)
  | 'local' // nothing outside this machine changes
  | 'aws' // an AWS profile: --profile, AWS_PROFILE=, else the session record
  | 'none' // nothing the gate can name

export type Hints = {
  project?: string
  account?: string
  configuration?: string
  host?: string
  registry?: string
  environment?: string
  name?: string
  repo?: string
  /** `firebase --config path/firebase.json`: the file that says where the project's root is. */
  config?: string
  /** What a task's arguments name: `./deploy.sh production`. */
  argument?: string
  /** An MCP server's call: its environment is the server's, not the session's record. */
  isMcp?: boolean
  /** A word of the command that says production, whatever its target is called: `--config fly.production.toml`, `ENV=prod`. */
  says?: string
  /** Why the command's own variables don't say where it goes: "its DATABASE_URL comes from an expansion". */
  unread?: string
  /** Why no target it reaches is safe: the task runner around it loads an environment the cockpit can't read. */
  aroundUnread?: string
  /** A file the command names for its target, to be read in place of the folder's default: `fly deploy -c fly.production.toml`. */
  file?: string
  /** Other database hosts the command sets beside the one named: `LOCAL_DATABASE_URL` beside `DATABASE_URL`. */
  alsoHosts?: string[]
}

export type PushPlan = {
  remote?: string
  /** Destination branches the refspecs name, `refs/heads/` dropped. */
  dests: string[]
  /** `--all`, `--branches`, `--mirror` or a wildcard: every branch, main among them. */
  isEvery: boolean
  /** No refspec, or `HEAD`: the branch git is on decides. */
  isCurrent: boolean
  isDelete: boolean
  isForce: boolean
  /** `git -c push.default=matching push`: the `push.*`, `remote.*` and `branch.*` pairs the command sets for itself, in order. */
  config?: [string, string][]
  /** `--config-env=remote.origin.push=X`: one of those keys set from a variable the cockpit can't read. */
  hasUnreadConfig?: boolean
}

export type Finding = {
  kind: Kind
  /** What it does, as the start of a sentence, ending where the target goes: "Deploys to". */
  does: string
  target: TargetKind
  hints: Hints
  call: Call
  /** It changes little (a dry run that may still turn on an API): asked plainly, never typed. */
  isMinor: boolean
  /** What else it changes, in a few words: "only hosting", "force". */
  change?: string
  /** A push whose destination git has to say. */
  push?: PushPlan
  /** The rule that matched, as the table spells it: `firebase deploy`, `git push`. */
  rule: string
  /**
   * Where a task named for it is written, to read what it runs: `npm` and
   * `deploy`, `script` and its path. `hooks` are the package scripts a verb of
   * npm's own runs (`preversion`, `version`, `postversion`); a name of '' is
   * the runner's default task (`make`, `just`).
   */
  task?: { runner: string; name: string; hooks?: string[]; isShell?: boolean }
  /** The word to type when the target can't be named. */
  word: string
  /**
   * A task whose name says nothing (`npm run build`): asked about only for what
   * its body does, once read (bodies.ts), and dropped where it does nothing the
   * gate asks about or can't be read.
   */
  isQuiet?: boolean
}

// ── the table ────────────────────────────────────────────────────────────────
//
// One row per command that changes something outside this machine. A row reads
// `program words`: what it does, whose target it names.
//
//   words   the subcommand after the program's own options; `a|b` is either,
//           `*` any text inside a word. `{1}` in `does` is the next word.
//   unless  flags under which it changes nothing: not asked.
//   minor   flags under which it changes little: asked, never typed.
//   needs   a flag it must carry to change anything (`docker build --push`).
//   where   'anywhere': the words may stand among other positionals (gcloud's
//           `alpha`, `beta` and groups).
//
// `--help` and `-h` change nothing anywhere.

type Row = {
  kind: Kind
  program: string
  words: string
  does: string
  target: TargetKind
  unless?: string[]
  minor?: string[]
  /** What it does under a `minor` flag. */
  minorDoes?: string
  needs?: string[]
  /** Its last word must match: an upload's destination (`s3://`, `gs://`). */
  lastArg?: RegExp
  where?: 'anywhere'
}

const row = (kind: Kind, program: string, words: string, does: string, target: TargetKind, extra: Partial<Row> = {}): Row => ({ kind, program, words, does, target, ...extra })

const DRY = ['--dry-run', '--dryrun']

// prettier-ignore
export const RULES: readonly Row[] = [
  //  kind               program        words                                          does                                              target
  row('Firebase',        'firebase',    'deploy',                                      'Deploys to',                                     'firebase', { minor: ['--dry-run'], minorDoes: 'Dry-runs a deploy, which may still turn on APIs, on' }),
  row('Firebase',        'firebase',    'apphosting:rollouts:create',                  'Rolls out App Hosting backend {1} on',           'firebase'),
  row('Firebase',        'firebase',    'hosting:clone',                               'Copies a Hosting release onto a live site of',   'firebase'),
  row('Firebase',        'firebase',    'hosting:channel:deploy',                      'Deploys Hosting channel {1} on',                 'firebase'),
  row('Firebase',        'firebase',    'hosting:disable',                             'Takes the Hosting site offline on',              'firebase'),
  row('Firebase',        'firebase',    'functions:delete',                            'Deletes Cloud Functions {1} on',                 'firebase'),
  row('Firebase',        'firebase',    'firestore:delete',                            'Deletes Firestore data on',                      'firebase'),
  row('Firebase',        'firebase',    'apphosting:backends:delete',                  'Deletes App Hosting backend {1} on',             'firebase'),
  row('Firebase',        'firebase',    'database:remove',                             'Deletes Realtime Database data on',              'firebase'),
  row('Firebase',        'firebase',    'database:set|database:update|database:push',  'Writes to the Realtime Database of',             'firebase'),
  row('Firebase',        'firebase',    'remoteconfig:rollback',                       'Rolls Remote Config back on',                    'firebase'),
  row('Firebase',        'firebase',    'functions:config:set|functions:config:unset', 'Changes Cloud Functions config on',              'firebase'),
  row('Firebase',        'firebase',    'functions:secrets:set|functions:secrets:destroy|apphosting:secrets:set|apphosting:secrets:grantaccess', 'Changes a secret, or who can read it, on', 'firebase'),
  row('Firebase',        'firebase',    'auth:import',                                 'Writes users into Firebase Auth on',             'firebase'),
  row('Firebase',        'firebase',    'ext:install|ext:uninstall|ext:update|ext:configure', 'Changes extensions on',                   'firebase'),
  row('Firebase',        'firebase',    'appdistribution:distribute',                  'Sends a build to testers from',                  'firebase'),
  row('Migrations',      'firebase',    'dataconnect:sql:migrate|dataconnect:sql:setup', 'Migrates the Data Connect database of',        'firebase'),
  row('Firebase',        'firebase',    '*:delete|*:bulkdelete|*:destroy|*:remove|*:disable|*:prune', 'Deletes or turns off something on', 'firebase'),

  row('Google Cloud',    'gcloud',      'run deploy',                                  'Deploys Cloud Run service {1} to',               'gcloud', { where: 'anywhere' }),
  row('Google Cloud',    'gcloud',      'run services update-traffic',                 'Moves traffic of Cloud Run service {1} on',      'gcloud', { where: 'anywhere' }),
  row('Google Cloud',    'gcloud',      'run services update|run services replace',    'Changes Cloud Run service {1} on',               'gcloud', { where: 'anywhere' }),
  row('Google Cloud',    'gcloud',      'run services delete',                         'Deletes Cloud Run service {1} on',               'gcloud', { where: 'anywhere' }),
  row('Google Cloud',    'gcloud',      'run services set-iam-policy|run services add-iam-policy-binding|run services remove-iam-policy-binding', 'Changes who can call Cloud Run service {1} on', 'gcloud', { where: 'anywhere' }),
  row('Google Cloud',    'gcloud',      'run jobs deploy|run jobs create|run jobs update|run jobs replace', 'Deploys Cloud Run job {1} to',   'gcloud', { where: 'anywhere' }),
  row('Google Cloud',    'gcloud',      'run worker-pools deploy|run worker-pools update|run worker-pools replace', 'Deploys Cloud Run worker pool {1} to', 'gcloud', { where: 'anywhere' }),
  row('Google Cloud',    'gcloud',      'run jobs execute',                            'Runs Cloud Run job {1} on',                      'gcloud', { where: 'anywhere' }),
  row('Google Cloud',    'gcloud',      'run compose up',                              'Deploys a compose project to Cloud Run on',      'gcloud', { where: 'anywhere' }),
  row('Google Cloud',    'gcloud',      'functions deploy',                            'Deploys Cloud Function {1} to',                  'gcloud', { where: 'anywhere' }),
  row('Google Cloud',    'gcloud',      'app deploy',                                  'Deploys App Engine to',                          'gcloud', { where: 'anywhere' }),
  row('Google Cloud',    'gcloud',      'app services set-traffic|app versions migrate|app versions start|app versions stop', 'Changes App Engine traffic on', 'gcloud', { where: 'anywhere' }),
  row('Google Cloud',    'gcloud',      'builds submit',                               'Builds and ships with Cloud Build on',           'gcloud', { where: 'anywhere' }),
  row('Google Cloud',    'gcloud',      'builds triggers run',                         'Starts Cloud Build trigger {1} on',              'gcloud', { where: 'anywhere' }),
  row('Google Cloud',    'gcloud',      'deploy releases create|deploy releases promote|deploy rollouts advance|deploy rollouts approve|deploy rollouts retry|deploy apply', 'Rolls out with Cloud Deploy on', 'gcloud', { where: 'anywhere' }),
  row('Migrations',      'gcloud',      'sql import',                                  'Imports into a Cloud SQL database on',           'gcloud', { where: 'anywhere' }),
  row('Google Cloud',    'gcloud',      'sql instances patch|sql instances restart|sql instances restore-backup', 'Changes Cloud SQL instance {1} on', 'gcloud', { where: 'anywhere' }),
  row('Google Cloud',    'gcloud',      'secrets versions add|secrets versions destroy|secrets versions disable|secrets add-iam-policy-binding', 'Changes a secret, or who can read it, on', 'gcloud', { where: 'anywhere' }),
  row('Google Cloud',    'gcloud',      'storage rm',                                  'Deletes from Cloud Storage on',                  'gcloud', { where: 'anywhere' }),
  row('Google Cloud',    'gcloud',      '* delete',                                    'Deletes a Google Cloud resource on',             'gcloud', { where: 'anywhere' }),
  row('Google Cloud',    'gsutil',      'rm',                                          'Deletes from Cloud Storage on',                  'gcloud'),
  row('Google Cloud',    'gsutil',      'rsync|cp|mv',                                 'Uploads to Cloud Storage on',                    'gcloud', { lastArg: /^gs:\/\// }),
  row('Google Cloud',    'gcloud',      'storage cp|storage rsync|storage mv',         'Uploads to Cloud Storage on',                    'gcloud', { where: 'anywhere', lastArg: /^gs:\/\// }),

  row('Migrations',      'drizzle-kit', 'push|push:*',                                 'Pushes the schema to the database at',           'db'),
  row('Migrations',      'drizzle-kit', 'migrate',                                     'Runs migrations on the database at',             'db'),
  row('Migrations',      'drizzle-kit', 'drop',                                        'Deletes generated migration files (drizzle-kit drop)', 'local'),
  row('Migrations',      'alembic',     'upgrade|downgrade|stamp',                     'Runs alembic {0} {1} on the database at',        'db', { unless: ['--sql'] }),
  row('Migrations',      'flask',       'db upgrade|db downgrade|db stamp',            'Runs migrations (flask db) on the database at',  'db', { unless: ['--sql'] }),
  // `migrate dev --create-only` writes a migration file and applies nothing.
  row('Migrations',      'prisma',      'migrate deploy|migrate dev|migrate reset|migrate resolve', 'Runs prisma migrate on the database at', 'db', { unless: ['--create-only'] }),
  row('Migrations',      'prisma',      'db push|db execute',                          'Changes the schema of the database at',          'db'),
  row('Migrations',      'manage.py',   'migrate|flush',                               'Runs Django migrations on the database at',      'db'),
  row('Migrations',      'django-admin','migrate|flush',                               'Runs Django migrations on the database at',      'db'),
  row('Migrations',      'knex',        'migrate:latest|migrate:up|migrate:down|migrate:rollback', 'Runs knex migrations on the database at', 'db'),
  row('Migrations',      'sequelize',   'db:migrate|db:migrate:undo|db:migrate:undo:all|db:seed:all', 'Runs Sequelize migrations on the database at', 'db'),
  row('Migrations',      'sequelize-cli','db:migrate|db:migrate:undo|db:migrate:undo:all|db:seed:all', 'Runs Sequelize migrations on the database at', 'db'),
  row('Migrations',      'typeorm',     'migration:run|migration:revert|schema:sync|schema:drop', 'Runs TypeORM migrations on the database at', 'db'),
  row('Migrations',      'rails',       'db:migrate|db:rollback|db:schema:load|db:reset|db:drop|db:setup', 'Runs Rails migrations on the database at', 'db'),
  row('Migrations',      'rake',        'db:migrate|db:rollback|db:schema:load|db:reset|db:drop|db:setup', 'Runs Rails migrations on the database at', 'db'),
  row('Migrations',      'dbmate',      'up|migrate|rollback|down|drop',               'Runs dbmate on the database at',                 'db'),
  row('Migrations',      'goose',       'up|up-by-one|up-to|down|down-to|redo|reset',  'Runs goose migrations on the database at',       'db', { where: 'anywhere' }),
  row('Migrations',      'migrate',     'up|down|force|drop|goto',                     'Runs migrations on the database at',             'db', { where: 'anywhere' }),
  row('Migrations',      'supabase',    'db push|db reset|migration up|migration repair', 'Changes the Supabase database of',           'db'),
  row('Migrations',      'atlas',       'migrate apply|schema apply',                  'Changes the schema of the database at',          'db'),
  row('Migrations',      'sqlx',        'migrate run|migrate revert',                  'Runs sqlx migrations on the database at',        'db'),
  row('Migrations',      'diesel',      'migration run|migration revert|migration redo|database reset', 'Runs Diesel migrations on the database at', 'db'),
  row('Migrations',      'mikro-orm',   'migration:up|migration:down|schema:update|schema:drop', 'Runs MikroORM migrations on the database at', 'db'),
  row('Migrations',      'liquibase',   'update|rollback|drop-all',                    'Runs Liquibase on the database at',              'db'),
  row('Migrations',      'flyway',      'migrate|clean|undo|repair|baseline',          'Runs Flyway on the database at',                 'db'),
  row('Migrations',      'wrangler',    'd1 migrations apply|d1 execute',              'Changes the D1 database on',                     'host', { needs: ['--remote'] }),

  row('Migrations',      'dotnet',      'ef database update|ef database drop',         'Runs Entity Framework migrations on the database at', 'db'),
  row('Migrations',      'artisan',     'migrate|migrate:fresh|migrate:refresh|migrate:reset|migrate:rollback|migrate:install|db:wipe|db:seed', 'Runs Laravel migrations on the database at', 'db', { unless: ['--pretend'] }),

  row('Pushes to main',  'gh',          'pr merge',                                    'Merges pull request {1} into its base branch on', 'github'),
  row('Pushes to main',  'glab',        'mr merge|mr accept',                          'Merges merge request {1} into its target branch', 'none'),
  row('Pushes to main',  'git',         'subtree push',                                'Pushes a subtree to',                            'git'),

  row('Publishes',       'npm',         'publish',                                     'Publishes {name} to',                            'registry', { unless: DRY }),
  row('Publishes',       'npm',         'unpublish|deprecate|dist-tag add|dist-tag rm|dist-tag remove', 'Changes a published package on', 'registry', { unless: DRY }),
  row('Publishes',       'pnpm',        'publish',                                     'Publishes {name} to',                            'registry', { unless: DRY }),
  row('Publishes',       'yarn',        'publish',                                     'Publishes {name} to',                            'registry', { unless: DRY }),
  row('Publishes',       'bun',         'publish',                                     'Publishes {name} to',                            'registry', { unless: DRY }),
  row('Publishes',       'uv',          'publish',                                     'Publishes {name} to',                            'registry', { unless: DRY }),
  row('Publishes',       'poetry',      'publish',                                     'Publishes {name} to',                            'registry', { unless: DRY }),
  row('Publishes',       'twine',       'upload',                                      'Publishes {name} to',                            'registry'),
  row('Publishes',       'hatch',       'publish',                                     'Publishes {name} to',                            'registry'),
  row('Publishes',       'flit',        'publish',                                     'Publishes {name} to',                            'registry'),
  row('Publishes',       'pdm',         'publish',                                     'Publishes {name} to',                            'registry', { unless: DRY }),
  row('Publishes',       'cargo',       'publish|yank',                                'Publishes {name} to',                            'registry', { unless: [...DRY, '-n'] }),
  row('Publishes',       'cargo',       'release',                                     'Releases and publishes {name} to',               'registry', { needs: ['--execute', '-x'] }),
  row('Publishes',       'eas',         'update|submit',                               'Publishes an app update to',                     'host'),
  row('Publishes',       'deno',        'publish',                                     'Publishes {name} to',                            'registry', { unless: DRY }),
  row('Publishes',       'jsr',         'publish',                                     'Publishes {name} to',                            'registry', { unless: DRY }),
  row('Publishes',       'gem',         'push|yank',                                   'Publishes gem {1} to',                           'registry'),
  row('Publishes',       'docker',      'push|image push|compose push|manifest push',  'Pushes image {1} to',                            'registry'),
  row('Other deploys',   'docker',      'stack deploy|stack rm|service update|service create|service rm', 'Changes a swarm with docker', 'host'),
  row('Publishes',       'helm',        'push',                                        'Pushes chart {1} to',                            'registry'),
  row('Publishes',       'gh-pages',    '',                                            'Publishes a folder to GitHub Pages on',          'github', { unless: ['--version', '-V'] }),
  row('Publishes',       'mkdocs',      'gh-deploy',                                   'Publishes the docs to GitHub Pages on',          'github'),
  row('Publishes',       'nx',          'release|release publish|release version',     'Releases and publishes packages to',             'registry', { unless: ['--dry-run', '-d'] }),
  row('Publishes',       'docker',      'build|buildx build|buildx bake|image build',  'Builds and pushes an image to',                  'registry', { needs: ['--push'] }),
  row('Publishes',       'podman',      'push|manifest push',                          'Pushes image {1} to',                            'registry'),
  row('Publishes',       'buildah',     'push',                                        'Pushes image {1} to',                            'registry'),
  row('Publishes',       'vsce',        'publish|unpublish',                           'Publishes {name} to',                            'registry'),
  row('Publishes',       'ovsx',        'publish',                                     'Publishes {name} to',                            'registry'),
  row('Publishes',       'gh',          'release create|release upload|release delete|release edit', 'Publishes release {1} on', 'github', { minor: ['--draft', '-d'], minorDoes: 'Drafts release {1}, unpublished, on' }),
  row('Publishes',       'claude',      'plugin publish',                              'Publishes a plugin to',                          'registry'),
  row('Publishes',       'changeset',   'publish',                                     'Publishes packages to',                          'registry'),
  row('Publishes',       'lerna',       'publish',                                     'Publishes packages to',                          'registry'),
  row('Publishes',       'semantic-release', '',                                       'Releases and publishes packages to',             'registry', { unless: ['--dry-run', '-d'] }),
  row('Publishes',       'release-it',  '',                                            'Releases and publishes packages to',             'registry', { unless: ['--dry-run', '-d'] }),
  row('Publishes',       'np',          '',                                            'Releases and publishes {name} to',               'registry', { unless: ['--preview'] }),
  row('Publishes',       'mvn',         'deploy|deploy:*|release:perform',             'Publishes artifacts to',                         'registry', { where: 'anywhere' }),
  row('Publishes',       'gradle',      'publish*|*:publish*',                         'Publishes artifacts to',                         'registry', { where: 'anywhere' }),

  row('Other deploys',   'vercel',      'deploy',                                      'Deploys to',                                     'host', { unless: ['--dry'] }),
  row('Other deploys',   'vercel',      'promote|rollback|redeploy|rolling-release',   'Changes what is served on',                      'host'),
  row('Other deploys',   'vercel',      'remove|rm|alias set|alias rm|alias remove',   'Removes deployments or aliases on',              'host'),
  row('Other deploys',   'netlify',     'deploy',                                      'Deploys to',                                     'host'),
  row('Other deploys',   'fly',         'deploy|launch|apps destroy|secrets set|secrets unset|releases rollback', 'Deploys to',   'host'),
  row('Other deploys',   'deno',        'deploy',                                      'Deploys to Deno Deploy',                         'none'),
  row('Other deploys',   'deployctl',   'deploy',                                      'Deploys to Deno Deploy',                         'none'),
  row('Other deploys',   'terragrunt',  'apply|destroy|run-all apply|run-all destroy', 'Changes infrastructure with terragrunt',         'none'),
  row('Other deploys',   'helmfile',    'apply|sync|destroy|delete',                   'Changes releases with helmfile',                 'none', { unless: ['--dry-run'] }),
  row('Other deploys',   'skaffold',    'run|deploy|apply',                            'Deploys with skaffold',                          'none'),
  row('Other deploys',   'argocd',      'app sync|app rollback|app delete|app set',    'Changes Argo CD application {1}',                'none', { unless: ['--dry-run'] }),
  row('Other deploys',   'ansible-playbook', '',                                       'Runs an Ansible playbook against hosts',         'none', { unless: ['--check', '-C', '--syntax-check', '--list-hosts', '--list-tasks', '--version'] }),
  row('Other deploys',   'wrangler',    'deploy|publish|pages deploy|pages publish|versions deploy|rollback|delete|secret put|secret delete', 'Deploys to', 'host', { unless: ['--dry-run'] }),
  row('Other deploys',   'railway',     'up|deploy|redeploy|down',                     'Deploys to',                                     'host'),
  row('Other deploys',   'heroku',      'releases:rollback|container:release|container:push|apps:destroy', 'Changes',                              'host'),
  row('Other deploys',   'supabase',    'functions deploy|functions delete|secrets set', 'Deploys to',                                   'host'),
  row('Other deploys',   'aws',         's3 sync|s3 cp|s3 mv',                         'Uploads to S3 with',                             'aws', { lastArg: /^s3:\/\// }),
  row('Other deploys',   'aws',         's3 rm|s3 rb',                                 'Deletes from S3 with',                           'aws'),
  row('Other deploys',   'aws',         'cloudformation deploy|cloudformation create-stack|cloudformation update-stack|cloudformation delete-stack', 'Changes CloudFormation stacks with', 'aws'),
  row('Other deploys',   'aws',         'lambda update-function-code|lambda update-function-configuration|lambda publish-version|lambda update-alias', 'Deploys a Lambda function with', 'aws'),
  row('Other deploys',   'aws',         'ecs update-service|apprunner start-deployment|apprunner update-service|amplify start-deployment|amplify start-job|elasticbeanstalk update-environment', 'Deploys a service with', 'aws'),
  row('Other deploys',   'aws',         'secretsmanager put-secret-value|secretsmanager update-secret|ssm put-parameter', 'Changes a secret with',  'aws'),
  row('Other deploys',   'aws',         '* delete-*',                                  'Deletes an AWS resource with',                   'aws'),
  row('Other deploys',   'terraform',   'apply|destroy|import',                        'Changes infrastructure with terraform in',       'host'),
  row('Other deploys',   'tofu',        'apply|destroy|import',                        'Changes infrastructure with OpenTofu in',        'host'),
  row('Other deploys',   'pulumi',      'up|update|destroy|refresh',                   'Changes infrastructure with pulumi in',          'host', { unless: ['--preview-only'] }),
  row('Other deploys',   'cdk',         'deploy|destroy',                              'Deploys with the AWS CDK to',                    'host'),
  row('Other deploys',   'sam',         'deploy|delete|sync',                          'Deploys with AWS SAM to',                        'host'),
  row('Other deploys',   'serverless',  'deploy|remove',                               'Deploys with Serverless to',                     'host'),
  row('Other deploys',   'sls',         'deploy|remove',                               'Deploys with Serverless to',                     'host'),
  row('Other deploys',   'kubectl',     'apply|delete|replace|patch|scale|rollout restart|rollout undo|set image|create', 'Changes', 'host', { unless: ['--dry-run=client', '--dry-run=server', '--dry-run'] }),
  row('Other deploys',   'helm',        'install|upgrade|rollback|uninstall|delete',   'Changes with helm',                              'host', { unless: ['--dry-run'] }),
]

// The rows of each program, in table order: judge runs on every Bash call.
const BY_PROGRAM = new Map<string, Row[]>()
for (const r of RULES) BY_PROGRAM.set(r.program, [...(BY_PROGRAM.get(r.program) ?? []), r])

// Options of each program that take the next word as their value, so a value
// isn't taken for a subcommand: `firebase -P prod deploy`.
// prettier-ignore
const VALUE_FLAGS: Record<string, string[]> = {
  firebase: ['-P', '--project', '--account', '--token', '-c', '--config', '-m', '--message', '-p', '--public', '--only', '--except'],
  gcloud: ['--project', '--account', '--configuration', '--format', '--verbosity', '--region', '--image', '--source', '--impersonate-service-account', '--billing-project', '--flags-file', '--flatten', '--trace-token', '--access-token-file', '--platform', '--tag', '--memory', '--cpu', '--service-account', '--set-env-vars', '--update-env-vars', '--runtime', '--entry-point', '--timeout', '--to-revisions', '--to-tags', '--zone', '--filter', '--limit', '--config', '--substitutions', '--file'],
  git: ['-C', '-c', '--git-dir', '--work-tree', '--namespace', '-o', '--push-option', '--repo', '--receive-pack', '--exec', '--prefix'],
  gh: ['-R', '--repo', '-b', '--body', '--branch', '--source', '-t', '--subject', '--title', '--match-head-commit', '--author-email', '-X', '--method', '-H', '--header', '-f', '-F', '--field', '--raw-field', '--input', '-q', '--jq', '--template', '--hostname', '--cache', '-p', '--preview', '--target', '-n', '--notes', '--notes-file', '--discussion-category'],
  npm: ['--registry', '--tag', '--access', '--otp', '-w', '--workspace', '--prefix', '--userconfig', '--cache', '--loglevel', '-C'],
  pnpm: ['--registry', '--tag', '--access', '--otp', '--filter', '-F', '--dir', '-C', '--publish-branch'],
  yarn: ['--registry', '--tag', '--access', '--otp', '--cwd', '--new-version'],
  bun: ['--registry', '--tag', '--access', '--otp', '--cwd', '--filter', '-F', '--env-file', '--elide-lines', '--config', '-c', '--preload', '-r', '--port', '--conditions', '--define', '-d'],
  uv: ['--index', '--publish-url', '--token', '--username', '-u', '--password', '-p', '--trusted-publishing', '--check-url', '--directory', '--project'],
  twine: ['-r', '--repository', '--repository-url', '-u', '-p', '--username', '--password', '-c', '--comment', '-i', '--identity', '--config-file', '--cert', '--client-cert', '--sign-with'],
  poetry: ['-r', '--repository', '-u', '-p', '--username', '--password', '--cert', '--client-cert', '-C', '--directory', '-P', '--project'],
  cargo: ['--registry', '--index', '--token', '--manifest-path', '-p', '--package', '--features', '-F', '--target', '-j', '--jobs', '--vers', '--version', '--bin', '--example'],
  tox: ['-e', '-c', '--conf', '--root', '--workdir'],
  deno: ['--cwd', '-c', '--config', '--filter', '-f', '--import-map', '--env-file'],
  nox: ['-s', '-e', '--session', '--sessions', '-f', '--noxfile', '-p', '--python'],
  go: ['-tags', '-ldflags', '-gcflags', '-asmflags', '-mod', '-modfile', '-C', '-o', '-p', '-exec', '-buildmode', '-compiler', '-installsuffix', '-pkgdir', '-overlay', '-coverpkg', '-covermode'],
  cdk: ['-a', '--app', '-c', '--context', '-o', '--output', '--profile', '-r', '--role-arn'],
  railway: ['-s', '--service', '-e', '--environment'],
  tmux: ['-s', '-t', '-n', '-c', '-x', '-y', '-F', '-e', '-L', '-S', '-f'],
  swift: ['-c', '--configuration', '--package-path', '--product', '--triple', '--sdk', '-Xswiftc', '-Xcc', '-Xlinker'],
  xcodebuild: ['-configuration', '-scheme', '-project', '-workspace', '-sdk', '-destination', '-derivedDataPath', '-arch', '-xcconfig'],
  cmake: ['--build', '--config', '--target', '-t', '-S', '-B', '-G', '-D', '--preset', '--install', '--prefix', '-j', '--parallel', '-C', '--toolchain'],
  ninja: ['-C', '-f', '-j', '-k', '-l', '-d', '-t', '-w'],
  flutter: ['-d', '--device-id', '--flavor', '--target', '-t', '--dart-define', '--build-name', '--build-number'],
  docker: ['-t', '--tag', '-f', '--file', '--platform', '--build-arg', '--target', '--label', '--cache-from', '--cache-to', '--secret', '--ssh', '--network', '-o', '--output', '--builder', '--progress', '--iidfile', '--metadata-file', '-H', '--host', '--context', '-c', '--config', '-l', '--log-level', '-p', '--project-name', '--project-directory', '--env-file', '--compose-file'],
  alembic: ['-c', '--config', '-n', '--name', '-x'],
  flask: ['-A', '--app', '-e', '--env-file', '-d', '--directory', '-x'],
  prisma: ['--schema', '--name', '-n', '--url', '--file'],
  'drizzle-kit': ['--config', '--dialect', '--schema', '--out', '--url', '--table', '--schemaFilter', '--tablesFilter'],
  vercel: ['--cwd', '-Q', '--global-config', '-A', '--local-config', '-S', '--scope', '-t', '--token', '--target', '--environment', '-e', '--env', '--deployment', '-b', '--build-env', '-m', '--meta', '--regions', '--archive'],
  netlify: ['--site', '-s', '--dir', '-d', '--alias', '-a', '--message', '-m', '--auth', '--functions', '-f', '--context', '--filter'],
  fly: ['-a', '--app', '-c', '--config', '-i', '--image', '-r', '--region', '-e', '--env', '--strategy', '-t', '--access-token', '-o', '--org'],
  wrangler: ['--env', '-e', '--name', '-c', '--config', '--compatibility-date', '--project-name', '--branch', '--database'],
  goose: ['-dir', '--dir', '-table', '-s'],
  migrate: ['-path', '-source', '-database', '-lock-timeout', '-prefetch'],
  supabase: ['--db-url', '--workdir', '--project-ref', '-p', '--password', '--import-map', '--env-file'],
  atlas: ['--url', '-u', '--dir', '--env', '--to', '--dev-url', '-c', '--config'],
  terraform: ['-var', '-var-file', '-target', '-state', '-lock-timeout'],
  pulumi: ['-s', '--stack', '-C', '--cwd', '-m', '--message', '--target'],
  kubectl: ['-n', '--namespace', '-f', '--filename', '--context', '--kubeconfig', '-l', '--selector', '-o', '--output', '-c', '--container', '--cluster', '--user', '-s', '--server', '--token', '--as', '--request-timeout'],
  helm: ['-n', '--namespace', '-f', '--values', '--set', '--version', '--kube-context', '--kubeconfig', '--repo'],
  make: ['-C', '-f', '--file', '--directory', '-j', '-l', '-I', '-o', '-W'],
  just: ['-f', '--justfile', '-d', '--working-directory', '--set', '--dotenv-path', '--dotenv-filename', '--shell', '--chooser'],
  mise: ['-C', '--cd', '-E', '--env', '-j', '--jobs', '-t', '--tool', '-p', '--profile'],
  task: ['-d', '--dir', '-t', '--taskfile', '-o', '--output'],
  claude: ['--plugin-dir', '--settings'],
  aws: ['--profile', '--region', '--output', '--query', '--endpoint-url', '--acl', '--exclude', '--include', '--cache-control', '--content-type', '--content-encoding', '--storage-class', '--sse', '--metadata', '--expires', '--cluster', '--service', '--function-name', '--zip-file', '--s3-bucket', '--s3-key', '--template-file', '--stack-name', '--parameter-overrides', '--capabilities', '--app-id', '--branch-name', '--environment-name', '--version-label', '--secret-id', '--secret-string', '--name', '--value', '--type', '--cli-input-json'],
  gsutil: ['-h', '-o', '-u', '-p', '-x'],
  psql: ['-h', '--host', '-p', '--port', '-U', '--username', '-d', '--dbname', '-c', '--command', '-f', '--file', '-v', '--variable', '-o', '--output', '-P', '--pset', '-F', '-R'],
  mysql: ['-h', '--host', '-P', '--port', '-u', '--user', '-e', '--execute', '-D', '--database', '--defaults-file', '-S', '--socket'],
  turbo: ['--filter', '-F', '--concurrency', '--cache-dir', '--team', '--token', '--output-logs', '--log-order'],
  nx: ['-t', '--target', '--targets', '-p', '--projects', '-c', '--configuration', '--exclude', '--parallel', '--base', '--head'],
  eas: ['--branch', '--channel', '--message', '-m', '--profile', '-p', '--platform', '--group'],
  heroku: ['-a', '--app', '-r', '--remote'],
  mvn: ['-P', '--activate-profiles', '-s', '--settings', '-gs', '--global-settings', '-f', '--file', '-pl', '--projects', '-rf', '--resume-from', '-T', '--threads', '-l', '--log-file'],
  gradle: ['-p', '--project-dir', '-c', '--settings-file', '-b', '--build-file', '-x', '--exclude-task', '-g', '--gradle-user-home', '-I', '--init-script'],
}

// ── reading a call's words ───────────────────────────────────────────────────

type Words = {
  /** The positional words, flags and their values left out. */
  positionals: string[]
  /** Whether a positional may be the value of an unknown flag before it. */
  mayBeValue: boolean[]
  /** Each flag, with its value where it has one. */
  flags: Map<string, string | true>
  /** The flags in the order given, so a later one can take back an earlier one. */
  order: [string, string | true][]
}

export function readWords(program: string, args: readonly string[]): Words {
  const values = VALUE_FLAGS[program] ?? []
  const positionals: string[] = []
  const mayBeValue: boolean[] = []
  const flags = new Map<string, string | true>()
  const order: [string, string | true][] = []
  const set = (name: string, value: string | true) => {
    flags.set(name, value)
    order.push([name, value])
  }
  let afterUnknownFlag = false
  for (let k = 0; k < args.length; k++) {
    const a = args[k]!
    if (a === '--') {
      for (const rest of args.slice(k + 1)) {
        positionals.push(rest)
        mayBeValue.push(false)
      }
      break
    }
    if (a.startsWith('-') && a.length > 1) {
      const eq = a.indexOf('=')
      if (eq > 0) {
        set(a.slice(0, eq), a.slice(eq + 1))
        afterUnknownFlag = false
      } else if (values.includes(a)) {
        set(a, args[k + 1] ?? '')
        k++
        afterUnknownFlag = false
      } else {
        set(a, true)
        afterUnknownFlag = a.startsWith('--')
      }
      continue
    }
    positionals.push(a)
    mayBeValue.push(afterUnknownFlag)
    afterUnknownFlag = false
  }
  return { positionals, mayBeValue, flags, order }
}

const flag = (w: Words, ...names: string[]): string | undefined => {
  for (const name of names) {
    const v = w.flags.get(name)
    if (typeof v === 'string' && v) return v
  }
  return undefined
}
// A flag stands when given and not taken back: `--dry-run=false` and a later
// `--no-dry-run` are no dry run, `--help=false` no help.
const has = (w: Words, ...names: string[]) =>
  names.some(name => {
    for (let k = w.order.length - 1; k >= 0; k--) {
      const [given, value] = w.order[k]!
      if (given === name) return value === true || !/^(false|0|no|off)$/i.test(value)
      if (name.startsWith('--') && given === `--no-${name.slice(2)}`) return false
    }
    return false
  })

const wordMatches = (pattern: string, word: string | undefined) =>
  word !== undefined && pattern.split('|').some(p => (p.includes('*') ? new RegExp(`^${p.replace(/[.+?^${}()[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`).test(word) : p === word))

// Where a row's words stand among the positionals, or -1.
function place(r: Row, w: Words): number {
  const patterns = r.words ? r.words.split('|').map(alt => alt.split(' ')) : [[]]
  const at = (start: number) =>
    patterns.some(seq => seq.every((p, j) => wordMatches(p, w.positionals[start + j])))
      ? start + Math.max(...patterns.filter(seq => seq.every((p, j) => wordMatches(p, w.positionals[start + j]))).map(seq => seq.length))
      : -1
  if (r.where === 'anywhere') {
    for (let start = 0; start < w.positionals.length; start++) {
      const end = at(start)
      if (end >= 0) return end
    }
    return -1
  }
  const first = at(0)
  if (first >= 0) return first
  // The first positional may be an unknown flag's value: `npm --prefix pkg publish`.
  return w.mayBeValue[0] ? at(1) : -1
}

const NOTHING_CHANGES = ['--help', '-h']

// Programs whose `help` is a task like any other: `gradle help publish` publishes.
const HELP_IS_A_TASK = new Set(['gradle'])

/** The findings for one call: every row it matches, the first per program. */
export function judgeCall(call: Call): Finding[] {
  if (!call.program || call.isDynamic) return []
  const known = judgeKnown(call)
  // A word that says production counts wherever the target itself has a name to be judged by.
  const said = known.length ? productionSaid(call) : undefined
  const found = said ? known.map(f => (!f.hints.says && !['none', 'local', 'git', 'github'].includes(f.target) ? { ...f, hints: { ...f.hints, says: said } } : f)) : known
  // A watched program whose deciding word is filled in as it runs: `firebase ${A:-deploy}`.
  return !found.some(f => !f.isQuiet) && isUnreadDeciding(call) ? [...found, unread(call)] : found
}

function judgeKnown(call: Call): Finding[] {
  const special = Object.hasOwn(SPECIAL, call.program) ? SPECIAL[call.program]!(call) : undefined
  if (special) return special
  const rows = BY_PROGRAM.get(call.program)
  if (!rows) return []
  const w = readWords(call.program, call.args)
  // `gcloud help run deploy`, `mvn deploy --help`: help changes nothing.
  if (has(w, ...NOTHING_CHANGES) || (w.positionals[0] === 'help' && !HELP_IS_A_TASK.has(call.program))) return []
  for (const r of rows) {
    const end = place(r, w)
    if (end < 0) continue
    if (r.unless && has(w, ...r.unless)) return []
    // `docker buildx build --output type=registry` pushes as `--push` does.
    const isOutputPush = call.program === 'docker' && /\btype=registry\b|\bpush=true\b/.test(flag(w, '-o', '--output') ?? '')
    if (r.needs && !has(w, ...r.needs) && !isOutputPush) continue
    if (r.lastArg && !r.lastArg.test(w.positionals.at(-1) ?? '')) continue
    const next = w.positionals[end]
    const verb = w.positionals[end - 1]
    // `{name}` stays for the gate to fill in from the package's own manifest.
    const isMinor = Boolean(r.minor && has(w, ...r.minor))
    const does = (isMinor && r.minorDoes ? r.minorDoes : r.does)
      .replace(' {1}', next && !next.startsWith('-') ? ` ${plain(next, 40)}` : '')
      .replace(' {0}', verb ? ` ${plain(verb, 20)}` : '')
    // `git subtree push --prefix dist origin main`: the remote, then the branch.
    const push: PushPlan | undefined =
      r.target === 'git' ? { remote: next, dests: w.positionals[end + 1] ? [destOf(w.positionals[end + 1]!).dest] : [], isEvery: false, isCurrent: false, isDelete: false, isForce: false } : undefined
    return [
      {
        kind: r.kind,
        rule: `${r.program} ${r.words}`.trim(),
        does,
        target: r.target,
        hints: hintsOf(call, w, r, end),
        call,
        isMinor,
        change: changeOf(call, w),
        push,
        word: wordOf(r.kind, call.program),
      },
    ]
  }
  return []
}

// ── words the reader can't know ──────────────────────────────────────────────
// `firebase $A`, `alembic $(echo upgrade head)`, `f() { git "$@"; }`, `… | xargs
// alembic`: the word that decides what the program does arrives as it runs.
// Only where a subcommand would stand: `git log $BRANCH` and `gh pr view $N`
// are read as they are.

// `{deploy,--only,hosting}` is filled in by the shell too: one word becomes several.
const UNREAD = /\$[A-Za-z_{(@*#0-9]|`…`|<\(…\)|^[^{}]*\{[^{}]*,[^{}]*\}/
/** A word whose own name is an expansion; `$DIR/deploy.sh` still names its file. */
export const isUnreadWord = (word: string) => UNREAD.test(word.slice(word.lastIndexOf('/') + 1))

// Where the deciding words of the programs outside the table stand.
// prettier-ignore
const LEADS: Record<string, string[][]> = {
  git: [['push'], ['subtree', 'push']],
  gh: [['pr', 'merge'], ['release', '*'], ['workflow', 'run', '*'], ['repo', 'sync']],
  npm: [['publish'], ['run', '*'], ['run-script', '*']],
  pnpm: [['publish'], ['run', '*']],
  yarn: [['publish'], ['run', '*']],
  bun: [['publish'], ['run', '*']],
  mise: [['run', '*'], ['r', '*'], ['tasks', 'run', '*']],
  deno: [['publish'], ['task', '*']],
  turbo: [['run', '*']],
  nx: [['run', '*']],
  just: [['*']],
  vercel: [['*']],
}
// Programs whose every word is a task, a goal or a direction.
const EVERY_WORD_DECIDES = new Set(['make', 'task', 'rake', 'npm-run-all', 'run-s', 'run-p', 'mvn', 'gradle', 'goose', 'migrate'])

function isUnreadDeciding(call: Call): boolean {
  const program = call.program
  const rows = BY_PROGRAM.get(program) ?? []
  const leads = LEADS[program] ?? []
  if (!rows.length && !leads.length && !EVERY_WORD_DECIDES.has(program)) return false
  const w = readWords(program, call.args)
  if (has(w, ...NOTHING_CHANGES)) return false
  // Code handed to an interpreter is judged as code, by the programs it names.
  if (CODE_FLAGS[program]?.some(f => call.args.includes(f))) return false
  // `make deploy ENV=prod`: a variable is no word of its own.
  const kept = w.positionals.map((p, k) => [p, w.mayBeValue[k] ?? false] as const).filter(([p]) => !p.includes('=') || isUnreadWord(p))
  if (program === 'gcloud') while (kept[0]?.[0] === 'alpha' || kept[0]?.[0] === 'beta') kept.shift()
  const words = kept.map(([p]) => p)
  const mayBeValue = kept.map(([, may]) => may)
  // An unread word after an unknown flag, with more words behind it, is that flag's value.
  const at = words.findIndex((p, k) => isUnreadWord(p) && !(mayBeValue[k] && k + 1 < words.length))
  if (at < 0 && !call.hasHiddenArgs) return false
  if (EVERY_WORD_DECIDES.has(program)) return true
  const known = at < 0 ? words : words.slice(0, at)
  if (!known.length) return true
  const sequences = [...leads, ...rows.flatMap(r => r.words.split('|').map(alt => alt.split(' ')))]
  return sequences.some(seq => seq.length > known.length && seq[0] !== '*' && known.every((k, j) => wordMatches(seq[j]!, k)))
}

function unread(call: Call): Finding {
  const what = call.hasHiddenArgs && !call.args.some(isUnreadWord) ? 'words that arrive as it runs' : "words the cockpit can't read"
  return { kind: 'Unreadable', rule: 'unread words', does: `Runs ${plain(call.program, 30)} with ${what}`, target: 'none', hints: {}, call, isMinor: false, word: plain(call.program, 30) }
}

function wordOf(kind: Kind, program: string): string {
  if (kind === 'Migrations') return 'migrate'
  if (kind === 'Pushes to main') return program === 'gh' ? 'merge' : 'push'
  if (kind === 'Publishes') return 'publish'
  return 'deploy'
}

// What else a call changes, in a few words.
function changeOf(call: Call, w: Words): string | undefined {
  const parts: string[] = []
  const only = flag(w, '--only')
  const except = flag(w, '--except')
  if (only) parts.push(`only ${only}`)
  if (except) parts.push(`all but ${except}`)
  if (has(w, '--force', '-f', '--force-with-lease') && call.program !== 'docker') parts.push('forced')
  if (has(w, '--delete', '-d') && call.program === 'git') parts.push('deletes the branch')
  if (has(w, '--prod', '--production')) parts.push('production')
  if (has(w, '--no-traffic')) parts.push('no traffic yet')
  const text = parts.join(', ')
  return text ? plain(text, 60) : undefined
}

const DB_VARS = /^(DATABASE_URL|DATABASE_URI|DB_URL|DIRECT_URL|SQLALCHEMY_DATABASE_URI|POSTGRES_URL|POSTGRES_PRISMA_URL|POSTGRES_URL_NON_POOLING|MYSQL_URL|PG_URL|[A-Z0-9_]+_DATABASE_URL)$/
// Variables that pick an environment by its name: `ENV=production`, `NODE_ENV=prod`.
const ENV_VARS = /(?:^|_)(?:ENV|ENVIRONMENT|STAGE|TARGET|PROFILE|SETTINGS_MODULE|WORKSPACE)$/

/**
 * The first word of a call that says production, beside its target's own
 * name: an argument or a flag's value (`-n production`, `--config
 * fly.prod.toml`, `--prod`), or a file or environment it loads
 * (`.env.production`, `doppler (prd)`). A message is text, and a pair such as
 * `NODE_ENV=production` handed on to the service is the service's own.
 */
export function productionSaid(call: Call): string | undefined {
  const says = (text: string) => text.length <= 80 && saysProduction(text)
  for (let k = 0; k < call.args.length; k++) {
    const a = call.args[k]!
    if (MESSAGE_FLAGS.has(call.args[k - 1] ?? '') || /\s/.test(a) || /^[A-Z][A-Z0-9_]*=/.test(a)) continue
    if (says(a)) return plain(a, 60)
  }
  const from = call.envFrom?.find(says)
  return from === undefined ? undefined : plain(from, 60)
}

/** A variable of the call's that picks production by name: `ENV=production`. Only where the target isn't named outright. */
function productionEnv(call: Call): string | undefined {
  for (const [name, value] of Object.entries(call.env)) if (ENV_VARS.test(name) && value.length <= 60 && saysProduction(value)) return plain(`${name}=${value}`, 60)
  return undefined
}

/** What keeps the session's record from speaking for a call: a file it loads, a variable it sets unreadably. */
function unreadFrom(call: Call, names: RegExp): string | undefined {
  const variable = call.unreadEnv?.find(name => names.test(name))
  if (variable) return `its ${plain(variable, 40)} is set in a way the cockpit can't read`
  if (call.envFrom?.length) return `it takes its environment from ${plain(call.envFrom[0]!, 60)}, which the cockpit doesn't read`
  return undefined
}

/** The host of a database URL or a `host=` connection string, or ''. */
export function hostOf(url: string): string {
  // libpq lets a `host=` in the query win over the address: `postgres://localhost/x?host=prod.db.com`.
  const dsn = /(?:^|[\s?&])host=([^\s&]+)/.exec(url)
  if (dsn) return dsn[1]!.replace(/['"]/g, '')
  const m = /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/?#]*@)?(\[[^\]]+\]|[^:/?#]+)/i.exec(url.trim())
  return m ? m[1]!.replace(/^\[|\]$/g, '') : ''
}

function hintsOf(call: Call, w: Words, r: Row, end: number): Hints {
  const env = call.env
  switch (r.target) {
    case 'firebase':
      return { project: flag(w, '-P', '--project'), account: flag(w, '--account'), config: flag(w, '-c', '--config') }
    case 'gcloud': {
      const project = flag(w, '--project')
      const unread = project ? undefined : unreadFrom(call, /^(CLOUDSDK_|GOOGLE_CLOUD_PROJECT$|GCLOUD_PROJECT$)/)
      return {
        project: project ?? (unread ? undefined : env.CLOUDSDK_CORE_PROJECT),
        account: flag(w, '--account') ?? (unread ? undefined : env.CLOUDSDK_CORE_ACCOUNT),
        configuration: flag(w, '--configuration') ?? env.CLOUDSDK_ACTIVE_CONFIG_NAME,
        unread,
      }
    }
    case 'db':
      return databaseHints(call, w)
    case 'registry': {
      // An image or a gem names itself; a package's name is in its manifest.
      const next = w.positionals[end]
      const named = ['docker', 'podman', 'buildah'].includes(call.program) ? (flag(w, '-t', '--tag') ?? next) : call.program === 'gem' ? next : undefined
      return { registry: registryOf(call, w, next), name: named }
    }
    case 'github':
      return { repo: flag(w, '-R', '--repo') }
    case 'aws': {
      const profile = flag(w, '--profile')
      const unread = profile ? undefined : unreadFrom(call, /^AWS_/)
      return { name: profile ?? (unread ? undefined : env.AWS_PROFILE), unread }
    }
    case 'host':
      return hostHints(call, w)
    default:
      return {}
  }
}

// Where a migration goes, by what the command itself says: a flag that names
// the host, else its own variables. A variable or a flag the reader can't
// read, and a file the environment is loaded from, leave it unknown: the
// session's record speaks only for a command that says nothing of its own.
function databaseHints(call: Call, w: Words): Hints {
  const env = call.env
  const given = flag(w, '--url', '--database-url', '-database', '--db-url', '-u')
  const dsn = call.program === 'goose' ? w.positionals.find(p => /host=|:\/\//.test(p)) : undefined
  // `drizzle-kit push --host=prod-db.acme.com`: the host by its own flag.
  const named = hostOf(given ?? dsn ?? '') || flag(w, '--host')
  if (named) return { host: named }
  if (given ?? dsn) return { unread: "the address it is given can't be read" }
  // Supabase's own tool goes to the linked project, whatever DATABASE_URL says.
  if (call.program === 'supabase') return has(w, '--local') ? { host: 'localhost' } : { unread: "it goes to the linked Supabase project, which the command doesn't name" }
  // A file the program itself loads: `flask --env-file .env.production db upgrade`.
  const envFile = flag(w, '--env-file') ?? (call.program === 'flask' ? flag(w, '-e') : undefined)
  const unread = envFile ? `it takes its environment from ${plain(envFile, 60)}, which the cockpit doesn't read` : unreadFrom(call, /^(PGHOST|PGSERVICE|[A-Z0-9_]*(DATABASE|DB|POSTGRES|MYSQL|PG|SQLALCHEMY)[A-Z0-9_]*)$/)
  if (unread) return { unread }
  const urls = Object.entries(env).filter(([name]) => DB_VARS.test(name))
  // A file of this machine's is this machine; anything else that names no host can't be read.
  const hosts = urls.map(([, url]) => hostOf(url) || (/^sqlite/i.test(url) ? 'localhost' : ''))
  const blank = urls.find((_, k) => !hosts[k])
  if (blank) return { unread: `its ${plain(blank[0], 40)} names no host the cockpit can read` }
  // Several addresses (prisma's `DIRECT_URL` beside `DATABASE_URL`, a
  // `LOCAL_DATABASE_URL` beside the real one): one harmless address never
  // speaks for the others. The least safe is the target, and the rest are named beside it.
  const host = hosts.find(h => byHost(h).safety !== 'safe') ?? hosts[0] ?? env.PGHOST
  const others = [...new Set(hosts.filter(h => h !== host))]
  return { host: host || undefined, says: host ? undefined : productionEnv(call), ...(others.length ? { alsoHosts: others.map(h => plain(h, 60)) } : {}) }
}

// Where a package goes: the flag that names it, else the tool's public home.
function registryOf(call: Call, w: Words, next: string | undefined): string {
  switch (call.program) {
    case 'npm':
    case 'pnpm':
    case 'yarn':
    case 'bun':
    case 'changeset':
    case 'lerna':
    case 'np':
    case 'semantic-release':
    case 'release-it':
      return flag(w, '--registry') ?? 'the npm registry'
    case 'uv':
      return flag(w, '--publish-url', '--index') ?? 'PyPI'
    case 'twine':
    case 'poetry':
    case 'hatch':
    case 'flit':
    case 'pdm':
      return flag(w, '--repository-url', '-r', '--repository', '--repo') ?? 'PyPI'
    case 'cargo':
      return flag(w, '--registry', '--index') ?? 'crates.io'
    case 'deno':
    case 'jsr':
      return 'JSR'
    case 'gem':
      return flag(w, '--host') ?? 'RubyGems'
    case 'docker':
    case 'podman':
    case 'buildah': {
      const ref = flag(w, '-t', '--tag') ?? next ?? ''
      const first = ref.split('/')[0] ?? ''
      return ref.includes('/') && (first.includes('.') || first.includes(':') || first === 'localhost') ? first : 'Docker Hub'
    }
    case 'vsce':
      return 'the VS Code Marketplace'
    case 'ovsx':
      return 'Open VSX'
    case 'claude':
      return 'the plugin directory'
    case 'mvn':
    case 'gradle':
      return 'a Maven repository'
    default:
      return 'a public registry'
  }
}

function hostHints(call: Call, w: Words): Hints {
  switch (call.program) {
    case 'vercel': {
      const target = flag(w, '--target', '--environment')
      const verb = w.positionals[0]
      const isProd = has(w, '--prod') || target === 'production' || ['promote', 'rollback', 'rolling-release'].includes(verb ?? '')
      // A redeploy goes where the original went, a removal or an alias wherever it
      // points: neither is read, so neither is known.
      const isUnread = ['redeploy', 'remove', 'rm', 'alias'].includes(verb ?? '')
      return { environment: isProd ? 'production' : (target ?? (isUnread ? undefined : 'preview')), name: flag(w, '-S', '--scope') }
    }
    case 'netlify':
      return { environment: has(w, '--prod', '--prodIfUnlocked', '--prod-if-unlocked', '-p') ? 'production' : (flag(w, '--alias', '--context') ?? 'draft'), name: flag(w, '--site', '-s') }
    case 'fly':
      return { name: flag(w, '-a', '--app'), file: flag(w, '-c', '--config') }
    case 'wrangler':
      return { environment: flag(w, '--env', '-e'), name: flag(w, '--name', '--project-name', '--database') ?? (w.positionals[0] === 'd1' ? w.positionals[3] : undefined), file: flag(w, '-c', '--config') }
    case 'pulumi':
      return { name: flag(w, '-s', '--stack') }
    case 'serverless':
    case 'sls':
      return { environment: flag(w, '--stage', '-s') }
    case 'sam':
      return { environment: flag(w, '--config-env') }
    case 'cdk':
      return { name: w.positionals.slice(1).join(' ') || undefined }
    case 'railway':
      return { environment: flag(w, '-e', '--environment'), name: flag(w, '-s', '--service') }
    case 'eas':
      return { environment: flag(w, '--branch', '--channel', '--profile') }
    case 'supabase':
      return { name: flag(w, '--project-ref') }
    case 'heroku':
      return { name: flag(w, '-a', '--app') }
    case 'kubectl':
      return { name: flag(w, '--context', '--cluster') }
    case 'helm':
      return { name: flag(w, '--kube-context') }
    case 'terraform':
    case 'tofu':
      return { name: call.unreadEnv?.includes('TF_WORKSPACE') || call.envFrom?.length ? undefined : call.env.TF_WORKSPACE }
    default:
      return {}
  }
}

// ── programs that need more than a row ───────────────────────────────────────

const SPECIAL: Record<string, (call: Call) => Finding[] | undefined> = {
  git: call => {
    const w = readWords('git', call.args)
    if (has(w, ...NOTHING_CHANGES)) return []
    // `git send-pack origin HEAD:refs/heads/main` is the push beneath `git push`.
    if (w.positionals[0] === 'send-pack') {
      const at = call.args.indexOf('send-pack')
      const pushed = { ...call, args: [...call.args.slice(0, at), 'push', ...call.args.slice(at + 1)] }
      return pushFinding(pushed, readWords('git', pushed.args))
    }
    if (w.positionals[0] !== 'push') return undefined
    return pushFinding(call, w)
  },
  gh: call => {
    const w = readWords('gh', call.args)
    // `gh workflow run deploy.yml -f environment=production`: a workflow named for it.
    if (w.positionals[0] === 'workflow' && w.positionals[1] === 'run') return taskFinding(call, w.positionals[2], call.args, 'gh workflow run')
    // `gh repo sync owner/fork` makes that repository's branch its source's,
    // its default branch unless `-b` says another; with no repository it syncs
    // the local clone.
    if (w.positionals[0] === 'repo' && w.positionals[1] === 'sync') {
      const repo = w.positionals[2]
      const branch = flag(w, '-b', '--branch')
      // The repository may arrive as it runs: `echo acme/fork | xargs gh repo sync`.
      const isUnreadRepo = repo === undefined ? call.hasHiddenArgs : isUnreadWord(repo)
      const isUnreadBranch = branch !== undefined && isUnreadWord(branch)
      if ((!repo && !isUnreadRepo) || (branch && !isUnreadBranch && !PROTECTED.has(branch))) return []
      const which = isUnreadBranch ? "a branch the cockpit can't read" : (branch ?? 'the default branch')
      const base = { kind: 'Pushes to main' as const, rule: 'gh repo sync', call, isMinor: false, change: has(w, '--force') ? 'forced' : undefined, word: 'sync' }
      if (isUnreadRepo) return [{ ...base, does: `Overwrites ${which} from its source on a repository the cockpit can't read`, target: 'none', hints: {} }]
      return [{ ...base, does: `Overwrites ${which} from its source on`, target: 'github', hints: { repo: plain(repo!, 80) } }]
    }
    if (w.positionals[0] === 'pr' && w.positionals[1] === 'review') {
      // `-ab "LGTM"` and `-abLGTM` are `-a -b "LGTM"`: parted first, so that each value is read as one.
      const parted = call.args.flatMap(a => {
        const [, kinds = '', rest] = /^-([acr]+)([bFR]\S*)?$/.exec(a) ?? []
        return kinds ? [...kinds, ...(rest ? [rest] : [])].map(s => `-${s}`) : [a]
      })
      const own = readWords('gh', parted)
      if (has(own, ...NOTHING_CHANGES)) return []
      // What kind of review it is may arrive as it runs: `gh pr review 12 $KIND`.
      const isSettled = has(own, '-c', '--comment', '-r', '--request-changes')
      const isUnread = call.hasHiddenArgs || [...own.positionals.slice(2), ...own.order.map(([name]) => name)].some(isUnreadWord)
      const which = own.positionals[2] ? ` ${plain(own.positionals[2], 40)}` : ''
      if (has(own, '-a', '--approve')) return approval(call, `Approves pull request${which} on`, flag(own, '-R', '--repo'))
      return !isSettled && isUnread ? approval(call, `May approve pull request${which} on`, flag(own, '-R', '--repo')) : []
    }
    if (w.positionals[0] !== 'api') return undefined
    return ghApi(call, w)
  },
  glab: call => {
    const w = readWords('glab', call.args)
    return w.positionals[0] === 'mr' && w.positionals[1] === 'approve' && !has(w, ...NOTHING_CHANGES) ? approval(call, `Approves merge request${w.positionals[2] ? ` ${plain(w.positionals[2], 40)}` : ''}`) : undefined
  },
  turbo: call => {
    const w = readWords('turbo', call.args)
    const names = w.positionals[0] === 'run' ? w.positionals.slice(1) : TURBO_COMMANDS.has(w.positionals[0] ?? '') ? [] : w.positionals
    return names.flatMap(name => taskFinding(call, name, call.args, 'turbo run'))
  },
  nx: call => {
    // `nx run web:deploy`, `nx deploy api`, `nx run-many -t deploy`.
    const w = readWords('nx', call.args)
    const [first, second] = w.positionals
    // `nx release` is a row of the table.
    if (first === 'release') return undefined
    const targets = first === 'run' ? [second?.split(':')[1] ?? ''] : first === 'run-many' || first === 'affected' ? (flag(w, '-t', '--target', '--targets') ?? '').split(',') : NX_COMMANDS.has(first ?? '') ? [] : [first ?? '']
    return targets.filter(Boolean).flatMap(name => taskFinding(call, name, call.args, 'nx'))
  },
  psql: call => sqlFinding(call, 'psql'),
  mysql: call => sqlFinding(call, 'mysql'),
  mariadb: call => sqlFinding(call, 'mysql'),
  vercel: call => {
    // `vercel` alone, or with a path, deploys.
    const w = readWords('vercel', call.args)
    if (has(w, ...NOTHING_CHANGES, '--version', '-v')) return []
    const [first, second, third] = w.positionals
    // `vercel promote status`, `vercel rollback status`: they only report.
    if ((first === 'promote' || first === 'rollback') && second === 'status') return []
    // `vercel alias <deployment> <domain>` is `alias set`.
    if (first === 'alias' && second !== undefined && third !== undefined && !['set', 'rm', 'remove', 'ls', 'list'].includes(second)) {
      const at = call.args.indexOf('alias')
      return judgeCall({ ...call, program: 'vercel', args: [...call.args.slice(0, at + 1), 'set', ...call.args.slice(at + 1)] })
    }
    if (first !== undefined && VERCEL_COMMANDS.has(first)) return undefined
    return judgeCall({ ...call, program: 'vercel', args: ['deploy', ...call.args] })
  },
  npm: call => runScript(call),
  pnpm: call => runScript(call),
  yarn: call => runScript(call),
  bun: call => runScript(call),
  deno: call => (readWords('deno', call.args).positionals[0] === 'task' ? taskFinding(call, readWords('deno', call.args).positionals[1]) : undefined),
  mise: call => {
    const w = readWords('mise', call.args)
    const [first, second, third] = w.positionals
    // `mise run lint ::: deploy`: each group's first word is a task.
    const groups = (from: number) => {
      const names: string[] = []
      for (let k = from, isStart = true; k < w.positionals.length; k++) {
        const p = w.positionals[k]!
        if (p === ':::') isStart = true
        else if (isStart) {
          names.push(p)
          isStart = false
        }
      }
      return names.flatMap(name => taskFinding(call, name))
    }
    // `mise watch deploy` runs the task again at every change.
    if (first === 'run' || first === 'r' || first === 'watch' || first === 'w') return groups(1)
    if ((first === 'tasks' || first === 'task') && second === 'run') return groups(2)
    if (first !== undefined && !MISE_COMMANDS.has(first)) return taskFinding(call, first)
    return []
  },
  make: call => tasksOf(call, 'make'),
  just: call => tasksOf(call, 'just'),
  task: call => tasksOf(call, 'task'),
  // `npm-run-all deploy:*`, `run-s build deploy`: each name is a script.
  'npm-run-all': call => tasksOf(call, 'npm-run-all'),
  'run-s': call => tasksOf(call, 'npm-run-all'),
  'run-p': call => tasksOf(call, 'npm-run-all'),
  // `gradle publishToMavenLocal` only fills this machine's own Maven folder.
  // Every other word is a task: one named for a deploy asks by its name.
  gradle: call => {
    const w = readWords('gradle', call.args)
    if (has(w, '--dry-run', '-m', '--version', '-v') || w.positionals.every(p => /(?:^|:)publishToMavenLocal$/.test(p))) return []
    if (w.positionals.some(p => /(?:^|:)publish/.test(p))) return undefined
    return w.positionals.filter(p => !p.includes('=')).flatMap(name => taskFinding(call, name.slice(name.lastIndexOf(':') + 1), [], 'gradle'))
  },
  // `tox -e deploy`, `nox -s release`: an environment or a session is a task by its name.
  tox: call => (flag(readWords('tox', call.args), '-e') ?? '').split(',').flatMap(name => taskFinding(call, name, [], 'tox -e')),
  nox: call => (flag(readWords('nox', call.args), '-s', '-e', '--session', '--sessions') ?? '').split(',').flatMap(name => taskFinding(call, name, [], 'nox -s')),
  // `cargo run --bin migrate`, `cargo sqlx migrate run`, `cargo xtask deploy`.
  cargo: call => {
    const w = readWords('cargo', call.args)
    const [first, ...rest] = w.positionals
    if (first === 'run') return taskFinding(call, flag(w, '--bin', '--example') ?? '', rest, 'cargo run')
    if (first === 'xtask' || first === 'make') return taskFinding(call, rest[0], rest.slice(1), `cargo ${first}`)
    if (first === 'sqlx') return judgeCall({ ...call, program: 'sqlx', args: call.args.slice(call.args.indexOf('sqlx') + 1) })
    return undefined
  },
  // `go run ./cmd/deploy` runs it; `go build ./cmd/deploy` only compiles.
  go: call => {
    const w = readWords('go', call.args)
    return w.positionals[0] === 'run' ? taskFinding(call, programName(w.positionals[1] ?? ''), w.positionals.slice(2), 'go run') : []
  },
  // A build target is a task by its name: `ninja deploy`, `cmake --build . --target deploy`.
  ninja: call => {
    const w = readWords('ninja', call.args)
    return has(w, '-n', '--version') || flag(w, '-t') ? [] : w.positionals.flatMap(name => taskFinding(call, name, [], 'ninja'))
  },
  cmake: call => {
    const w = readWords('cmake', call.args)
    if (!w.flags.has('--build')) return []
    // Every target counts: the words after `--target` up to the next option, and
    // what stands behind `--`, which goes to the build tool itself.
    const args = call.args
    const targets: string[] = []
    for (let k = 0; k < args.length; k++) {
      if (args[k] === '--') {
        targets.push(...args.slice(k + 1).filter(a => !a.startsWith('-')))
        break
      }
      if (args[k] === '--target' || args[k] === '-t') while (args[k + 1] !== undefined && !args[k + 1]!.startsWith('-')) targets.push(args[++k]!)
      else if (args[k]!.startsWith('--target=')) targets.push(...args[k]!.slice(9).split(/[\s,;]+/))
    }
    return targets.filter(Boolean).flatMap(name => taskFinding(call, name, [], 'cmake --build'))
  },
  // `lerna run deploy` runs that script in every package.
  lerna: call => {
    const w = readWords('lerna', call.args)
    return w.positionals[0] === 'run' ? taskFinding(call, w.positionals[1], w.positionals.slice(2), 'lerna run') : undefined
  },
  // `php artisan migrate` is Laravel's own tool, run through php.
  php: call => {
    const at = call.args.findIndex(a => programName(a) === 'artisan')
    return at >= 0 ? judgeCall({ ...call, program: 'artisan', args: call.args.slice(at + 1) }) : undefined
  },
  // `gcloud sql connect prod-db < migration.sql` runs the file on that instance.
  gcloud: call => {
    const w = readWords('gcloud', call.args)
    const at = w.positionals.indexOf('sql')
    if (at < 0 || w.positionals[at + 1] !== 'connect' || !(call.inputFile || call.input || call.hasPipedInput)) return undefined
    return [{ kind: 'Migrations', rule: 'gcloud sql connect', does: `Runs SQL on Cloud SQL instance${w.positionals[at + 2] ? ` ${plain(w.positionals[at + 2]!, 40)}` : ''} on`, target: 'gcloud', hints: hintsOf(call, w, { target: 'gcloud' } as Row, 0), call, isMinor: false, word: 'migrate' }]
  },
  rake: call => {
    // Rails' own `db:` tasks are rows of the table; any other is judged by its name.
    if (call.args.some(a => a.startsWith('db:'))) return undefined
    return tasksOf(call, 'rake')
  },
}

const VERCEL_COMMANDS = new Set('deploy bisect build ci curl dev httpstat init inspect list ls promote redeploy remove rm rollback rolling-release templates cache deploy-hooks env environments flags git link microfrontends open project projects pull alias certs dns domains redirects routes ai-gateway blob crons daemons drives global-config sandbox schedules storage vcr activity agent-runs alerts comments drains firewall health kms logs metrics monitors security traces webhooks billing buy login logout organizations pricing signup switch teams tokens whoami agent api changelog connect docs doctor feedback help install integration kb mcp setup skills telemetry token-pass upgrade version'.split(' '))
const MISE_COMMANDS = new Set('activate alias backends bin-paths cache completion config deactivate doctor en env exec x fmt generate implode install i latest link ls list ls-remote outdated plugins prune registry reshim run r search self-update set settings shell sync tasks task test-tool tool trust uninstall unset unuse upgrade up use u version watch w where which edit lock mcp search'.split(' '))
const NODE_BUILTINS = new Set('access add audit bin bugs cache ci completion config create dedupe deprecate diff dist-tag docs doctor edit exec explain explore find-dupes fund get help hook init install install-ci-test install-test i it link ll login logout ls org outdated owner pack ping pkg prefix profile prune publish query rebuild repo restart root run run-script sbom search set shrinkwrap star stars start stop team test token uninstall unpublish unstar update version view whoami why add remove up upgrade import licenses patch patch-commit why dlx x workspace workspaces info node npm plugin constraints dedupe exec create pm build outdated'.split(' '))

const TURBO_COMMANDS = new Set('run prune login logout link unlink gen generate daemon bin info query scan ls telemetry watch boundaries devtools'.split(' '))
const NX_COMMANDS = new Set('run run-many affected graph generate g init list migrate repair report reset show sync format format:check format:write daemon connect login logout release watch exec add import'.split(' '))

// SQL that changes a database: a file run with `-f` or fed on stdin, or a
// command (`-c`, `-e`, a heredoc) that writes. A SELECT is left alone.
const SQL_WRITES = /\b(insert|update|delete|alter|drop|create|truncate|grant|revoke|rename|merge|vacuum|reindex|comment\s+on)\b/i

function sqlFinding(call: Call, client: 'psql' | 'mysql'): Finding[] {
  const w = readWords(client, call.args)
  if (has(w, ...NOTHING_CHANGES.filter(f => f !== '-h'), '--version', '-V')) return []
  const file = flag(w, '-f', '--file') ?? call.inputFile
  const command = client === 'psql' ? flag(w, '-c', '--command') : flag(w, '-e', '--execute')
  const sql = [command, call.input].filter(Boolean).join('\n')
  // `cat migration.sql | psql`: what a pipe hands it is SQL the reader doesn't see.
  const isPiped = call.hasPipedInput === true && command === undefined && !file
  if (!file && !isPiped && !SQL_WRITES.test(sql)) return []
  // The client connects where its own words say: a host flag, an address, a
  // `host=` string, else PGHOST. It reads no DATABASE_URL, so the session's
  // record doesn't speak for it.
  const where = [flag(w, '-d', '--dbname', '-D', '--database'), ...w.positionals].filter((p): p is string => p !== undefined)
  const address = where.find(p => /^[a-z]+:\/\/|(?:^|\s)host=/i.test(p))
  const unreadWord = where.find(isUnreadWord)
  const pgHost = client === 'psql' && !call.unreadEnv?.includes('PGHOST') && !call.envFrom?.length ? call.env.PGHOST : undefined
  const host = flag(w, '-h', '--host') || hostOf(address ?? '') || (unreadWord ? undefined : pgHost) || undefined
  const unread = host ? undefined : unreadWord ? "its connection comes from an expansion the cockpit can't read" : `the command names no host, and ${client} reads none from DATABASE_URL`
  const what = file ? `Runs ${plain(file.slice(file.lastIndexOf('/') + 1), 40)} with ${client} on the database at` : isPiped ? `Runs SQL piped into ${client} on the database at` : `Runs SQL that changes data with ${client} on the database at`
  return [{ kind: 'Migrations', rule: `${client} sql`, does: what, target: 'db', hints: { host, unread }, call, isMinor: false, word: 'migrate' }]
}

// `npm run deploy`, and `yarn deploy` where yarn runs scripts by name. An
// unknown word may be a bin as well: `pnpm drizzle-kit push`.
function runScript(call: Call): Finding[] | undefined {
  if (call.args.some(a => a === '-e' || a === '--eval' || a === '-p' || a === '--print')) return undefined
  const w = readWords(call.program, call.args)
  // A file the runner loads its environment from: `bun --env-file=.env.production run …`.
  const envFile = flag(w, '--env-file')
  const self: Call = envFile ? { ...call, envFrom: [...(call.envFrom ?? []), envFile] } : call
  // The first word may be the value of an option the reader doesn't know
  // (`npm --loglevel error run deploy`): read it both ways.
  const readings = w.mayBeValue[0] ? [w.positionals, w.positionals.slice(1)] : [w.positionals]
  const found: Finding[] = []
  let isKnown = false
  for (const positionals of readings) {
    const one = runWords(self, w, positionals)
    if (one === undefined) continue
    isKnown = true
    found.push(...one)
  }
  return isKnown ? found : undefined
}

// npm's own lifecycle: the scripts it runs around a verb of its own, where the package has them.
const LIFECYCLE: Record<string, string[]> = {
  version: ['preversion', 'version', 'postversion'],
  install: ['preinstall', 'install', 'postinstall', 'prepare'],
  ci: ['preinstall', 'install', 'postinstall', 'prepare'],
  pack: ['prepack', 'prepare', 'postpack'],
}
const LIFECYCLE_VERBS: Record<string, string> = { i: 'install', add: 'install', 'install-test': 'install', it: 'install', 'install-ci-test': 'ci', cit: 'ci' }
// A script by one of its short names: `npm t`, `npm tst`.
const SCRIPT_SHORTHANDS: Record<string, string> = { test: 'test', t: 'test', tst: 'test', start: 'start', stop: 'stop', restart: 'restart' }

function runWords(call: Call, w: Words, positionals: readonly string[]): Finding[] | undefined {
  const [first, second] = positionals
  const after = (word: string | undefined) => (word === undefined ? [] : positionals.slice(positionals.indexOf(word) + 1))
  if (first === 'run' || first === 'run-script' || first === 'rum' || first === 'urn') {
    // The name may be an unknown option's value too: `bun run --elide-lines 0 deploy`.
    const at = w.positionals.indexOf(second ?? '')
    const names = second !== undefined && w.mayBeValue[at] && positionals[2] !== undefined ? [second, positionals[2]] : [second]
    return names.flatMap(name => {
      // A file run by its path: `bun run scripts/sync.ts`.
      if (name !== undefined && SCRIPT_FILE.test(name)) return scriptAt(call, name, after(name))
      // bun and yarn start a program of that name where the package has no such
      // script (npm and pnpm refuse): `bun run drizzle-kit push` is drizzle-kit.
      const asBin = name === undefined ? [] : judgeCall({ ...call, program: packageBin(name), args: after(name), line: [name, ...after(name)].join(' ') })
      return [...taskFinding(call, name, after(name)), ...asBin]
    })
  }
  // `pnpm deploy` is pnpm's own: it copies a package into a folder.
  if (call.program === 'pnpm' && first === 'deploy') return []
  // `npm test`, `npm t`, `yarn start`: shorthands for a script; `bun test` is bun's own runner.
  const shorthand = first !== undefined && Object.hasOwn(SCRIPT_SHORTHANDS, first) ? SCRIPT_SHORTHANDS[first] : undefined
  if (shorthand !== undefined && !(call.program === 'bun' && shorthand === 'test')) return taskFinding(call, shorthand, after(first))
  // `npm version patch` runs `postversion`, which may push and publish.
  const verb = first === undefined ? undefined : (LIFECYCLE_VERBS[first] ?? first)
  if (verb !== undefined && Object.hasOwn(LIFECYCLE, verb) && call.program !== 'bun') {
    return [{ kind: 'Tasks', rule: 'task', does: `Runs ${plain(call.program, 16)} ${plain(first!, 40)}`, target: 'task', hints: {}, call, isMinor: false, word: plain(first!, 40), task: { runner: call.program, name: verb, hooks: LIFECYCLE[verb] }, isQuiet: true }]
  }
  // `bun scripts/sync.ts` runs the file.
  if (first !== undefined && SCRIPT_FILE.test(first) && (call.program === 'bun' || first.includes('/'))) return scriptAt(call, first, after(first))
  // pnpm and yarn run a script named `build`; bun's `build` is its bundler.
  const isScriptName = first === 'build' && (call.program === 'pnpm' || call.program === 'yarn')
  if (first === undefined || (NODE_BUILTINS.has(first) && !isScriptName)) return undefined
  const asBin = judgeCall({ ...call, program: packageBin(first), args: after(first), line: [first, ...after(first)].join(' ') })
  return asBin.length ? asBin : call.program === 'npm' ? [] : taskFinding(call, first, after(first))
}

// A script in another language, run through its interpreter: asked about by its
// name, and read for what its code starts (bodies.ts).
function scriptAt(call: Call, path: string, args: readonly string[]): Finding[] {
  const name = programName(path)
  return taskFinding({ ...call, line: [path, ...args].join(' ') }, name, args, 'script').map(f => ({ ...f, call, does: f.isQuiet ? `Runs ${plain(path.replace(/^\.\//, ''), 60)}` : `Runs ${plain(path.replace(/^\.\//, ''), 60)} against` }))
}

// `make deploy`, `just deploy prod`: each target, or the recipe and its arguments.
// Flags under which a runner only prints what it would run, or what it holds.
// `make -p` prints its data base and runs the recipe all the same, and `just
// --choose` runs what is chosen: neither is here.
const ONLY_SHOWS: Record<string, string[]> = {
  make: ['-n', '--just-print', '--dry-run', '--recon', '-q', '--question', '-v', '--version'],
  just: ['-n', '--dry-run', '--show', '-s', '--list', '-l', '--summary', '--evaluate', '--dump', '--fmt', '--variables', '--version', '--edit', '-e', '--init'],
  task: ['-n', '--dry', '--list', '-l', '--list-all', '-a', '--summary', '--version', '--init', '-i'],
  rake: ['-n', '--dry-run', '-T', '--tasks', '-P', '--prereqs', '-W', '--where', '--version', '-V'],
}
// Each runner's short switches that take no value. Only a bundle made of these
// alone can say "only shows": in `make -On`, `n` is the value of `-O`.
const SWITCHES: Record<string, string> = { make: 'bBdeiknpqrRsStvw', just: 'nquv', task: 'acfnpsvwy', rake: 'nqstvATPW' }

/** Whether a runner was told only to print: by a flag of its own, also one bundled with others (`make -pn`). */
function onlyShows(runner: string, w: Words): boolean {
  const flags = ONLY_SHOWS[runner]
  if (!flags) return false
  if (has(w, ...flags)) return true
  const letters = flags.filter(f => /^-[a-zA-Z]$/.test(f)).map(f => f[1]!)
  const switches = SWITCHES[runner] ?? ''
  return [...w.flags.keys()].some(given => /^-[a-zA-Z]{2,}$/.test(given) && [...given.slice(1)].every(letter => switches.includes(letter)) && [...given.slice(1)].some(letter => letters.includes(letter)))
}

function tasksOf(call: Call, runner: string): Finding[] {
  const w = readWords(runner, call.args)
  // For just, what stands behind the recipe's name is the recipe's own: `just deploy --dry-run` runs it.
  const first = runner === 'just' ? w.positionals.find(p => !p.includes('=')) : undefined
  const own = first === undefined ? w : readWords(runner, call.args.slice(0, call.args.indexOf(first)))
  if (onlyShows(runner, own)) return []
  // `just --choose` runs whichever recipe is picked as it runs.
  if (runner === 'just' && has(w, '--choose')) return [{ kind: 'Tasks', rule: 'task', does: 'Runs a just recipe that is chosen as it runs', target: 'none', hints: {}, call, isMinor: true, word: 'just' }]
  const names = w.positionals.filter(p => !p.includes('='))
  // `make` and `just` alone run the file's first or default task: read for what it does.
  if (!names.length && (runner === 'make' || runner === 'just')) {
    return [{ kind: 'Tasks', rule: 'task', does: `Runs ${runner}'s default task`, target: 'task', hints: {}, call, isMinor: false, word: runner, task: { runner, name: '' }, isQuiet: true }]
  }
  // `just deploy prod` hands `prod` to the recipe; `just help deploy` runs both
  // where `help` takes nothing. A later word that names an act is judged as a recipe too.
  if (runner === 'just') return [...taskFinding(call, names[0], names.slice(1)), ...names.slice(1).filter(name => readTask(name).isAsked).flatMap(name => taskFinding(call, name, []))]
  return names.flatMap(name => taskFinding(call, name))
}

// ── tasks named for it ───────────────────────────────────────────────────────
// A task or script whose name says it deploys, releases, publishes or migrates
// is asked about; one that says it only checks, builds or lists is not.

/** The words of a task's name, its script's extension dropped: `deploy:prod`, `db_migrate`, `release-web`. */
export const taskWords = (name: string) => nameParts(name.replace(/\.(sh|bash|zsh|py|js|mjs|ts|rb|pl)$/i, ''))

const ENV_WORD = /^(prod|production|live|main|master|staging|stage|stg|dev|development|test|sandbox|local|emulator|preview|qa|uat)$/

/** Whether a task's name says it changes something outside, and the target it names. */
export function readTask(name: string): { isAsked: boolean; target?: string } {
  // The same words the mention scanner reads (mentions.ts), so the two can't drift.
  if (!actOfName(name.replace(/\.(sh|bash|zsh|py|js|mjs|ts|rb|pl)$/i, ''))) return { isAsked: false }
  return { isAsked: true, target: taskWords(name).find(w => ENV_WORD.test(w)) }
}

// What a task's arguments name, when its own name doesn't: `deploy.sh production`, `--env prod`.
function argumentTarget(args: readonly string[]): string | undefined {
  for (let k = 0; k < args.length; k++) {
    const a = args[k]!
    // `--env=prod`, `ENV=prod`, a workflow's `-f environment=production`.
    const eq = /^(?:--?)?(?:env|environment|target|stage)=(.+)$/i.exec(a)
    if (eq) return eq[1]
    if (/^--?(?:env|environment|target|stage|e)$/.test(a) && args[k + 1]) return args[k + 1]
    if (ENV_WORD.test(a.toLowerCase())) return a
  }
  return undefined
}

// Runners whose task bodies bodies.ts can read.
const READABLE = new Set(['npm', 'pnpm', 'yarn', 'bun', 'make', 'just', 'mise', 'deno', 'script', 'npm-run-all', 'run-s', 'run-p'])

function taskFinding(call: Call, name: string | undefined, args: readonly string[] = call.args, runner?: string): Finding[] {
  if (!name) return []
  const task = readTask(name)
  const how = runner ?? (call.program === 'mise' ? 'mise run' : ['npm', 'pnpm', 'yarn', 'bun'].includes(call.program) ? `${call.program} run` : call.program)
  const source = runner === 'script' ? { runner: 'script', name: call.line.split(' ')[0]!, ...(call.isShellFile ? { isShell: true } : {}) } : { runner: ['npm-run-all', 'run-s', 'run-p'].includes(call.program) ? 'npm' : call.program, name }
  if (!task.isAsked) {
    // A name that says nothing: what its body does is asked about, once read.
    if (!READABLE.has(runner ?? call.program) || /[$`*?]/.test(name)) return []
    return [{ kind: 'Tasks', rule: 'task', does: `Runs ${plain(how, 16)} ${plain(name, 40)}`, target: 'task', hints: {}, call, isMinor: false, word: plain(name, 40), task: source, isQuiet: true }]
  }
  return [
    {
      kind: 'Tasks',
      rule: 'task',
      does: `Runs ${plain(how, 16)} ${plain(name, 40)} against`,
      target: 'task',
      // A word of its arguments that says production outweighs a test word in its name.
      hints: { name: task.target, argument: task.target ? undefined : argumentTarget(args), says: productionSaid({ ...call, args: [...args] }) ?? productionEnv(call) },
      call,
      isMinor: false,
      word: plain(name, 40),
      task: source,
    },
  ]
}

// A script run by its path is a task too: `./scripts/deploy.sh`, `release.py`.
function scriptFinding(call: Call): Finding[] {
  const name = call.program
  // Through its interpreter: `node scripts/sync.js`, `tsx scripts/deploy.ts`, `deno run -A x.ts`.
  if (SCRIPT_RUNNERS.has(name)) {
    // `node --check x.js` only reads it.
    if (isOnlyChecking(call)) return []
    // The first word that is a script, behind the interpreter's own options and their values (`php -c php.ini deploy.php`).
    const at = call.args.findIndex(a => !a.startsWith('-') && SCRIPT_FILE.test(a))
    const path = at >= 0 ? call.args[at]! : ''
    return path && !/[$`*?]/.test(path) ? scriptAt(call, path, call.args.slice(at + 1)) : []
  }
  if (!/\.(sh|bash|zsh|py|js|mjs|ts|rb)$/.test(name) && !call.line.split(' ')[0]!.includes('/') && !call.isShellFile) return []
  // Said with the path it was run by: `scripts/deploy.sh`.
  const path = call.line.split(' ')[0]!.replace(/^\.\//, '')
  return taskFinding(call, name, call.args, 'script').map(f => ({ ...f, does: f.isQuiet ? `Runs ${plain(path, 60)}` : `Runs ${plain(path, 60)} against` }))
}

// ── pushes to main ───────────────────────────────────────────────────────────

const PROTECTED = new Set(['main', 'master'])

/**
 * Where a refspec pushes to, `refs/heads/` or `heads/` dropped; '' for a tag
 * or another ref, '*' for every matching branch (`:`), '?' where an expansion
 * the reader can't know names it.
 */
export function destOf(refspec: string): { dest: string; isDelete: boolean; isHead: boolean } {
  const spec = refspec.replace(/^\+/, '')
  if (spec === ':') return { dest: '*', isDelete: false, isHead: false }
  // The colon of `${BRANCH:-main}` is no refspec's: an expansion is one piece.
  const colon = spec.replace(/\$\{[^}]*\}/g, m => '$'.repeat(m.length)).lastIndexOf(':')
  const src = colon < 0 ? spec : spec.slice(0, colon)
  const dst = colon < 0 ? spec : spec.slice(colon + 1)
  const isHead = colon < 0 && (src === 'HEAD' || src === '@')
  if (/[$`]|…/.test(dst)) return { dest: '?', isDelete: colon === 0, isHead: false }
  const dest = dst.startsWith('refs/heads/') ? dst.slice(11) : dst.startsWith('heads/') ? dst.slice(6) : dst.startsWith('refs/') ? '' : dst
  return { dest, isDelete: colon === 0, isHead }
}

// `git -c push.default=matching push`: what git's own `-c` sets before the
// subcommand, for the keys that say where a push goes and no others.
const PUSH_KEY = /^(push|remote|branch)\./i
function inlineConfig(args: readonly string[]): { pairs: [string, string][]; hasUnread: boolean } {
  const pairs: [string, string][] = []
  let hasUnread = false
  for (let k = 0; k < args.length && args[k] !== 'push'; k++) {
    const a = args[k]!
    // `--config-env=key=VAR` takes the value from a variable the cockpit can't see.
    const fromEnv = a === '--config-env' ? args[++k] : a.startsWith('--config-env=') ? a.slice(13) : undefined
    if (fromEnv !== undefined) {
      if (PUSH_KEY.test(fromEnv)) hasUnread = true
      continue
    }
    if (a !== '-c') continue
    const pair = args[++k] ?? ''
    const eq = pair.indexOf('=')
    const key = eq > 0 ? pair.slice(0, eq) : pair
    if (!PUSH_KEY.test(key)) continue
    const value = eq > 0 ? pair.slice(eq + 1) : 'true'
    if (isUnreadWord(value) || /[$`]/.test(key)) hasUnread = true
    else pairs.push([key, value])
  }
  return { pairs, hasUnread }
}

// `-nf` is `-n -f`: git's short flags for a push may stand together, and are
// read one letter at a time, as git reads them. At `o`, which takes a value,
// the rest of the word is that value, or the next word whole: `-o -dn` and
// `-fo -n` hand `-dn` and `-n` to the server, and push.
const PUSH_VALUES = new Set(['--push-option', '--repo', '--receive-pack', '--exec'])
// git's long options for a push that take no word after them. Git takes any
// shortening that fits one option alone: `--dry` is `--dry-run`.
const PUSH_SWITCHES = ['--all', '--branches', '--mirror', '--tags', '--follow-tags', '--atomic', '--dry-run', '--porcelain', '--delete', '--prune', '--force', '--force-with-lease', '--force-if-includes', '--verify', '--quiet', '--verbose', '--progress', '--set-upstream', '--thin', '--signed', '--ipv4', '--ipv6', '--recurse-submodules']
const pushLong = (given: string): { name: string; takesValue: boolean } => {
  const name = given.startsWith('--no-') ? `--${given.slice(5)}` : given
  const fits = [...PUSH_SWITCHES, ...PUSH_VALUES].filter(option => option.startsWith(name))
  const exact = fits.find(option => option === name)
  const one = exact ?? (fits.length === 1 ? fits[0]! : undefined)
  // An option the reader can't place may take the next word as its value: `--what -n` is then no dry run.
  if (one === undefined) return { name: given, takesValue: true }
  return { name: given.startsWith('--no-') ? `--no-${one.slice(2)}` : one, takesValue: PUSH_VALUES.has(one) && !given.startsWith('--no-') }
}
const unbundled = (args: readonly string[]) => {
  const at = args.indexOf('push')
  const out: string[] = []
  for (let k = 0; k < args.length; k++) {
    const a = args[k]!
    if (k <= at) out.push(a)
    else if (a === '--') {
      out.push(...args.slice(k))
      break
    } else if (a.startsWith('--') && !a.includes('=')) {
      const long = pushLong(a)
      // Its value is a word of the option's, whatever it looks like; a branch name is kept as a word of the push too.
      if (long.takesValue && args[k + 1] !== undefined && PUSH_VALUES.has(long.name)) out.push(long.name, args[++k]!)
      else if (long.takesValue && args[k + 1]?.startsWith('-')) out.push(`${long.name}=${args[++k]!}`)
      else out.push(long.name)
    } else if (a.startsWith('--')) {
      out.push(`${pushLong(a.slice(0, a.indexOf('='))).name}${a.slice(a.indexOf('='))}`)
    } else if (PUSH_VALUES.has(a)) out.push(a, args[++k] ?? '')
    else if (/^-[A-Za-z0-9]/.test(a)) {
      for (let j = 1; j < a.length; j++) {
        if (a[j] === 'o') {
          out.push('-o', a.slice(j + 1) || (args[++k] ?? ''))
          break
        }
        out.push(`-${a[j]}`)
      }
    } else out.push(a)
  }
  return out
}

// The last of `-n`, `--dry-run` and `--no-dry-run` decides: `-n --no-dry-run` pushes.
function isDryPush(w: Words): boolean {
  for (let k = w.order.length - 1; k >= 0; k--) {
    const [name, value] = w.order[k]!
    if (name === '--no-dry-run') return false
    if (name === '-n' || name === '--dry-run') return value === true || !/^(false|0|no|off)$/i.test(value)
  }
  return false
}

function pushFinding(call: Call, bundled: Words): Finding[] {
  const w = readWords('git', unbundled(call.args))
  if (isDryPush(w) || bundled.positionals[0] !== 'push') return []
  const isDelete = has(w, '--delete', '-d')
  const [, remote, ...specs] = w.positionals
  const parsed = specs.map(destOf)
  const isEvery = has(w, '--all', '--branches', '--mirror') || parsed.some(p => p.dest.includes('*'))
  const plan: PushPlan = {
    remote,
    dests: parsed.map(p => p.dest).filter(Boolean),
    isEvery,
    // `--tags` with no refspec pushes tags alone.
    isCurrent: !isEvery && ((specs.length === 0 && !has(w, '--tags')) || parsed.some(p => p.isHead)) && !isDelete,
    isDelete: isDelete || parsed.some(p => p.isDelete),
    isForce: has(w, '--force', '-f', '--force-with-lease', '--force-if-includes') || specs.some(s => s.startsWith('+')),
    config: inlineConfig(call.args).pairs,
    hasUnreadConfig: inlineConfig(call.args).hasUnread,
  }
  // Only tags and other refs: no branch moves.
  if (!plan.isEvery && !plan.isCurrent && !plan.dests.length && !call.hasHiddenArgs) return []
  return [
    {
      kind: 'Pushes to main',
      rule: 'git push',
      does: plan.isDelete ? 'Deletes' : plan.isEvery ? 'Pushes every branch, main among them, to' : 'Pushes to',
      target: 'git',
      hints: { name: remote },
      call,
      isMinor: false,
      change: changeOf(call, w),
      push: plan,
      word: 'push',
    },
  ]
}

/** Whether a push lands on main: the names it gives, else the branch git is on. */
export function isProtected(dest: string, defaultBranch?: string): boolean {
  return PROTECTED.has(dest) || (defaultBranch !== undefined && dest === defaultBranch)
}

// `sqlite3 x.db < run.sql`, `sqlite3 x.db '.read run.sql'`: the file's dot
// commands are read like a script's body (bodies.ts), for a `.shell` among them.
function sqliteFiles(call: Call): Finding[] {
  if (call.program !== 'sqlite3') return []
  const files = [...(call.inputFile ? [call.inputFile] : []), ...call.args.flatMap(a => sqliteDots(a).filter(d => d.name === 'read').map(d => d.rest.trim()))]
  return files.filter(file => file && !/[$`*?]/.test(file)).map(file => ({ kind: 'Tasks' as const, rule: 'task', does: `Runs ${plain(file, 60)} with sqlite3`, target: 'task' as const, hints: {}, call, isMinor: false, word: 'sqlite3', task: { runner: 'sqlite', name: file }, isQuiet: true }))
}

// A request to GitHub's API that merges or writes to a branch, sent by hand:
// `curl -X PUT …api.github.com/repos/a/b/pulls/1/merge`.
function apiCall(call: Call): Finding[] {
  if (call.program !== 'curl' && call.program !== 'http' && call.program !== 'xh' && call.program !== 'wget') return []
  const url = call.args.find(a => /^(?:https?:\/\/)?(?:api\.github\.com|[^/]+\/api\/v3)\//i.test(a))
  if (!url) return []
  const w = readWords('gh', call.args)
  // Every method it is given, wherever it stands: a write if any of them writes (`-X GET -X PUT`).
  const verbs = call.args.filter(a => /^(POST|PUT|PATCH|DELETE)$/.test(a))
  const told = w.order.flatMap(([name, value]) => ((name === '--request' || name === '--method') && typeof value === 'string' && value ? [value] : []))
  const switches = curlSwitches(call.args)
  const methods = [...told, ...switches.filter(s => s.name === 'X').map(s => s.value), ...verbs]
  const method = (methods.find(m => !/^(GET|HEAD)$/i.test(m)) ?? methods[0] ?? (sendsData(call.args, switches) ? 'POST' : 'GET')).toUpperCase()
  return githubWrite(call, url.replace(/^(?:https?:\/\/)?[^/]+\/(?:api\/v3\/)?/i, '').replace(/[?#].*$/, ''), method, call.args.join(' '))
}

// curl's short switches stand together in one word, and one that takes a value takes the rest of the word or the next:
// `-sSXPUT`, `-sX PUT`, `-4d '{}'`, `-s#XPUT`. So `-oX.json` writes to `X.json` and names no method.
const CURL_TAKES = 'AbcCdDeEFHKmoPQrtTuUwxXyYz'
function curlSwitches(args: readonly string[]): { name: string; value: string }[] {
  const out: { name: string; value: string }[] = []
  for (let k = 0; k < args.length; k++) {
    const a = args[k]!
    if (!/^-[a-zA-Z0-9#:]/.test(a)) continue
    for (let j = 1; j < a.length; j++) {
      const name = a[j]!
      if (!CURL_TAKES.includes(name)) {
        out.push({ name, value: '' })
        continue
      }
      out.push({ name, value: a.slice(j + 1) || args[k + 1] || '' })
      break
    }
  }
  return out
}
// It sends a body: `-d`, `-F`, `-T` among its switches, or a long option that does.
const sendsData = (args: readonly string[], switches = curlSwitches(args)) => switches.some(s => 'dFT'.includes(s.name)) || args.some(a => /^(--data.*|--json|--form|--upload-file|--post-data|--post-file)$/.test(a))

// A short option with its value written on: `-XPUT`.
const attached = (w: Words, name: string): string | undefined => {
  for (const [given, value] of w.order) if (value === true && given.startsWith(name) && given.length > name.length && !given.startsWith('--')) return given.slice(name.length)
  return undefined
}

// `gh api …/pulls/12/merge`, `…/merges`, a write to a branch's ref or its files.
function ghApi(call: Call, w: Words): Finding[] {
  const path = (w.positionals[1] ?? '').replace(/^\//, '')
  const method = (flag(w, '-X', '--method') ?? attached(w, '-X') ?? (has(w, '-f', '-F', '--field', '--raw-field', '--input') ? 'POST' : 'GET')).toUpperCase()
  const fields = [...w.order.filter(([name]) => ['-f', '-F', '--field', '--raw-field'].includes(name)).map(([, value]) => (typeof value === 'string' ? value : '')), ...call.args.filter(a => /^-[fF]./.test(a)).map(a => a.slice(2))].join(' ')
  return githubWrite(call, path, method, fields)
}

/** An approval can be the last thing a merge waits for. It changes no branch itself: asked plainly, never by the target's name. */
const approval = (call: Call, does: string, repo?: string): Finding[] => [{ kind: 'Pushes to main', rule: 'approval', does, target: call.program === 'glab' ? 'none' : 'github', hints: { repo }, call, isMinor: true, word: 'approve' }]

/** A request to GitHub's API that changes what a branch holds, what is released or what runs. */
function githubWrite(call: Call, path: string, method: string, fields: string): Finding[] {
  if (method === 'GET' || method === 'HEAD') return []
  // A path that ends in a word the reader can't know may be any of these, where it sends.
  if (isUnreadWord(path)) return [{ kind: 'Pushes to main', rule: 'gh api', does: "Sends to a GitHub API path the cockpit can't read", target: 'none', hints: {}, call, isMinor: false, word: 'gh' }]
  // `…/actions/workflows/deploy.yml/dispatches`: `gh workflow run deploy.yml` by the API.
  const dispatched = /\/actions\/workflows\/([^/]+)\/dispatches\/?$/.exec(path)?.[1]
  if (dispatched) return taskFinding(call, dispatched, call.args, 'gh workflow run')
  const branch = /(?:^|\s)(?:branch|ref|base)=(?:refs\/heads\/)?(\S+)/.exec(fields)?.[1]
  const does =
    /\/pulls\/(?:\d+|[^/]*\$[^/]*)\/merge\/?$|\/merges\/?$/.test(path) || (path === 'graphql' && /mergePullRequest|mergeBranch|enablePullRequestAutoMerge|enqueuePullRequest/.test(fields))
      ? 'Merges through the GitHub API on'
      : /\/git\/refs\/heads\/(main|master)\/?$/.test(path)
        ? 'Moves main through the GitHub API on'
        : // A new ref, or one the request's own fields name: main unless they say another branch.
          /\/git\/refs\/?$/.test(path) && (!/(?:^|\s)ref=/.test(fields) || PROTECTED.has(branch ?? ''))
          ? 'Writes a ref through the GitHub API on'
          : // A file written through the API is a commit, on the default branch unless `branch=` says another.
            /\/contents\//.test(path) && (branch === undefined || PROTECTED.has(branch))
            ? `Commits a file straight onto ${branch ?? 'the default branch'} through the GitHub API on`
            : /\/branches\/[^/]+\/protection(?:\/|$)/.test(path)
              ? 'Changes branch protection through the GitHub API on'
              : /\/(?:dispatches|deployments)\/?$/.test(path)
                ? 'Starts a deployment or a workflow through the GitHub API on'
                : /\/releases(?:\/\d+)?\/?$/.test(path)
                  ? 'Publishes or changes a release through the GitHub API on'
                  : undefined
  // A review that approves, by its own words or those of its body: `-f event=APPROVE`, `{"event": "APPROVE"}`. One whose body the reader can't see may.
  if (!does && (/\/pulls\/[^/]+\/reviews(?:\/[^/]+\/events)?\/?$/.test(path) || (path === 'graphql' && /PullRequestReview/.test(fields)))) {
    const repo = /^repos\/([^/]+\/[^/]+)\//.exec(path)?.[1]
    const said = `${fields} ${call.input ?? ''}`
    if (/\bAPPROVE\b/i.test(said)) return approval(call, 'Approves a pull request through the GitHub API on', repo)
    const isSettled = /\bevent["']?\s*[=:]\s*["']?(?:COMMENT|REQUEST_CHANGES)\b/i.test(said)
    // A body from a file, a pipe or a variable: `--input review.json`, `-d @review.json`, `-f event=$EVENT`.
    const isUnseen = call.hasPipedInput || call.inputFile !== undefined || (call.input === undefined && call.args.some(a => /^--input(?:=|$)/.test(a))) || call.args.some(a => /^(?:@|-[a-zA-Z]*d@|--[\w-]+=@|-T|--upload-file|(?:-[fF])?event=[@$`])/.test(a))
    if (!isSettled && isUnseen) return approval(call, "Sends a review the cockpit can't read through the GitHub API on", repo)
  }
  if (!does) return []
  return [{ kind: /release/.test(does) ? 'Publishes' : 'Pushes to main', rule: 'gh api', does, target: 'github', hints: { repo: /^repos\/([^/]+\/[^/]+)\//.exec(path)?.[1] }, call, isMinor: false, word: /release/.test(does) ? 'publish' : /Merges/.test(does) ? 'merge' : 'push' }]
}

// ── MCP tools ────────────────────────────────────────────────────────────────
// Judged by their server and verb: `deploy_to_vercel`, `merge_pull_request`,
// `apply_migration`; reads such as `list_deployments` are left alone. A tool
// that carries a shell command or gcloud's argv is read as one.

const MCP_READS = new Set(['list', 'get', 'read', 'search', 'describe', 'fetch', 'show', 'view', 'find', 'inspect', 'query', 'status', 'watch', 'check', 'lookup', 'count', 'explain', 'diff', 'compare', 'download', 'export', 'preview', 'validate', 'whoami', 'help', 'logs', 'log'])
const MCP_REPORTS = new Set(['status', 'list', 'logs', 'log', 'history', 'info', 'details', 'diff', 'events', 'reader', 'viewer'])
// A verb that starts something is no report, whatever the name ends in: `trigger_deploy_logs`.
const MCP_STARTS = new Set(['trigger', 'run', 'start', 'do', 'execute', 'exec', 'launch', 'begin', 'perform', 'kick', 'kickoff', 'submit', 'apply', 'force', 'create', 'make', 'request', 'schedule', 'retry', 'rerun', 'approve', 'confirm'])
const MCP_ASKS: [RegExp, Kind, string][] = [
  [/^deploy/, 'Other deploys', 'Deploys with'],
  [/^rollout|^rollback|^promote|^redeploy/, 'Other deploys', 'Changes what is served with'],
  [/^publish|^release/, 'Publishes', 'Publishes with'],
  [/^migrat/, 'Migrations', 'Runs a migration with'],
  [/^merge/, 'Pushes to main', 'Merges with'],
]

// Tools whose "publish" reaches nobody else: an artifact starts private, and
// sharing it is the person's own step in claude.ai.
const MCP_PRIVATE: Record<string, string[]> = { 'claude-artifacts': ['publish_files', 'publish_version', 'edit_version', 'copy_file'] }

const words = (name: string) => name.replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)

export function judgeMcp(tool: string, input: unknown): Finding[] {
  const rest = tool.slice(5)
  const cut = rest.indexOf('__')
  const server = cut < 0 ? rest : rest.slice(0, cut)
  const name = cut < 0 ? '' : rest.slice(cut + 2)
  const record = typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : {}
  const line = `${plain(server, 40)} ${plain(name, 60)}`
  const call: Call = { program: name, args: [], env: {}, dir: null, isDynamic: false, hasHiddenArgs: false, hasSubstitution: false, isPipedToShell: false, line }
  const strings = (value: unknown) => (Array.isArray(value) && value.length > 0 && value.every(a => typeof a === 'string') ? (value as string[]) : undefined)
  const serverWords = new Set(words(server))
  // What a tool with one name for many acts is told to do counts as part of its name: `{ method: "merge" }`.
  const told = ['method', 'action', 'op', 'operation', 'subcommand'].map(k => record[k]).filter((v): v is string => typeof v === 'string' && v.length <= 60)
  const all = [...words(name), ...told.flatMap(words)]
  const said = new Set([...serverWords, ...all])
  const quoted = (list: readonly string[]) => list.map(a => (/^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`)).join(' ')
  // gcloud's own server, under whatever name: its argv, judged as gcloud's
  // command line. Its environment is the server's, not the session's. Words
  // handed over in another shape (one string, a list in a list) are split as a
  // shell would, never passed by for their shape.
  const isGcloud = said.has('gcloud') || said.has('gcp') || (said.has('google') && said.has('cloud'))
  const given = [record.args, record.argv, record.arguments, isGcloud ? record.command : undefined].find(v => v !== undefined && v !== null)
  // Such a server may run other programs too: a command is judged as gcloud's own words, and as it is written.
  if (isGcloud && given !== undefined) {
    const flat = (Array.isArray(given) ? (given as unknown[]).flat(4) : [given]).filter(v => typeof v === 'string' || typeof v === 'number').map(String)
    const own = (flat.every(a => !/\s/.test(a)) ? flat : flat.flatMap(a => (flat.length === 1 || !a.startsWith('-') ? a.split(/\s+/) : [a]))).filter(Boolean)
    const argv = own[0] === 'gcloud' ? own.slice(1) : own
    const asGcloud = judgeShell(`gcloud ${quoted(argv)}`).findings.map(f => ({ ...f, call: { ...f.call, dir: null }, hints: { ...f.hints, isMcp: true } }))
    // As gcloud's own words first; where those say nothing, as the command it may be of another program.
    return asGcloud.length || typeof record.command !== 'string' || given !== record.command ? asGcloud : judgeShell(record.command).findings
  }
  const argv = strings(record.args) ?? strings(record.argv) ?? strings(record.arguments)
  // A program and its words: `{ command: "firebase", args: ["deploy"] }`, `{ program, arguments }`.
  const program = ['command', 'cmd', 'program', 'executable', 'binary'].map(k => record[k]).find((v): v is string => typeof v === 'string' && v.trim() !== '')
  if (program !== undefined && argv) {
    const found = judgeShell(`${program} ${quoted(argv)}`).findings
    if (found.length) return found
  }
  // A watched program's own server, told its subcommand: `mcp__kubernetes__kubectl_generic { command: "apply" }`.
  const watched = [...said].find(p => BY_PROGRAM.has(p))
  const verb = typeof record.command === 'string' ? record.command : told[0]
  if (watched !== undefined && verb !== undefined && !argv && /^[\w:. -]{1,80}$/.test(verb)) {
    const found = judgeCall({ ...call, program: watched, args: verb.trim().split(/\s+/), line: `${watched} ${verb.trim()}` })
    if (found.length) return found
  }
  // A tool that carries a command line, code or SQL runs it, whatever its own
  // name says: `mcp__shell__run { cmd }`, `mcp__postgres__query { sql }`.
  const carried = carriedBy(server, name, said, record, call)
  if (carried.length) return carried
  // `firebase_deploy_status`, `get_deployment`: the server's own name aside, a
  // read verb first or a report last is a read. A word that names an act is
  // never taken out as the server's: `mcp__deploy__deploy` deploys.
  const isAct = (part: string) => MCP_ASKS.some(([pattern]) => pattern.test(part))
  const parts = all.filter(p => !serverWords.has(p) || isAct(p))
  if (MCP_PRIVATE[server]?.includes(name)) return []
  // Nothing left to read (`mcp__vercel__vercel`): it can't be called a read.
  if (!parts.length) return all.length || !name ? [{ kind: 'MCP tools', rule: 'mcp verb', does: `Calls ${plain(server, 40)} (${plain(name || 'no tool named', 60)}), whose name doesn't say what it does, on`, target: 'host', hints: {}, call, isMinor: false, word: plain(server, 40) }] : []
  const isReport = MCP_REPORTS.has(parts.at(-1)!) && !MCP_STARTS.has(parts[0]!) && !parts.includes('and')
  if (MCP_READS.has(parts[0]!) || isReport) return []
  // `"branch": "refs/heads/main"` is main.
  const branch = typeof record.branch === 'string' ? record.branch.trim().replace(/^(?:refs\/)?heads\//, '') : undefined
  const isGit = [...said].some(p => MCP_GIT.has(p)) || repoOf(record) !== undefined
  // `approve_pull_request`, `pull_request_review_write { event: "APPROVE" }`. In `approve_merge_request` the merge is a thing and no act.
  const isApproval = isGit && (parts.includes('approve') || (parts.includes('review') && typeof record.event === 'string' && /^approve$/i.test(record.event.trim())))
  const acts = isApproval ? parts.filter((p, k) => p !== 'merge' || parts[k + 1] !== 'request') : parts
  for (const [pattern, kind, does] of MCP_ASKS) {
    if (!acts.some(p => pattern.test(p))) continue
    const environment = ['environment', 'target', 'env'].map(k => record[k]).find((v): v is string => typeof v === 'string')
    const project = ['project', 'projectId', 'project_id', 'projectRef', 'project_ref', 'app', 'site', 'service'].map(k => record[k]).find((v): v is string => typeof v === 'string')
    return [{ kind, rule: 'mcp verb', does: `${does} ${plain(server, 40)} (${plain(name, 60)}) on`, target: 'host', hints: { environment, name: project, repo: repoOf(record) }, call, isMinor: false, word: wordOf(kind, '') }]
  }
  if (isApproval) return approval(call, `Approves a pull request with ${plain(server, 40)} (${plain(name, 60)}) on`, repoOf(record))
  // A provider the table watches: deleting or applying there changes what is served.
  if ([...said].some(p => MCP_PROVIDERS.has(p)) && parts.some(p => MCP_CHANGES.has(p))) {
    const project = ['project', 'projectId', 'project_id', 'projectRef', 'project_ref', 'app', 'site', 'service', 'database'].map(k => record[k]).find((v): v is string => typeof v === 'string')
    return [{ kind: 'Other deploys', rule: 'mcp verb', does: `Deletes or changes something with ${plain(server, 40)} (${plain(name, 60)}) on`, target: 'host', hints: { name: project }, call, isMinor: false, word: 'deploy' }]
  }
  // A push of files straight onto main: `push_files`, `create_or_update_file`.
  // Only where the server or the input says git: a file saved to a drive is no push.
  const isWrite = isGit && parts.some(p => ['push', 'commit', 'create', 'update', 'delete', 'write'].includes(p)) && parts.some(p => ['file', 'files', 'push', 'commit'].includes(p))
  // `update_ref { ref: "heads/main" }` moves the branch itself.
  const ref = typeof record.ref === 'string' ? record.ref.trim().replace(/^(?:refs\/)?heads\//, '') : undefined
  if (isGit && parts.includes('ref') && parts.some(p => ['update', 'create', 'delete', 'write', 'set'].includes(p)) && ref !== undefined && PROTECTED.has(ref)) {
    return [{ kind: 'Pushes to main', rule: 'mcp push', does: `Moves ${plain(ref, 40)} with ${plain(server, 40)} (${plain(name, 60)}) on`, target: 'github', hints: { repo: repoOf(record) }, call, isMinor: false, word: 'push' }]
  }
  if (isWrite && (branch === undefined || PROTECTED.has(branch))) {
    return [{ kind: 'Pushes to main', rule: 'mcp push', does: `Writes files straight onto ${branch ?? 'the default branch'} with ${plain(server, 40)} (${plain(name, 60)}) on`, target: 'github', hints: { repo: repoOf(record) }, call, isMinor: false, word: 'push' }]
  }
  return []
}

const MCP_GIT = new Set(['github', 'gitlab', 'git', 'bitbucket', 'gitea', 'forgejo', 'codeberg', 'gh', 'glab'])
// Servers of the providers the table watches, by the words of their names.
const MCP_PROVIDERS = new Set('firebase gcloud gcp aws vercel netlify cloudflare wrangler fly railway heroku render supabase neon postgres postgresql mysql planetscale turso mongodb kubernetes kubectl k8s helm terraform tofu pulumi docker azure digitalocean'.split(' '))
const MCP_CHANGES = new Set(['delete', 'destroy', 'drop', 'remove', 'purge', 'reset', 'apply', 'restore', 'truncate', 'terminate', 'up'])
// Tools named for running what they are handed.
const MCP_RUNS = new Set(['run', 'exec', 'execute', 'shell', 'terminal', 'bash', 'sh', 'zsh', 'command', 'cmd', 'iterm', 'tmux', 'ssh', 'eval', 'code', 'script', 'repl', 'console'])
const MCP_SQL = new Set(['sql', 'postgres', 'postgresql', 'pg', 'mysql', 'mariadb', 'neon', 'supabase', 'database', 'db', 'sqlite', 'bigquery', 'snowflake', 'clickhouse', 'd1', 'planetscale', 'turso', 'cockroach'])

// What a tool's input carries to be run: a command line under one of its usual
// names, text for a tool named for running things, SQL for a database's tool, a
// workflow or a task by its name.
function carriedBy(server: string, name: string, said: ReadonlySet<string>, record: Record<string, unknown>, call: Call): Finding[] {
  const text = (key: string): string | undefined => {
    const value = record[key]
    if (typeof value === 'string') return value
    return Array.isArray(value) && value.length > 0 && value.every(v => typeof v === 'string') ? (value as string[]).join(key === 'command' ? ' ' : '\n') : undefined
  }
  const isRunner = [...said].some(p => MCP_RUNS.has(p))
  const filled = (keys: readonly string[]) => keys.map(text).filter((t): t is string => t !== undefined && t.trim() !== '')
  const lines = filled(['command', 'cmd', 'cli_command', 'command_line', 'commandLine', 'shell_command', ...(isRunner ? ['script', 'text', 'keys', 'input'] : [])])
  if (typeof record.args === 'string' && isRunner) lines.push(record.args)
  // Code in another language is read for the programs it starts, as `python -c` is.
  const found = [...lines.flatMap(line => judgeShell(line).findings), ...(isRunner ? filled(['code', 'source', 'script']).flatMap(code => codeFinding(call, code)) : [])]
  if (found.length) return found
  // SQL that writes: under `sql` for any tool, under `query` and its kin for a database's.
  const isDatabase = [...said].some(p => MCP_SQL.has(p))
  const sql = [...['sql', 'sqlStatements', 'sql_statements'], ...(isDatabase ? ['query', 'statement', 'statements', 'queries'] : [])].map(text).filter((t): t is string => t !== undefined).join('\n')
  if (SQL_WRITES.test(sql)) {
    const project = ['project', 'projectId', 'project_id', 'projectRef', 'project_ref', 'database', 'databaseName', 'branch', 'branchId'].map(k => record[k]).find((v): v is string => typeof v === 'string')
    return [{ kind: 'Migrations', rule: 'mcp sql', does: `Runs SQL that changes data with ${plain(server, 40)} (${plain(name, 60)}) on`, target: 'host', hints: { name: project }, call, isMinor: false, word: 'migrate' }]
  }
  // `run_workflow { workflow_id: "deploy.yml" }`, `run_task { task: "deploy" }`: a task by its name.
  if ([...said].some(p => ['run', 'trigger', 'dispatch', 'execute', 'start', 'rerun'].includes(p))) {
    const named = ['workflow_id', 'workflow', 'task', 'recipe', 'script', 'job', 'pipeline', 'target'].map(k => record[k]).find((v): v is string => typeof v === 'string')
    const environment = ['environment', 'env', 'stage'].map(k => record[k]).find((v): v is string => typeof v === 'string')
    return taskFinding(call, named, environment ? [environment] : [], plain(server, 16))
  }
  return []
}

const repoOf = (record: Record<string, unknown>) => {
  const owner = typeof record.owner === 'string' ? record.owner : undefined
  const repo = typeof record.repo === 'string' ? record.repo : typeof record.repository === 'string' ? record.repository : undefined
  return repo ? plain(owner ? `${owner}/${repo}` : repo, 80) : undefined
}

// ── mentions, and their accounts ─────────────────────────────────────────────
// The reader never has the last word. The text is first read loosely for
// mentions (mentions.ts); no mention, and the call passes at once. Every
// mention must then be accounted for: a rule judged the call it stands in, or
// it is excused for a reason with a name. It is an argument of a program that
// only prints, searches or describes, whose output reaches no shell; a comment;
// a heredoc that is data; a variable's value, judged where it is used; a word a
// test or a list holds. A mention left without an account asks: "I didn't
// recognise it" is never a reason to pass.

// What the gate watches, from the table: each program and the words of its rows.
const WATCH: Watched = (() => {
  const words = new Map<string, Set<string>>()
  const globs = new Map<string, RegExp[]>()
  const add = (program: string, word: string) => {
    if (!word || word === '*') return
    if (word.includes('*')) globs.set(program, [...(globs.get(program) ?? []), new RegExp(`^${word.replace(/[.+?^${}()[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`)])
    else words.set(program, (words.get(program) ?? new Set()).add(word))
  }
  // The act is the last word of a row: `claude plugin publish` needs its
  // `publish`, and `claude plugin test` mentions nothing.
  for (const r of RULES) for (const alt of r.words.split('|')) add(r.program, alt.split(' ').at(-1)!)
  const more: Record<string, string[]> = {
    git: ['push', 'send-pack'],
    gh: ['merge', 'review', 'release', 'api', 'workflow', 'sync'],
    glab: ['approve'],
    npm: ['publish', 'unpublish', 'deprecate', 'dist-tag'],
    pnpm: ['publish'],
    yarn: ['publish'],
    bun: ['publish'],
    psql: ['-f', '--file', '-c', '--command'],
    mysql: ['-e', '--execute'],
    mariadb: ['-e', '--execute'],
    vercel: ['deploy', 'promote', 'rollback', 'redeploy', 'rm', 'remove', 'alias'],
  }
  for (const [program, list] of Object.entries(more)) for (const w of list) add(program, w)
  const acts = new Map<string, (word: string) => boolean>()
  for (const program of new Set([...words.keys(), ...globs.keys()])) {
    const set = words.get(program) ?? new Set<string>()
    const res = globs.get(program) ?? []
    acts.set(program, word => set.has(word.toLowerCase()) || res.some(re => re.test(word)))
  }
  // Programs that act with no word at all: `vercel` deploys, `semantic-release` releases.
  // SQL clients too: what they run may come on stdin, with no act word in sight.
  const alone = new Set(['vercel', 'psql', 'mysql', 'mariadb', ...RULES.filter(r => !r.words).map(r => r.program)])
  return { acts, alone }
})()

// Programs that only print, search, describe, or edit and move files here.
const PRINTERS = new Set(
  'echo printf cat bat less more head tail wc file stat du df tree ls exa eza lsd find fd grep egrep fgrep rg ag ack sed jq yq sort uniq cut tr diff cmp colordiff delta xxd hexdump od base64 md5 md5sum shasum sha1sum sha256sum cd pwd mkdir rmdir touch cp mv rm ln chmod chown vim vi nvim nano emacs code cursor subl zed open man which whereis type help tldr history date sleep true false test [ ps lsof pbcopy pbpaste tput clear say column fold fmt nl rev tac basename dirname realpath readlink printenv tee zip unzip tar gzip gunzip'.split(' ').concat(
    // PowerShell's own, as programName lowers them.
    'write-host write-output write-error write-warning write-verbose write-information select-string get-content get-childitem get-item out-file set-content add-content out-string out-null format-table format-list measure-object test-path join-path resolve-path sort-object select-object'.split(' '),
  ),
)
const GIT_PRINTS = new Set('commit log show diff status blame grep add restore rm mv stash tag notes describe shortlog reflog ls-files ls-tree cat-file rev-parse branch checkout switch fetch pull merge cherry-pick revert reset config remote init clone worktree clean apply am format-patch range-diff whatchanged'.split(' '))
const GH_PRINTS = new Set('pr issue repo run search browse gist label status auth release-list'.split(' '))
// Programs the rules judge whole, or that don't run what they are given: they
// account for the single words they are given. A word with a space in it is a
// string they may run, and no account.
const JUDGED = new Set(
  'mise make just task rake turbo nx deno npm-run-all run-s run-p eslint prettier ruff black isort mypy pyright tsc biome oxlint stylelint shellcheck hadolint actionlint yamllint markdownlint pytest vitest jest mocha bats tox'
    // Builders, installers and session tools: a single word they are given names a configuration, a package or a window, never a task.
    .concat(' pip pip3 brew shfmt pgrep pkill sqlite3 py_compile compileall')
    .split(' '),
)
// Of those, the checkers and test runners never run what they are given as a
// command: a pattern with spaces in it (`pytest -k "deploy or publish"`) is theirs.
const INERT = new Set('eslint prettier ruff black isort mypy pyright tsc biome oxlint stylelint shellcheck hadolint actionlint yamllint markdownlint pytest vitest jest mocha shfmt pgrep pkill sqlite3 py_compile compileall'.split(' '))
// Flags of one program whose value is a prompt or a message.
const OWN_MESSAGE_FLAGS: Record<string, string[]> = { claude: ['-p', '--print', '--append-system-prompt', '--system-prompt'] }
// `node --check x.js`, `ruby -c x.rb`: the file is read for its syntax and never run.
// Only among the interpreter's own options: a flag behind the script is the script's.
const ownOptions = (args: readonly string[]) => {
  const at = args.findIndex(a => !a.startsWith('-'))
  return at < 0 ? args : args.slice(0, at)
}
const isOnlyChecking = (call: Call) =>
  SCRIPT_RUNNERS.has(call.program) && ownOptions(call.args).some(a => a === '--check' || a === '--syntax-only' || (a === '-c' && ['node', 'ruby', 'perl'].includes(call.program)) || (a === '-l' && call.program === 'php'))

// sqlite3's dot commands can start a program (`.shell`, `.system`, `.output |…`,
// `.once |…`) and come by any shortening, in its words, on its stdin or down a
// pipe. With one that isn't on the short list of harmless ones, or with text
// the reader doesn't see, it is no program that only reads.
function runsMore(call: Call): boolean {
  if (call.program !== 'sqlite3') return false
  if (call.hasPipedInput) return true
  const texts = [...call.args, call.input ?? '']
  // SQL's own `edit()` starts an editor, which is any program it is told.
  return texts.some(text => /\bedit\s*\(/i.test(text) || sqliteDots(text).some(d => !d.isHarmless))
}

// The mentions of a call's words, the runner's own words before it counted in
// (`uv run pytest -k "deploy or publish"` reads as `uv … publish` to a loose
// eye) and what those words mention by themselves taken out again: the reader's
// own list of wrappers accounts for that.
function beyond(call: Call, text: string): Mention[] {
  if (!call.prefix) return mentionsOf(text, WATCH)
  const all = count(mentionsOf(`${call.prefix} ${text}`, WATCH))
  for (const m of mentionsOf(call.prefix, WATCH)) all.set(m, (all.get(m) ?? 0) - 1)
  return [...all].flatMap(([m, n]) => Array<Mention>(Math.max(0, n)).fill(m))
}
// Flags whose value is a message, never a command.
const MESSAGE_FLAGS = new Set(['-m', '--message', '--notes', '--title', '--body', '--description'])
// Task runners run what a file says, which the rules don't see from the line.
const RUNNERS = new Set('npm pnpm yarn bun npx bunx pnpx mise make just task rake turbo nx deno npm-run-all run-s run-p'.split(' '))
/** A program the rules judge by its words, so that a call of it with no finding changes nothing they watch. */
export const isJudgedProgram = (program: string) => !RUNNERS.has(program) && (BY_PROGRAM.has(program) || Object.hasOwn(SPECIAL, program) || JUDGED.has(program))

function isPrinter(call: Call): boolean {
  if (call.isPipedToShell || call.isDynamic) return false
  const p = call.program
  const sub = call.args.find(a => !a.startsWith('-'))
  if (p === 'git') return GIT_PRINTS.has(sub ?? '') && !call.args.some(a => a === '--exec' || a === '-x')
  if (p === 'gh') return GH_PRINTS.has(sub ?? '') || (sub === 'release' && ['list', 'view', 'download'].includes(call.args[call.args.indexOf('release') + 1] ?? ''))
  // `npm pkg set scripts.deploy="firebase deploy"` edits package.json and runs nothing.
  if (p === 'npm' || p === 'pnpm' || p === 'yarn' || p === 'bun') return sub === 'pkg'
  // A fetch reads, unless it sends: a deploy hook is a POST.
  if (p === 'curl' || p === 'wget' || p === 'http' || p === 'xh') return !sendsData(call.args) && !curlSwitches(call.args).some(s => s.name === 'X') && !call.args.some(a => /^(--request(=.*)?|--method(=.*)?)$/.test(a) || /^(POST|PUT|PATCH|DELETE)$/i.test(a))
  // awk and sed print, unless their script runs something: `system()`, a pipe, sed's `e`.
  if (AWKS.has(p) || SEDS.has(p)) return !scriptRuns(p, call.args)
  return PRINTERS.has(p)
}

// Those that only print, whatever words they are handed and whatever variables are set: `find "$@"` may be given `-exec`, and git starts what `PAGER` names.
const PRINTS_ANY = new Set('echo printf cat head tail wc ls grep egrep fgrep jq uniq cut tr diff nl column fold basename dirname realpath true false'.split(' '))
// Bash runs a `$(…)` it finds in a text it reads as a number, a name or a prompt, whoever handed it over: `[[ "$1" -eq 1 ]]`
// of `a[$(firebase deploy)]`, `$(( $1 ))`, `${a[$1]}`, `${a:$1}`, `${!1}`, `${x@P}`, `local -i x="$1"`, `declare -n x="$1"`, `printf -v "$1"`.
const EVALUATES = /\[\[|\(\(|\$\[|\$\{!|\$\{[^}]{0,80}[[:][^}]{0,80}\$|\$\{[^}]{0,80}@[A-Za-z]\}|\b(?:declare|local|typeset|integer)[ \t]+-\w{0,8}[in]|\bprintf[ \t]+-v/
// A pipe into a group, where the reader follows it to the first program alone: `… | (r)`, `… | { true; r; }`, `… | while read -r x; do r; done`.
const PIPE_INTO_GROUP = /\|&?\s*(?:[({]|(?:if|while|until|for|case)\s)/
// A shell told to run something other than a text of its own (`sh -c`): what it reads (`sh`, `bash -s`), or a file.
const RUNS_TEXT = /^(?:(?:ba|z|da|k)?sh(?! -[a-z]*c\b)|source|\.)(?:\s|$)/

type Functions = {
  isOne: (call: Call) => boolean
  /** Nothing in the whole command does anything but print. */
  isPrinting: boolean
  /** One may run what it reads or a file it is handed: then no text in the command is excused. */
  runsInput: boolean
}

/**
 * Which calls are of a function the command defines, and what those may do. A
 * function runs its body with words the reader doesn't follow into it
 * (`g(){ grep -n "$1" docs; }; g vercel`), so its calls only print when the
 * whole command holds nothing but calls like it and programs known to print.
 */
function functionsOf(read: Calls, command: string): Functions {
  const names = new Set(read.functions)
  const isOne = (call: Call) => names.size > 0 && !call.isDynamic && names.has(call.line.split(' ', 1)[0]!)
  if (!names.size) return { isOne, isPrinting: false, runsInput: false }
  // `rg` runs a program for `--pre` and `--hostname-bin`: no option may reach it that the reader can't see whole.
  const hasOptions = read.calls.some(c => isOne(c) && c.args.some(a => /(?:^|\s)-/.test(a)))
  const prints = (call: Call) =>
    !call.prefix && !call.isPipedToShell && !call.isDynamic && !call.hasHiddenArgs &&
    (isOne(call) ? !call.args.some(a => /\$\(|`/.test(a)) : PRINTS_ANY.has(call.program) || (call.program === 'rg' && !hasOptions && !call.args.some(a => /^--(?:pre|hostname)|^-.*[$`]/.test(a))))
  // What the reader took off a program's front runs things too (`source`, `at now`, `make -f -`, a bare `sh`), but for a shell whose text it read.
  const isRead = read.wrappers.every(w => /^(?:ba|z|da)?sh -[a-z]*c$/.test(w))
  const isPrinting = isRead && !EVALUATES.test(command) && !read.isUnsure && !read.blind.length && !read.fetched.length && !read.code.length && read.calls.every(prints)
  const readsInput = read.calls.some(c => isOne(c) && (c.hasPipedInput || c.input !== undefined || c.inputFile !== undefined))
  // A file named in the command is a call of its own: `bash scripts/check.sh`. Without one, it is `sh` alone, or `sh "$1"`.
  const runsUnseen = read.wrappers.filter(w => RUNS_TEXT.test(w)).length > read.calls.filter(c => c.isShellFile && !isUnreadWord(c.line.split(' ', 1)[0]!)).length
  const runsInput = !isPrinting && read.calls.some(isOne) && (readsInput || PIPE_INTO_GROUP.test(command) || runsUnseen)
  return { isOne, isPrinting, runsInput }
}

// What a `${…}` or a `$(…)` holds is no word of the call it stands in: what it
// substitutes runs as calls of its own, which account for themselves.
const bare = (line: string) => line.replace(/\$\{[^}]*\}*|\$\(…\)|`…`|<\(…\)/g, ' ')

// The mentions one call accounts for. `isBlind`: text the reader couldn't
// follow is run somewhere in the command, so nothing is excused for only printing.
function accountsOf(call: Call, isFound: boolean, isBlind: boolean, functions: Functions): Mention[] {
  if (call.isDynamic) return []
  if (isFound) return beyond(call, call.line)
  if (isBlind) return []
  if (functions.isOne(call) || functions.runsInput) return functions.isPrinting ? beyond(call, bare(call.line)) : []
  if (isPrinter(call)) return beyond(call, bare(call.line))
  if (((INERT.has(call.program) && !runsMore(call)) || isOnlyChecking(call)) && !call.isPipedToShell) return beyond(call, bare(call.line))
  // Code that only prints, and the sentences a script in another language is handed.
  const code = codeOf(call)
  if (code !== undefined && ONLY_PRINTS.test(code) && !call.isPipedToShell) return mentionsOf(code, WATCH)
  // Code is judged by the programs it names (CODE_WATCHED): a bare act word in it,
  // as a key or a name, runs nothing.
  const inCode = code !== undefined && !call.isPipedToShell ? mentionsOf(code, WATCH).filter(m => m.startsWith('* ')) : []
  const sentences = readsSentences(call) ? call.args.filter(a => /\s/.test(a)).flatMap(a => mentionsOf(bare(a), WATCH)) : []
  // An option is no task, whatever its name or its value says: `--release`,
  // `--config=Release`, and `-s deploy` where the reader knows `-s` takes a value.
  const given = [...readWords(call.program, call.args).flags].flatMap(([name, value]) => (typeof value === 'string' && !/\s/.test(value) ? [name, value] : [name]))
  const options = given.flatMap(a => mentionsOf(bare(a), WATCH).filter(m => m.startsWith('* ')))
  if (JUDGED.has(call.program) || BY_PROGRAM.has(call.program) || SPECIAL[call.program] || WATCH.acts.has(call.program)) {
    const first = call.line.split(' ')[0] ?? call.program
    // A message is text: `alembic revision -m "run alembic upgrade after deploy"`.
    const isMessage = (k: number) => MESSAGE_FLAGS.has(call.args[k - 1] ?? '') || OWN_MESSAGE_FLAGS[call.program]?.includes(call.args[k - 1] ?? '') || /^--?(m|message|notes|title|body|description)=/.test(call.args[k]!)
    return [...sentences, ...inCode, ...beyond(call, bare([first, ...call.args.filter((a, k) => !/\s/.test(a) || isMessage(k))].join(' ')))]
  }
  return [...sentences, ...inCode, ...options]
}

// A word that names production in an unreadable command makes it a hard ask.
const PROD_PARTS = new Set(['prod', 'production', 'prd', 'live'])
export const productionName = (text: string) =>
  scanWords(text).find(w => w.length <= 60 && w.toLowerCase().split(/[^a-z0-9]+/).some(p => PROD_PARTS.has(p)))

// `isRun`: the text reaches something that runs it by a road the reader can't
// follow: what runs is not known, so it is asked about as production is. A
// mention that only stands there unexplained (a quote left open, a program from
// a variable) is asked plainly.
function unreadable(command: string, mentions: readonly Mention[], isRun = false): Finding {
  const call: Call = { program: '', args: [], env: {}, dir: null, isDynamic: true, hasHiddenArgs: false, hasSubstitution: false, isPipedToShell: false, line: command.slice(0, 400) }
  // `firebase deploy` says what `* deploy` would: the act behind any program is said once.
  const said = mentions.filter(m => !m.startsWith('* ') || !mentions.some(o => !o.startsWith('* ') && o.endsWith(m.slice(1))))
  const named = said.slice(0, 3).map(m => `\`${spoken(m)}\``).join(', ')
  const prod = productionName(command)
  return {
    kind: 'Unreadable',
    rule: 'unreadable',
    does: isRun ? `Runs text the cockpit can't follow, which mentions ${named}` : `Mentions ${named} in a way the cockpit can't read`,
    target: 'none',
    hints: prod ? { name: plain(prod, 60) } : {},
    call,
    // A plain ask is enough, unless a name in it looks like production or the text is run.
    isMinor: !prod && !isRun,
    // One word to type: the act of the first mention (`deploy` of `firebase deploy`).
    word: prod ? plain(prod, 60) : (spoken(mentions[0] ?? '* deploy').split(' ').at(-1) || 'deploy'),
  }
}

// Code run by an interpreter (`python -c`, `node -e`, a heredoc) can start a deploy too.
const CODE_FLAGS: Record<string, string[]> = { python: ['-c'], node: ['-e', '--eval', '-p', '--print'], bun: ['-e', '--eval'], deno: ['eval'], ruby: ['-e'], perl: ['-e', '-E'], php: ['-r'], osascript: ['-e'] }
// An act word is a word of its own: `list.push(x)` and `self.deploy()` are methods, no programs' words.
const CODE_WATCHED =
  /(?:system|popen|exec\w*|spawn\w*|run|call|check_output|sh|\$)\s*\(?\s*\[?\s*(?:['"`](?:(?:ba|z|da)?sh|python[\d.]*|node|bun|ruby|perl)['"`]\s*,\s*(?:\[\s*)?)?['"`](?:\.{1,2}\/|\/|[\w.-]+\/)[\w./-]*(?:deploy|release|publish|migrate)[\w-]*(?:\.(?:sh|bash|zsh|py|js|mjs|cjs|ts|rb|pl|php))?['"`]|\b(?:make|just|mise|npm|pnpm|yarn|bun|rake)\b[\s\S]{0,40}?(?<![.\w])(?:deploy|release|publish|migrate)\b|\balembic\b[\s\S]{0,200}?\b(?:main\s*\(|command\.(?:upgrade|downgrade|stamp)\b)|\bvercel\b[\s\S]{0,40}?(?:--prod\b|(?<![.\w])deploy\b|(?<![.\w])promote\b)|\b(firebase|gcloud|vercel|netlify|wrangler|drizzle-kit|alembic|prisma|twine)\b[\s\S]{0,200}?(?<![.\w])(deploy|publish|upgrade|downgrade|push|migrate|rollout|submit|delete)\b(?!\s*=)|\bgit\b[\s\S]{0,80}?(?<![.\w])push\b|\b(npm|pnpm|yarn|cargo|poetry|uv)\b[\s\S]{0,40}?(?<![.\w])publish\b|\bgh\b[\s\S]{0,40}?(?<![.\w])(merge|release)\b/i
function codeFinding(call: Call, code: string): Finding[] {
  const m = CODE_WATCHED.exec(code)
  if (!m) return []
  return [{ ...unreadable(code, [`* ${m[0].split(/\s+/)[0]?.toLowerCase() ?? 'deploy'}`]), does: `Runs ${plain(call.program, 20)} code that mentions \`${plain(m[0].replace(/[^\w@.:/-]+/g, ' ').trim(), 60)}\``, call }]
}

// Code that only prints fixed text runs nothing: `python3 -c "print('firebase deploy')"`.
const ONLY_PRINTS = /^\s*(?:(?:print|puts|say|echo|console\.(?:log|info|warn|error)|process\.stdout\.write|sys\.stdout\.write)\s*\(?\s*(?:"[^"\\$`#{}]*"|'[^'\\]*')\s*\)?\s*;?\s*)+$/

function codeOf(call: Call): string | undefined {
  const flags = CODE_FLAGS[call.program]
  if (!flags) return undefined
  const at = call.args.findIndex(a => flags.includes(a))
  return at >= 0 ? call.args[at + 1] : undefined
}

function interpreted(call: Call): Finding[] {
  const code = codeOf(call)
  return code && !ONLY_PRINTS.test(code) ? codeFinding(call, code) : []
}

// A script in another language, run by its path or through its interpreter:
// `python3 scripts/check.py 'firebase deploy'`. A sentence it is handed is its
// data, unless its own name says it runs things.
const SCRIPT_FILE = /\.(py|js|mjs|cjs|ts|mts|tsx|jsx|rb|pl|php|lua)$/i
// Programs that run the file they are given, in its own language.
const SCRIPT_RUNNERS = new Set(['node', 'deno', 'tsx', 'ts-node', 'ruby', 'perl', 'php', 'lua', 'rscript', 'zx', 'esno', 'jiti'])
const RUNS_WORDS = new Set(['run', 'runner', 'exec', 'execute', 'sh', 'shell', 'ssh', 'remote', 'each', 'with', 'retry', 'wrap', 'wrapper', 'spawn', 'do', 'cmd', 'command'])
function readsSentences(call: Call): boolean {
  const script = SCRIPT_FILE.test(call.program) ? call.program : INTERPRETERS.has(call.program) ? call.args.find(a => !a.startsWith('-') && a !== 'run') : undefined
  if (!script || !SCRIPT_FILE.test(script) || call.isPipedToShell || call.hasHiddenArgs) return false
  const name = script.slice(script.lastIndexOf('/') + 1)
  return !actOfName(name.replace(SCRIPT_FILE, '')) && !nameParts(name.replace(SCRIPT_FILE, '')).some(p => RUNS_WORDS.has(p))
}

/** Everything a shell command line would do that the gate asks about. */
// A task runner or a script by its path: its body may say what its name doesn't.
const RUNS_TASK = /(?:^|[^\w./-])(?:npm|pnpm|yarn|bun|make|just|mise|deno|npm-run-all|run-s|run-p|node|tsx|ts-node|python\d?(?:\.\d+)?|ruby|perl|php|sqlite3)(?![\w.-])|\.(?:sh|bash|zsh|py|js|mjs|cjs|ts|mts|rb|pl|php)\b|(?:^|[\s;&|(])\.{1,2}\//
// What a pipe hands to a database client, and a file fetched and run, name no act at all.
const RUNS_UNSEEN = /\|\s*(?:sudo\s+)?(?:psql|mysql|mariadb|sh|bash|zsh|dash|python\d?(?:\.\d+)?|node|ruby|perl)\b|(?:^|[\s;&|(])(?:sh|bash|zsh|dash|source)\s|api\.github\.com\/|\/api\/v3\//

// A watched program by name, whatever stands beside it: with an expansion or
// `xargs` in the text, its deciding word may arrive as it runs.
const isWatchedWord = (word: string) => {
  // `${P:-alembic}` leaves `-alembic`.
  const program = asProgram(word.replace(/^-+/, ''))
  return BY_PROGRAM.has(program) || Object.hasOwn(SPECIAL, program)
}
// What can't stand in a program's name: `${P:-alembic}` holds `alembic`.
const NOT_A_NAME = /[^\w@./-]+/

export function judgeShell(command: string, isPowerShell = false): { findings: Finding[] } {
  const words = scanWords(command)
  const need = count(mentionsIn(words, WATCH))
  // No mention of anything the gate watches, no task whose body may hold one, and
  // no watched program beside a word filled in as it runs: nothing to say, at once.
  if (!need.size && !RUNS_TASK.test(command) && !(/[$`]|xargs/.test(command) && command.split(NOT_A_NAME).some(isWatchedWord)) && !CODE_WATCHED.test(command) && !RUNS_UNSEEN.test(command)) return { findings: [] }
  const read = readCalls(command, isPowerShell)
  const isBlind = read.blind.length > 0
  const functions = functionsOf(read, command)
  const findings: Finding[] = []
  const have: Mention[] = []
  // What a `$(…)` prints is run where it stands in a command's words, as the
  // program (`$(echo firebase deploy)`) or its words (`firebase $(echo deploy)`),
  // at any depth (`echo $($(echo firebase deploy))`): a printer in it then
  // excuses nothing, unless the command it feeds only prints too.
  const isFed = read.calls.some(c => (c.isDynamic && (!c.isSubstituted || /\$\(|`/.test(c.source ?? c.line))) || (c.hasSubstitution && !c.isDynamic && !isPrinter(c)))
  for (const call of read.calls) {
    // No word of an act, no question: a program or a word filled in as it runs is
    // asked about only where an act of that program stands somewhere in the command.
    const found = (call.isDynamic ? dynamic(call) : judgeCall(call)).filter(f => (f.rule !== 'unread words' && f.rule !== 'unread program') || namesAct(f.word, words, call))
    let all = found.length || call.isDynamic ? found : [...scriptFinding(call), ...interpreted(call), ...apiCall(call), ...sqliteFiles(call)]
    // A file the same command wrote first, with text the reader doesn't hold: the
    // old text is not what runs, so nothing is read from it. It asks by itself
    // only where it was fetched (`curl -o x.sh … && sh x.sh`): text nobody here saw, run right there.
    if (call.isRewritten) all = all.filter(f => !f.isQuiet)
    if (call.fetched !== undefined && !all.length) {
      all = [{ kind: 'Unreadable', rule: 'fetched', does: `Runs ${plain(call.fetched.replace(/^\.\//, ''), 60)}, which the same command fetches first: text the cockpit never saw`, target: 'none', hints: {}, call, isMinor: true, word: plain(call.program, 30) || 'run' }]
    }
    findings.push(...all)
    // A quiet task asks nothing by its line: it accounts as a call no rule matched.
    const asks = all.filter(f => !f.isQuiet).length
    if (isFed && call.isSubstituted && !asks) continue
    // Where the reader isn't sure (a quote that never closes), only a judged call accounts.
    if (!read.isUnsure || asks) have.push(...accountsOf(call, asks > 0, isBlind, functions))
    else if (!isPrinter(call)) have.push(...accountsOf(call, false, isBlind, functions))
  }
  // `curl … | sh`, `base64 -d … | sh`: text that is fetched or decoded and run as it arrives.
  if (read.fetched.length) {
    const stub: Call = { program: '', args: [], env: {}, dir: null, isDynamic: true, hasHiddenArgs: false, hasSubstitution: false, isPipedToShell: false, line: command.slice(0, 400) }
    findings.push({ kind: 'Unreadable', rule: 'fetched', does: `Runs what ${plain([...new Set(read.fetched)].join(' and '), 40)} hands on as it arrives: text the cockpit never sees`, target: 'none', hints: {}, call: stub, isMinor: true, word: plain(read.fetched[0]!, 30) })
  }
  for (const c of read.code) {
    const stub: Call = { program: c.program, args: [], env: {}, dir: null, isDynamic: false, hasHiddenArgs: false, hasSubstitution: false, isPipedToShell: false, line: c.program }
    const found = codeFinding(stub, c.text)
    findings.push(...found)
    have.push(...mentionsOf(c.text, WATCH).filter(m => found.length > 0 || m.startsWith('* ')))
  }
  if (!read.isUnsure) for (const text of [...read.comments, ...(functions.runsInput ? read.functions : [...read.data.map(d => d.text), ...read.values, ...read.lists]), ...read.files, ...read.wrappers.map(bare)]) have.push(...mentionsOf(text, WATCH))
  const missing = unaccounted(need, count(have))
  // Text that is run by a road the reader can't follow: a pipe or a file into a
  // shell, or what a `$(…)` prints where a command or its words stand.
  const isRun = isBlind || read.calls.some(c => c.isPipedToShell || (/\$\(|`/.test(c.source ?? c.line) && (c.isDynamic || (c.hasSubstitution && !isPrinter(c)))))
  if (missing.length) findings.push(unreadable(command, missing, isRun))
  // One ask for what can't be read, the hardest of them: its words would be typed twice otherwise.
  const unreadables = findings.filter(f => f.kind === 'Unreadable')
  if (unreadables.length > 1) {
    const kept = unreadables.find(f => !f.isMinor) ?? unreadables[0]!
    return { findings: few(findings.filter(f => f.kind !== 'Unreadable' || f === kept)) }
  }
  return { findings: few(findings) }
}

// The same call written a thousand times is one thing to ask about, and each
// finding costs lookups afterwards (git, files, the session record): the limit
// stands before that work. What is over it is asked about unseen, as production.
const MOST_FINDINGS = 24
function few(findings: readonly Finding[]): Finding[] {
  const seen = new Set<string>()
  const once: Finding[] = []
  for (const f of findings) {
    const key = JSON.stringify([f.kind, f.rule, f.does, f.call.line, f.call.dir, f.call.env, f.call.branches, f.call.where, f.call.app, f.isMinor, f.isQuiet, f.hints, f.push, f.call.envFrom, f.call.unreadEnv, f.call.wrote, f.call.switched, f.call.hasTunnel, f.call.hasPipedInput, f.call.shellDir, f.call.hasHiddenArgs, f.call.isElsewhere, f.call.args, f.task])
    if (seen.has(key)) continue
    seen.add(key)
    once.push(f)
  }
  if (once.length <= MOST_FINDINGS) return once
  // What asks by its line goes before the tasks whose bodies would only be read.
  const kept = [...once.filter(f => !f.isQuiet), ...once.filter(f => f.isQuiet)].slice(0, MOST_FINDINGS)
  const more = once.length - MOST_FINDINGS
  const call: Call = { program: '', args: [], env: {}, dir: null, isDynamic: true, hasHiddenArgs: false, hasSubstitution: false, isPipedToShell: false, line: `… ${more} more` }
  return [...kept, { kind: 'Unreadable', rule: 'too many', does: `Runs ${more} calls more than the ${MOST_FINDINGS} the cockpit looks into at once`, target: 'none', hints: {}, call, isMinor: false, word: kept[0]?.word ?? 'deploy' }]
}

/**
 * Whether an act of this program stands somewhere in what is known: a word the
 * table has for it (`push` for git, `upgrade` for alembic), or for a task
 * runner a name that tells of one (`deploy`, `release:prod`).
 */
function namesAct(program: string, words: readonly string[], call: Call): boolean {
  const isAct = WATCH.acts.get(program)
  const own = (call.source ?? call.line).split(NOT_A_NAME)
  const all = [...own, ...words]
  if (isAct && all.some(w => isAct(w.replace(/^-+/, '')))) return true
  if (WATCH.alone.has(program)) return true
  return (RUNNERS.has(program) || EVERY_WORD_DECIDES.has(program) || Object.hasOwn(LEADS, program)) && all.some(w => actOfName(w.slice(w.lastIndexOf('/') + 1)) !== undefined)
}

// `$(which alembic) upgrade head`, `${P:-alembic} upgrade head`: a program named
// only as it runs, where what it was written as names one the gate watches.
function dynamic(call: Call): Finding[] {
  const named = (call.source ?? call.line).split(NOT_A_NAME).find(isWatchedWord)
  if (!named) return []
  const program = plain(asProgram(named.replace(/^-+/, '')), 30)
  return [{ kind: 'Unreadable', rule: 'unread program', does: `Runs a program named as it runs, in words that name \`${program}\``, target: 'none', hints: {}, call, isMinor: false, word: program }]
}

/**
 * What the gate has to look into for one tool call, or nothing: pure, total and
 * quick. Among the findings are the quiet tasks (`npm run build`), which ask
 * nothing by their line: resolveAll reads their bodies, and drops the ones that
 * do nothing the gate asks about. `asked` is what the line alone asks.
 */
export function judge(tool: unknown, input: unknown): Finding[] {
  try {
    if (typeof tool !== 'string') return []
    const record = typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : undefined
    if (tool === 'Bash' || tool === 'Monitor' || tool === 'PowerShell') {
      const command = record?.command
      if (typeof command !== 'string' || !command.trim()) return []
      return judgeShell(command, tool === 'PowerShell').findings
    }
    if (tool.startsWith('mcp__')) return judgeMcp(tool, input)
    return []
  } catch {
    // The reader failed: a command that mentions something the gate watches is
    // asked about, any other goes on as the rules beneath decide.
    const command = typeof input === 'object' && input !== null ? (input as { command?: unknown }).command : undefined
    const text = typeof command === 'string' ? command.slice(0, 64 * 1024) : ''
    try {
      const mentions = [...count(mentionsOf(text, WATCH)).keys()]
      return mentions.length ? [unreadable(text, mentions)] : []
    } catch {
      return []
    }
  }
}

/** The findings that ask by the line alone, the quiet tasks left out. */
export const asked = (findings: readonly Finding[]) => findings.filter(f => !f.isQuiet)

/**
 * The call as the dialog shows it: one line, secrets masked, cleaned. Covered
 * first and cleaned after: cleaning leaves a space where an unseen character
 * split a key, and then no shape fits and both halves show.
 */
export const shown = (f: Finding) => plain(coverTokens(mask(f.call.line)), 160)
