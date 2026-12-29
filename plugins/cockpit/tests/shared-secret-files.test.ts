// Which files the tabs keep closed, told by their path alone. Held as two
// lists: what must be locked, and what sounds like it and must stay open.
import { expect, test } from 'claude-code/testing'

import { secretFile, secretFolder } from '../hooks/shared/secret-files'

const LOCKED: Record<string, readonly string[]> = {
  'the person’s own rule: every .env file but the example': [
    '.env', '.ENV', '.env.local', '.env.production', '.env.development.local', '.env.sample', '.env.template', '.env-prod', '.env_local', '.envrc',
    'apps/web/.env', '.env.example.local', '.env.local.example', '.env.example.bak', '.env.example~', '.env/bin/activate', '.env.d/db', '.envs/.production/.postgres', 'my.env', 'docker/web.env', 'prod.env.local', '.dev.vars',
  ],
  'Google and Firebase': [
    'serviceAccountKey.json', 'service-account.json', 'service-account.example.json', 'locales/en/credentials.json', 'service_account.json', 'deploy/service-account-prod.json', 'firebase-service-account.json',
    'acme-firebase-adminsdk-ab12c-0123456789.json', 'application_default_credentials.json', '.config/gcloud/credentials.db', '.config/gcloud/configurations/config_default',
    'client_secret.json', 'client_secret_123.apps.googleusercontent.com.json', '.config/configstore/firebase-tools.json', '.runtimeconfig.json', 'functions/.secret.local', 'token.json',
  ],
  'other clouds and tools': [
    '.aws/credentials', '.aws/config', 'credentials', 'credentials.json', 'credentials.csv', 'config/credentials.yml.enc', '.azure/accessTokens.json', '.kube/config', 'kubeconfig', 'prod.kubeconfig',
    '.docker/config.json', '.dockercfg', '.config/gh/hosts.yml', '.cargo/credentials.toml', '.vault-token', '.terraformrc', 'credentials.tfrc.json', 'terraform.tfstate', 'terraform.tfstate.backup',
    'prod.tfvars', 'prod.auto.tfvars.json', '.claude/.credentials.json', '.codex/auth.json', 'auth.json', '.gradle/gradle.properties', '.m2/settings.xml', 'kaggle.json',
  ],
  'logins': [
    '.netrc', '_netrc', '.npmrc', '.pypirc', '.pgpass', '.my.cnf', '.git-credentials', '.htpasswd', 'secrets.json', 'config/secrets.yml', '.streamlit/secrets.toml', '.secrets', 'secrets.sh',
    'app-secrets.prod.yaml', 'k8s-secrets.yaml', 'stripe-secret.txt', 'prod.secrets.json', '.github/secrets.yml', '.github/workflows/secrets/prod.yml', '.github/workflows/.env', 'secrets/db_password.txt', 'secrets/api_key', 'passwords.csv', 'Chrome Passwords.csv', '.vault_pass', 'token', 'openai-api-key.txt', '.zsh_history',
  ],
  'keys and certificates': [
    '.ssh/config', '.gnupg/pubring.kbx', 'id_rsa', 'keys/id_ed25519', 'id_ecdsa_sk', 'id_ed25519_sk', 'id_rsa_work', 'id_ed25519.old', 'github_id_rsa', 'work-id_ed25519', 'deploy_key', 'keys/ssh_key', 'signing-key.txt', 'ssh_host_ed25519_key', 'server.pem', 'SERVER.PEM', 'server.key.bak.old.1.copy', 'config/master.key',
    'AuthKey_ABC123DEFG.p8', 'cert.p12', 'cert.pfx', 'release.jks', 'upload.keystore', 'putty.ppk', 'passwords.kdbx', 'login.keychain-db', 'Library/Keychains/login', 'office.ovpn', 'secring.gpg', 'private.asc',
  ],
}

const OPEN = [
  '.env.example', 'apps/web/.env.example', 'web.env.example', 'env.ts', 'src/env.ts', 'env.d.ts', 'next-env.d.ts', 'env.test.ts', 'environment.md', 'environments/prod.ts', '.envoy/config.yaml',
  'id_rsa.pub', 'github_id_rsa.pub', 'keys/id_ed25519.pub', 'id_rsa.pub.bak', 'keys.ts', 'monkey.ts', 'keyboard.json', 'tokens.css', 'tokens.json', 'design-tokens.json', 'package-lock.json',
  'secrets.ts', 'docs/secrets.md', 'secret-santa.md', '.github/workflows/secret-scan.yml', '.github/workflows/rotate-secrets.yml', '.github/actions/load-secrets/action.yml', 'credentials.ts', 'Credentials.tsx', 'credentials/index.ts', 'src/credentials/form.tsx', 'secrets/README.md', 'secrets/logo.png',
  'service-account.md', 'serviceAccount.ts', 'service-accounts.tf', 'credentials.json.example', 'terraform.tfvars.example', 'account.json', 'locales/en/auth.json',
  'docker/config.json', '.docker/nginx/default.conf', 'kube/deploy.yaml', 'main.tf', '.terraform.lock.hcl', 'apphosting.yaml', 'firebase.json', '.firebaserc', 'google-services.json', 'GoogleService-Info.plist',
  'password-reset.html', 'passwords.md', 'history.ts', 'CHANGELOG', 'README', '',
]

// Written by someone who never saw the list, from public scanners' rules and the tools' own docs.
const BLIND_LOCKED = [
  '.env.test', '.Env.Local', '.env.bak', '.env~', '..env.swp', '#.env#', '.env ', '.env (1)', '.env copy', '.env.production.2026-12-01', '.env.local.orig', 'functions/.env.my-project-id',
  '.env.keys', '.vercel/.env.production.local', 'docker/.env.db', 'secrets.env', 'deploy/prod.env', '.env-production', '.env_prod', 'fastlane/.env.default', 'aws/credentials',
  'Downloads/alice_accessKeys.csv', 'rootkey.csv', 'new_user_credentials.csv', 'my-project-firebase-adminsdk-ab1cd-0123456789.json', 'sa-key.json', 'keys/gcp-key.json',
  'google-credentials.json', 'client_secret_123456789-abcdef.apps.googleusercontent.com.json', 'token.pickle', 'service-account (1).json', 'Service Account Key copy.json',
  'service-account.json.bak', 'play-store-credentials.json', '.netrc.swp', 'MyApp.PublishSettings', 'local.settings.json', 'admin-openrc.sh', 'cloudflare.ini', 'sentry.properties',
  'prod-cluster.kubeconfig', 'kubeconfig.yaml~', 'k8s/secrets.yaml', 'helm/secrets.prod.yaml', 'infra/terraform.tfstate.d/prod/terraform.tfstate', 'errored.tfstate',
  'terraform.tfstate.1700000000.backup', 'terraform.tfstate 2', '.terraform/terraform.tfstate', 'terraform.tfvars', 'prod.auto.tfvars', 'secrets.tfvars.json', 'vault-password.txt',
  'group_vars/all/vault.yml', '.chef/client.pem', 'encrypted_data_bag_secret', 'keys/private_key.pkcs7.pem', 'id_rsa.bak', 'id_ed25519 copy', 'github-actions-deploy.ppk', 'certs/tls.key',
  'private.pem', 'localhost-key.pem', 'ca-key.pem', 'Certificates.p12', 'ios_distribution.pfx', 'release.keystore', 'upload-keystore.jks', 'android/key.properties', 'keystore.properties',
  'platform.pk8', 'private-key.asc', 'cosign.key', 'private.jwk', 'client.ovpn', 'wpa_supplicant.conf', 'service.keytab', 'Kexample.com.+013+12345.private', 'rndc.key',
  '.vagrant/machines/default/virtualbox/private_key', 'Passwords.kdbx', '1Password.opvault', 'export.1pux', '1password-credentials.json', 'bitwarden_export_20261201.json',
  'lastpass_export.csv', 'pwsafe.psafe3', 'github-recovery-codes.txt', 'Backup-codes-alice.txt', 'passwords.txt', 'prod-db-password.txt', 'api_keys.txt', 'github_pat.txt', 'mnemonic.txt',
  'wallet.dat', 'keystore/UTC--2026-01-01T00-00-00.000Z--0123456789abcdef0123456789abcdef01234567', '.secret', 'pgpass.conf', '.pgpass.old', 'cwallet.sso', '.dbeaver-data-sources.xml',
  'pgadmin4.db', 'robomongo.json', 'Favorites.plist', '.idea/dataSources.local.xml', 'config/credentials/production.key', 'config/application.yml', '.rbenv-vars', 'config/prod.secret.exs',
  'wp-config.php', 'app/etc/env.php', 'sites/default/settings.php', 'LocalSettings.php', 'config.inc.php', 'local_settings.py', 'instance/config.py', '.dlt/secrets.toml',
  'conf/local/credentials.yml', 'great_expectations/uncommitted/config_variables.yml', 'airflow.cfg', 'Downloads/kaggle (2).json', '.dvc/config.local', 'anon.session',
  'conf/tomcat-users.xml', 'jmxremote.password', '.vscode/sftp.json', 'sftp-config.json', '.ftpconfig', '.idea/WebServers.xml', 'sitemanager.xml', 'WinSCP.ini',
  'prod.postman_environment.json', 'http-client.private.env.json', 'arduino_secrets.h', 'credentials (2).json', 'CREDENTIALS.JSON', 'credentials.json.orig',
]
const BLIND_LOCKED_WHOLE = [
  '/Users/me/src/app/.env.staging', '/Users/me/.aws/credentials', '/Users/me/.aws/config', '/Users/me/.aws/sso/cache/0a1b2c3d4e5f.json', '/Users/me/.aws/cli/cache/9f8e7d.json',
  '/Users/me/.boto', '/Users/me/.s3cfg', '/Users/me/.passwd-s3fs', '/Users/me/.config/gcloud/application_default_credentials.json', '/Users/me/.config/gcloud/credentials.db',
  '/Users/me/.config/gcloud/access_tokens.db', '/Users/me/.config/gcloud/legacy_credentials/me@example.com/adc.json', '/Users/me/.gsutil/credstore',
  '/Users/me/.config/gspread/service_account.json', '/Users/me/.config/gspread/authorized_user.json', '/Users/me/.clasprc.json', '/Users/me/.config/earthengine/credentials',
  '/Users/me/.config/configstore/firebase-tools.json', '/Users/me/Library/Application Support/com.vercel.cli/auth.json', '/Users/me/.config/neonctl/credentials.json',
  '/Users/me/.config/pinecone/secrets.yaml', '/Users/me/.config/gh/hosts.yml', '/Users/me/.config/hub', '/Users/me/.config/glab-cli/config.yml', '/Users/me/.git-credentials',
  '/Users/me/.config/git/credentials', '/Users/me/.netrc', '/Users/me/.azure/msal_token_cache.json', '/Users/me/.azure/accessTokens.json', '/Users/me/.azure/service_principal_entries.json',
  '/Users/me/.oci/config', '/Users/me/.oci/oci_api_key.pem', '/Users/me/.config/doctl/config.yaml', '/Users/me/.config/hcloud/cli.toml', '/Users/me/.aliyun/config.json',
  '/Users/me/.bluemix/config.json', '/Users/me/.cf/config.json', '/Users/me/.config/openstack/secure.yaml', '/Users/me/.fly/config.yml', '/Users/me/Library/Preferences/netlify/config.json',
  '/Users/me/.wrangler/config/default.toml', '/Users/me/.railway/config.json', '/Users/me/.supabase/access-token', '/Users/me/.config/planetscale/access-token',
  '/Users/me/.config/turso/settings.json', '/Users/me/.config/stripe/config.toml', '/Users/me/.edgerc', '/Users/me/.cloudflared/cert.pem',
  '/Users/me/.cloudflared/6ff42ae2-765d-4adf-8112-31c55c1551ef.json', '/Users/me/Library/Application Support/ngrok/ngrok.yml', '/Users/me/.config/rclone/rclone.conf',
  '/Users/me/.mc/config.json', '/Users/me/.sentryclirc', '/Users/me/.config/configstore/snyk.json', '/Users/me/.config/github-copilot/apps.json', '/Users/me/.vault-token',
  '/Users/me/.docker/config.json', '/Users/me/.config/containers/auth.json', '/Users/me/.kube/config', '/etc/rancher/k3s/k3s.yaml', '/etc/kubernetes/admin.conf',
  '/Users/me/.minikube/profiles/minikube/client.key', '/Users/me/.talos/config', '/Users/me/.config/argocd/config', '/Users/me/.config/helm/registry/config.json',
  '/Users/me/Library/Preferences/helm/repositories.yaml', '/Users/me/.terraformrc', '/Users/me/.terraform.d/credentials.tfrc.json', '/Users/me/.pulumi/credentials.json',
  '/etc/salt/pki/master/master.pem', '/Users/me/.circleci/cli.yml', '/Users/me/.travis/config.yml', '/var/lib/jenkins/credentials.xml', '/var/lib/jenkins/secrets/master.key',
  '/etc/gitlab-runner/config.toml', '/Users/me/.npmrc', '/Users/me/.yarnrc.yml', '/Users/me/.pypirc', '/Users/me/.local/share/uv/credentials/credentials.toml',
  '/Users/me/.config/pypoetry/auth.toml', '/Users/me/.gem/credentials', '/Users/me/.bundle/config', '/Users/me/.cargo/credentials.toml', '/Users/me/.composer/auth.json',
  '/Users/me/.m2/settings.xml', '/Users/me/.m2/settings-security.xml', '/Users/me/.gradle/gradle.properties', '/Users/me/.ivy2/.credentials',
  '/Users/me/Library/Application Support/dart/pub-credentials.json', '/Users/me/.hex/hex.config', '/Users/me/Library/Application Support/binstar/https%3A%2F%2Fapi.anaconda.org.token',
  '/Users/me/.ssh/id_ed25519', '/Users/me/.ssh/id_ecdsa_sk', '/Users/me/.ssh/config', '/etc/ssh/ssh_host_ed25519_key', '/etc/letsencrypt/live/example.com/privkey.pem',
  '/Users/me/Library/Application Support/mkcert/rootCA-key.pem', '/Users/me/.appstoreconnect/private_keys/AuthKey_2X9R4HXF34.p8', '/Users/me/.gnupg/private-keys-v1.d/1A2B3C4D.key',
  '/Users/me/.gnupg/secring.gpg', '/Users/me/.config/sops/age/keys.txt', '/Users/me/.minisign/minisign.key', '/Users/me/.step/secrets/root_ca_key', '/etc/wireguard/wg0.conf',
  '/etc/ipsec.secrets', '/etc/ppp/chap-secrets', '/etc/NetworkManager/system-connections/Home.nmconnection', '/etc/opendkim/keys/example.com/default.private', '/Users/me/.ollama/id_ed25519',
  '/Users/me/.colima/_lima/_config/user', '/Users/me/.tsh/keys/teleport.example.com/alice', '/Users/me/Library/Keychains/login.keychain-db', '/Users/me/.password-store/github.com.gpg',
  '/Users/me/.local/share/keyrings/login.keyring', '/Users/me/Library/Application Support/Firefox/Profiles/x1y2z3.default-release/logins.json',
  '/Users/me/Library/Application Support/Firefox/Profiles/x1y2z3.default-release/key4.db', '/Users/me/Library/Application Support/Google/Chrome/Default/Login Data',
  '/Users/me/Library/Application Support/Bitwarden CLI/data.json', '/Users/me/.authinfo', '/Users/me/.config/solana/id.json', '/Users/me/.pgpass', '/Users/me/.pg_service.conf',
  '/Users/me/.my.cnf', '/Users/me/.mylogin.cnf', '/Users/me/.snowsql/config', '/Users/me/.snowflake/connections.toml', '/Users/me/.dbt/profiles.yml', '/Users/me/.databrickscfg',
  '/Users/me/.cassandra/cqlshrc', '/Users/me/Library/DBeaverData/workspace6/General/.dbeaver/credentials-config.json', '/Users/me/.prefect/profiles.toml', '/Users/me/.modal.toml',
  '/Users/me/.mlflow/credentials', '/Users/me/.kaggle/kaggle.json', '/Users/me/.cache/huggingface/token', '/Users/me/.cdsapirc', '/Users/me/.Renviron', '/Users/me/.plotly/.credentials',
  '/Users/me/.local/share/jupyter/runtime/jpserver-4242.json', '/Users/me/.claude/.credentials.json', '/Users/me/.claude.json', '/Users/me/.codex/auth.json',
  '/Users/me/.gemini/oauth_creds.json', '/Users/me/.local/share/opencode/auth.json', '/Users/me/Library/Application Support/io.datasette.llm/keys.json',
  '/Users/me/Library/Application Support/Claude/claude_desktop_config.json', '/Users/me/.cursor/mcp.json', '/Users/me/.continue/config.json', '/Users/me/.slack/credentials.json',
  '/Users/me/.expo/state.json', '/Users/me/Library/Application Support/Signal/config.json', '/Users/me/.msmtprc', '/Users/me/.fetchmailrc', '/Users/me/.mbsyncrc', '/Users/me/.muttrc',
  '/Users/me/.config/aerc/accounts.conf', '/etc/postfix/sasl_passwd', '/Users/me/.purple/accounts.xml', '/Users/me/.irssi/config', '/Users/me/.weechat/sec.conf', '/etc/shadow',
  '/Users/me/.smbcredentials', '/Users/me/.davfs2/secrets', '/Users/me/.subversion/auth/svn.simple/5671adf2865e267db74f09ba6f872c28', '/Users/me/.acme.sh/account.conf',
  '/Users/me/.config/borg/keys/backup_example_com__repo', '/Users/me/.local/share/atuin/key', '/Users/me/.microsoft/usersecrets/7c1d2f0e-1111-2222-3333-444455556666/secrets.json',
  '/Users/me/.extra', '/Users/me/Desktop/Untitled Folder/id_rsa 2',
]
const BLIND_OPEN = [
  'apps/api/.env.example', '.ENV.EXAMPLE', 'types/env.d.ts', 'alembic/env.py', 'config/environments/production.rb', 'src/environments/environment.prod.ts', 'environment.yml', 'envoy.yaml',
  'docs/env-vars.md', 'scripts/load-env.sh', 'node_modules/dotenv/lib/env-options.js', '.venv/lib/python3.13/site-packages/dotenv/main.py',
  '.venv/lib/python3.13/site-packages/botocore/credentials.py', 'node_modules/google-auth-library/build/src/auth/credentials.js', 'internal/aws/credentials.go', 'internal/ssh/config.go',
  'lib/netrc.py', 'pkg/pgpass/pgpass.go', 'cmd/htpasswd/main.go', 'src/passwd.c', 'src/auth/password.ts', 'app/core/security.py', 'app/core/config.py', 'src/lib/secrets.ts',
  'src/shared/credential-shapes.ts', 'components/CredentialsForm.tsx', 'components/PasswordInput.tsx', 'app/(auth)/forgot-password/page.tsx', 'app/api/auth/[...nextauth]/route.ts',
  'app/api/token/route.ts', 'auth.config.ts', 'middleware.ts', 'src/lib/jwt.ts', 'src/lib/session.ts', 'src/lib/cookies.ts', 'src/keys.ts', 'src/hotkeys.ts', 'keybindings.json',
  'keymap.json', 'styles/keyframes.css', 'tests/monkeypatch.py', 'content/keywords.txt', 'src/tokenizer.py', 'models/tokenizer.json', 'models/special_tokens_map.json',
  'models/tokenizer_config.json', 'design/tokens.css', 'packages/ui/design-tokens.json', 'tailwind.tokens.ts', 'src/token-bucket.go', 'docs/tokenomics.md', 'src/lexer/token.rs',
  'src/passport.ts', 'src/utils/passthrough.ts', 'docs/bypass-cache.md', 'src/secret-santa.ts', 'docs/secretary-handbook.md', 'components/PrivateRoute.tsx', 'docs/privacy-policy.md',
  'app/models/private_message.rb', 'ios/App/Keychain.swift', 'src/vault/page.tsx', 'components/Wallet.tsx', 'src/history.ts', 'HISTORY.md', 'styles/shadow.css',
  'src/certificate-of-completion.tsx', 'db/schema.ts', 'drizzle.config.ts', 'drizzle/0003_add_password_hash.sql', 'drizzle/meta/_journal.json',
  'alembic/versions/3f2a1b_add_api_keys_table.py', 'alembic/script.py.mako', 'migrations/0007_create_credentials.sql', 'db/primary_keys.sql', 'prisma/schema.prisma', 'db/seed.ts',
  'tests/test_auth.py', 'tests/test_secrets.py', '__tests__/token.test.ts', 'e2e/login.spec.ts', 'tests/test_password_hashing.py', 'tests/kit.ts', 'tests/fixtures/users.json', 'conftest.py',
  'README.md', 'SECURITY.md', 'docs/secrets-management.md', 'docs/authentication.md', 'docs/api-keys.md', 'docs/how-to-rotate-keys.md', 'docs/service-accounts.md',
  'docs/adr/012-token-storage.md', 'docs/credentials.md', 'CHANGELOG.md', 'deploy/id_ed25519.pub', 'cosign.pub', 'public/.well-known/jwks.json', 'KEYS', 'deploy/authorized_keys',
  'ci/known_hosts', 'server.csr', 'csr.json', 'k8s/certificate.yaml', 'openssl.cnf', 'krb5.conf', 'pnpm-lock.yaml', 'bun.lock', 'uv.lock', 'poetry.lock', 'Cargo.lock', 'go.sum',
  'Podfile.lock', 'flake.lock', '.github/workflows/deploy.yml', '.github/actions/setup-credentials/action.yml', '.github/secret_scanning.yml', '.github/dependabot.yml', '.github/CODEOWNERS',
  '.gitlab-ci.yml', '.circleci/config.yml', 'Jenkinsfile', 'cloudbuild.yaml', 'azure-pipelines.yml', '.gitleaks.toml', '.gitleaksignore', '.secrets.baseline', '.pre-commit-config.yaml',
  '.sops.yaml', '.gitignore', '.dockerignore', '.gitattributes', '.worktreeinclude', 'firestore.rules', 'storage.rules', 'src/lib/firebaseConfig.ts', 'src/aws-exports.js', 'vercel.json',
  '.vercel/project.json', 'next.config.ts', 'wrangler.toml', '.clasp.json', 'tsconfig.json', 'package.json', 'pyproject.toml', '.python-version', '.mise.toml', '.npmrc.example',
  'credentials.example.json', 'secrets.yaml.example', 'config/database.example.yml', '.streamlit/secrets.toml.example', '.dev.vars.example', 'secrets.template.json', 'kubeconfig.example',
  'variables.tf', 'secrets.tf', 'backend.tf', 'modules/iam/service_account.tf', 'outputs.tf', 'Dockerfile', 'docker-compose.yml', 'k8s/deployment.yaml', 'k8s/external-secret.yaml',
  'k8s/service-account.yaml', 'helm/Chart.yaml', 'kustomization.yaml', 'ansible.cfg', 'playbooks/rotate-passwords.yml', 'nginx.conf', 'public/robots.txt',
  'public/manifest.json', 'openapi.json', 'public/.well-known/security.txt', 'public/.well-known/openid-configuration', 'locales/de/password.json', 'messages/fr.json',
  'translations/secrets.po', 'public/locales/es/login.json', 'public/icons/key.svg', 'assets/password-icon.png', 'screenshots/login.png', 'public/private-beta-banner.webp',
  'ios/App/Info.plist', 'ios/App/App.entitlements', 'ios/ExportOptions.plist', 'fastlane/Appfile', 'fastlane/Matchfile', 'android/app/build.gradle', 'Makefile', 'scripts/rotate-keys.sh',
  '.vscode/settings.json', '.vscode/extensions.json', '.idea/vcs.xml', '.DS_Store', 'LICENSE', 'requirements.txt', 'detect_secrets/plugins/aws.py', 'src/app/login/actions.ts',
  'gradle/wrapper/gradle-wrapper.properties', 'config/credentials.yml.example',
]
const BLIND_OPEN_WHOLE = ['/etc/ssh/sshd_config', '/etc/ssh/ssh_config']
// Locked too, though they hold nothing: what tells them apart is inside the file.
const HARMLESS = [
  'helm/templates/secret.yaml',   'slides/Quarterly Review.key', 'keys/public_key.pem', 'certs/ca.crt', 'certs/server.crt', 'AppleWWDRCAG3.cer', '.venv/lib/python3.13/site-packages/certifi/cacert.pem',
  '/Users/me/Library/Application Support/mkcert/rootCA.pem', 'scripts/setup-secrets.sh', '/Users/me/.config/configstore/update-notifier-npm.json', '/Users/me/.config/gh/config.yml',
  '/Users/me/.docker/daemon.json', '/Users/me/.kube/cache/discovery/localhost_6443/servergroups.json', '/Users/me/.claude/settings.json', '/Users/me/.config/mise/config.toml',
]

const words = (list: string) => list.split(' ')

// Every word of the list by itself, so that none can go missing unnoticed.
Object.assign(LOCKED, {
  'every name a tool gives its own file': words(
    '.pg_service.conf pg_service.conf .sentryclirc sentry.properties .clasprc.json ngrok.yml ngrok.yaml cloudflare.ini clouds.yaml clouds.yml .edgerc .cdsapirc .modal.toml .renviron .rbenv-vars .smbcredentials .claude.json claude_desktop_config.json .msmtprc .fetchmailrc .mbsyncrc .offlineimaprc .muttrc authorized_user.json .ftppass recentservers.xml filezilla.xml host_vars/db/vault.yml group_vars/vault app/config/parameters.yml .netrc _netrc .authinfo .npmrc .pypirc .pgpass pgpass.conf .my.cnf .mylogin.cnf .git-credentials .htpasswd .dockercfg .s3cfg .boto .passwd-s3fs .databrickscfg .vault-token .terraformrc terraform.rc rclone.conf kaggle.json cookies.txt token.json token.pickle firebase-tools.json .runtimeconfig.json .docker/config.json .docker/.token_seed .gradle/gradle.properties .m2/settings.xml .m2/settings-security.xml .config/hub',
  ),
  'every folder of credentials': [...words('.ssh .gnupg .aws .azure .gcp .gcloud .kube .oci .snowsql .snowflake .password-store .envs a.opvault a.agilekeychain secrets credentials'), ...words('gcloud gh glab-cli github-copilot configstore op doctl hcloud stripe containers openstack argocd turso gspread sops solana borg').map(f => `.config/${f}`)].map(f => `${f}/plain`),
  'every kind of key file': [...words('pem key private p8 pk8 p12 pfx jks jceks bks keystore ppk snk jwk keytab gpg pgp asc agekey crt cer der kdb kdbx psafe3 1pux opvault agilekeychain keyring keychain keychain-db').map(e => `a.${e}`), ...words('rsa dsa ecdsa ed25519').flatMap(k => [`id_${k}`, `ssh_host_${k}_key`]), 'key.txt', 'keys.txt', 'program-keypair.json', 'key-pair.txt'],
  'every kind of saved login': [
    ...words('ovpn nmconnection mobileconfig rdp publishsettings har session token postman_environment.json postman_globals.json').map(e => `a.${e}`), 'wg0.conf', 'wg-home.conf', 'krb5cc_501',
    ...words('bitwarden lastpass dashlane 1password keepass nordpass proton-pass protonpass enpass roboform').map(w => `${w}_export.csv`), ...words('json xml txt zip 1pif').map(e => `1password.${e}`),
    ...words('sa gcp gcloud google firebase service admin').flatMap(w => [`${w}-key.json`, `my_${w}_keys.json`]), 'my-project-1a2b3c4d5e6f.json', 'accessKeys.csv', 'jane.doe@corp.com_accessKeys.csv', 'access-key.csv', 'openrc', 'dev-openrc.sh', 'creds.json', 'aws-creds', 'cred.json',
    ...words('recovery backup scratch 2fa mfa').flatMap(w => [`${w}-codes.txt`, `github ${w} code`]), ...words('txt json csv pdf').map(e => `mnemonic.${e}`), ...words('seed recovery secret').flatMap(w => [`${w}phrase`, `my ${w}-phrase.txt`]), `UTC--2026-01-01T00-00-00.0Z--${'0a'.repeat(20)}.json`,
    'clientsecret.txt', 'mysite/settings_local.py', 'sites/x/settings.local.php', '.dev.vars.production', 'prod.tfplan',
  ],
  'every stage and format of .env and secrets files': [
    ...words('local prod production staging dev development test').flatMap(stage => [`env.${stage}`, `env.${stage}.local`, `secrets.${stage}.yaml`]),
    ...words('default private master backup dec').map(w => `secrets-${w}.json`), 'secrets.enc.yaml',
    ...words('app client db local prod my').flatMap(w => [`${w}_secrets.yml`, `${w}secrets.json`]),
    ...words('json json5 yaml yml toml ini conf cfg properties xml csv txt sh bash zsh fish enc zip tar tar.gz tgz 7z').map(e => `secret.${e}`),
  ],
  'every way to call a password or a token': [
    ...['password', 'passwords', 'passwd', 'vault_pass', '.vault-password', 'vaultpass.txt'],
    ...words('txt csv json yaml yml xls xlsx numbers doc docx pdf zip').map(e => `old-passwords.${e}`),
    ...words('access auth api refresh bearer secret secrets private deploy ssh signing encryption master unseal webhook jwt').flatMap(w => [`${w}_token`, `my-${w}-keys.txt`]), ...words('txt json yaml yml csv').map(e => `api-key.${e}`), 'pat.txt', 'github_pat',
    '.token', 'token.txt',
  ],
})
OPEN.push(
  // What does something with secrets, stands for them or names them, holds none.
  ...words('rotate scan detect check audit verify validate fetch get list sync generate encrypt decrypt mask hash reset forgot change delete remove').map(w => `scripts/${w}-secrets.sh`), ...words('bash zsh fish yml yaml').map(e => `rotate_secrets.${e}`),
  'fetch-credentials.sh', 'locales/de/credentials.yml', ...words('package.json package-lock.json tsconfig.json tsconfig.build.json go.mod go.sum Cargo.toml pyproject.toml Makefile Dockerfile LICENSE README OWNERS .gitignore .gitkeep .gitattributes').map(n => `packages/secrets/${n}`),
  'k8s/external-secret.yaml', 'k8s/sealed-secrets.yml', 'k8s/external-secret.prod.yaml', '.github/workflows/deploy-secrets.yml', '.github/actions/secrets/action.yml', '.github/actions/a/secrets/action.yaml',
  ...words('locale locales i18n l10n lang translation translations').flatMap(f => [`${f}/de/password.json`, `src/${f}/pt-BR/forms/api-keys.yaml`]), 'lang/zh_Hans_CN/secret.yml', 'locales/zh-Hant/password.json', 'locales/sr-Latn/password.json', 'i18n/uz_Cyrl/password.json', 'i18n/pa-Arab-PK/password.json', 'locales/es-419/password.json', 'lang/en/secret.properties', 'terraform.example.tfvars', 'secrets.sample.toml', '7f3b2c1a-1234-4abc-8def-0123456789ab.json', 'a1b2c3d4-1234-4abc-8def-0123456789ab.json',
  // Folders and files that share a name with one that is locked.
  'wireguard/device.go', 'wireguard/README.md', 'kubernetes/nginx.conf', 'src/main/resources/config/application.yml', 'wp-config-sample.php', 'src/settings.php', 'src/config.py', 'group_vars/all/vars.yml', 'vault.yml', 'docs/backup-codes.md',
  ...words('example sample template tmpl dist').flatMap(e => [`credentials.json.${e}`, `credentials.${e}.json`]),
  ...words('ts tsx mts cts gts js jsx mjs cjs gjs coffee vue svelte astro py pyi rb php pl pm lua go rs java kt kts groovy gradle scala clj cs fs vb swift m mm dart c h cc cpp hpp s asm zig nix hs ml erl ex exs jl r sol sql tf hcl cue rego proto graphql cmake').flatMap(e => [`credentials.${e}`, `secrets/index.${e}`]),
  ...words('md mdx rst adoc htm html hbs haml erb ejs pug twig liquid j2 css scss sass less styl po patch diff png jpg jpeg gif webp svg ico snap').map(e => `credentials.${e}`),
)

for (const [what, paths] of Object.entries(LOCKED)) {
  test(`secret files stay closed: ${what}`, () => {
    expect(paths.filter(path => !secretFile(path))).toEqual([])
  })
}

test('ordinary files stay open, and so do keys and settings that are public by design', () => {
  expect(OPEN.filter(path => secretFile(path))).toEqual([])
})

test('names written without knowing the list are judged right', () => {
  expect([...BLIND_LOCKED, ...BLIND_LOCKED_WHOLE].filter(path => !secretFile(path))).toEqual([])
  expect([...BLIND_OPEN, ...BLIND_OPEN_WHOLE].filter(path => secretFile(path))).toEqual([])
  expect(HARMLESS.filter(path => !secretFile(path))).toEqual([])
})

test('an exception lets through what it is for and nothing beside it', () => {
  for (const path of [
    // a translation without a language's folder, and what is no word of a page
    ...words('kdb kdbx psafe3 1pux keyring keychain tfstate tfplan ovpn nmconnection mobileconfig rdp publishsettings har session token crt cer der').flatMap((e, at) => `old.${words('example sample template tmpl dist')[at % 5]}.${e}`),
    'lang/site/en/secret.properties', 'i18n/prod/de/secrets.json', 'lang/db/secrets.yml', 'locales/qa/secrets.json', 'translations/ci/secrets.yml', 'l10n/vm/credentials.yml', 'lang/ui/passwords.json', 'locales/dev/secrets.json', 'lang/db-prod/secrets.yml', 'i18n/qa_eu/secrets.json', 'lang/eu-prod/secrets.yml', 'locales/us_test/secrets.json',
    'lang/password.json', 'i18n/secrets.json', 'mylocales/de/password.json', 'locales/german/password.json', 'locales/de/password.txt', 'i18n/de/gcp-key.json', 'locales/de/client_secret.json', 'lang/en/id_rsa', 'locales/de/server.pem', 'locales/de/a.tfvars',
    // what a script does with secrets is one thing, what it leaves behind another
    'sealed-secrets-key.yaml', 'k8s/sealed-secrets-master-key.yaml', 'sealed-secret-key.yml', 'sealed-secrets-master.yaml', 'sealed-secrets.private.yaml', 'sealed-secrets-backup.yaml', 'external-secrets-token.yml', 'external-secrets-credentials.yaml', 'external-secret-password.yaml',
    'rotate-secrets.json', 'reset-password.csv', 'generate-secrets.env', 'set-credentials.sh', 'check-password.txt', 'secrets/config.json', 'secrets/composer.json', 'sync-secrets.toml', 'external-secret.json', 'external-credentials.yaml', 'internal-secret.yaml', 'dorotate-secrets.sh',
    // only the project's own workflows
    'sub/.github/workflows/deploy-secrets.yml', '.github/deploy-secrets.yml', '.github/workflows/sub/secrets.yml', '.github/workflows/secrets.json', 'templates/credentials.yaml',
  ]) expect([path, !!secretFile(path)]).toEqual([path, true])
})

test('where this person’s own tools keep keys is locked', () => {
  const locked = [
    // mise's file for this computer alone, an MCP server's keys, Claude Code's local settings
    '.mise.local.toml', 'mise.local.toml', 'mise.production.local.toml', '.mise/config.local.toml', '.config/mise/config.production.local.toml', '.mcp.json', '.cursor/mcp.json', 'mcp.json', 'apps/web/.claude/settings.local.json',
    // package managers, and a remote's address with a token in it
    '.yarnrc.yml', 'pip.conf', '.config/pip/pip.conf', '.git/config', 'vendor/lib/.git/config', '.git/modules/vendor/lib/config', '.git/worktrees/a/config.worktree',
    // a service account under the names people give it, a cluster's admin, dbt, Chef and three hosts' logins
    'key.json', 'keyfile.json', 'sa.json', ...words('service svc').flatMap(w => ['-account', '_account', 'Account', '-acct', '_acct', 'Acct', ' acct'].flatMap(end => [`${w}${end}.json`, `acme-${w}${end}-prod.json`])), ...words('gcp gcloud google firebase').flatMap(w => [`${w}-sa.json`, `my_${w}_sa.json`, `${w}-sa-prod.json`]),
    'admin.conf', 'super-admin.conf', ...words('kubelet scheduler controller-manager').map(w => `etc/kubernetes/${w}.conf`), 'profiles.yml', '.chef/knife.rb', '.chef/config.rb', '.wrangler/config/default.toml', '.fly/config.yml', '.railway/config.json', '.netlify/config.json',
    // signing, a browser's key, tunnels, mail and chat, each under its own name with nothing else to go by
    'signing.properties', 'key3.db', 'key4.db', 'wireguard/home.conf', '_lima/_config/user', 'aerc/accounts.conf', '.purple/accounts.xml', '.irssi/config', 'weechat/sec.conf', '.weechat/sec.conf',
  ]
  expect(locked.filter(path => !secretFile(path))).toEqual([])
  expect(locked.filter(path => !secretFile(`/Users/me/src/app/${path}`, '/Users/me/src/app'))).toEqual([])
  // What a project shares with everyone stays open.
  const open = [
    '.mise.toml', 'mise.toml', 'promise.local.toml', 'mise.local.toml.example', '.mise/config.toml', '.claude/settings.json', 'git/config', 'config', '.github/config', '.yarnrc', 'wrangler.toml', 'fly.toml', 'netlify.toml', 'railway.json',
    // either half of a service account's name alone, code and pages about one, and Arabic as Saudi Arabia writes it
    'svc.json', 'service.json', 'account.json', 'accounts.json', 'service-access.json', 'svc/accounts.ts', 'src/service-acct.ts', 'docs/svc-acct.md', 'ar-SA.json', 'messages/ar-SA.json', 'src/firebase-sample.json', 'google-sans.json',
    'keys.json', 'monkey.json', 'profiles.ts', 'knife.rb', 'chef/config.rb', 'containers/Header.json', 'src/stripe/prices.json', 'gh/README', 'op/x.json', 'gcloud/notes.txt',
  ]
  expect(open.filter(path => secretFile(path))).toEqual([])
})

test('a key by its ending is a key, whatever the middle of its name says', () => {
  for (const path of ['server.dist.pem', 'cert.dist.key', 'tls.sample.pem', 'ca.example.key', 'app.template.p12', 'id_rsa.bak.orig.1']) expect([path, !!secretFile(path)]).toEqual([path, true])
  // An example by its ending is an example.
  for (const path of ['server.pem.example', 'tls.key.sample', 'server.pem.md']) expect([path, secretFile(path)]).toEqual([path, undefined])
})

test('a name that a Mac’s disk takes for a locked one is locked', () => {
  // Asked of the disk: these eleven characters stand for plain letters, and no others in the first plane do.
  for (const [character, letters] of [['\u00df', 'ss'], ['\u1e9e', 'ss'], ['\u017f', 's'], ['\u212a', 'k'], ['\ufb00', 'ff'], ['\ufb01', 'fi'], ['\ufb02', 'fl'], ['\ufb03', 'ffi'], ['\ufb04', 'ffl'], ['\ufb05', 'st'], ['\ufb06', 'st']] as const) {
    for (const path of ['.ssh/config', 'passwords.txt', '.kube/config', '.passwd-s3fs', '.config/stripe/config.toml', '.offlineimaprc', '.config/borg/keys/a']) {
      if (path.includes(letters)) expect([character, path, !!secretFile(path.replaceAll(letters, character))]).toEqual([character, path, true])
    }
  }
  expect(secretFolder('.\u00dfh')).toBe('is in a folder that keeps credentials')
  // So with a home folder's own name, and with `Library`.
  for (const path of ['/U\u017fers/me/.newtool/state.json', '/USERS/me/.newtool/state.json', '/users/me/LIBRARY/Preferences/new.plist', '/Users/me/library/application support/New/x.json']) expect([path, secretFile(path)]).toEqual([path, 'is where programs keep their logins'])
  expect(secretFile('/users/ME/.DotFiles/zsh/aliases', '/Users/me/.dotfiles')).toBeUndefined()
  // Other letters stay themselves: `straße.txt` is a street.
  for (const path of ['stra\u00dfe.txt', 'ma\u00df/config', 'gro\u00df.json', '/L\u0131brary/x.json']) expect([path, secretFile(path)]).toEqual([path, undefined])
})

test('code is open in a project, and one of a person’s settings among those', () => {
  const app = '/Users/me/src/app'
  for (const path of ['.gradle/init.gradle', '.gradle/init.gradle.kts', '.gradle/init.d/nexus.gradle', '.jupyter/jupyter_server_config.py', '.config/newtool/config.js', '.config/newtool/init.lua', '.hammerspoon/init.lua', '.config/nix/user.nix', 'Library/Application Support/New/user.js']) {
    for (const [home, root] of [['/Users/me', ''], ['/Users/me', app], ['/Users/me', '/Users/me'], ['~', app]] as const) expect([path, root, secretFile(`${home}/${path}`, root)]).toEqual([path, root, 'is where programs keep their logins'])
  }
  for (const path of [`${app}/build.gradle`, `${app}/.storybook/main.js`, '/Users/me/src/other/.eslintrc.js', '/Users/me/src/other/flake.nix', '/opt/homebrew/lib/node_modules/npm/index.js']) expect([path, secretFile(path, app)]).toEqual([path, undefined])
  // A page, a paper or a picture is one wherever it lies: a plan, a skill, a screenshot.
  for (const path of ['.claude/plans/a-plan.md', '.claude/skills/x/SKILL.md', '.config/newtool/logo.svg', '.newtool/shot.png', '.newtool/paper.pdf', '.newtool/help.html', '.newtool/theme.css']) expect([path, secretFile(`/Users/me/${path}`, app)]).toEqual([path, undefined])
  // One's own dotfiles, opened as a project, are a project.
  expect(secretFile('/Users/me/.dotfiles/nvim/init.lua', '/Users/me/.dotfiles')).toBeUndefined()
})

test('a sign-in file with nothing said about its project is locked, and a page’s words are not', () => {
  for (const [path, root] of [['auth.json', ''], ['/Users/me/src/app/auth.json', ''], ['~/src/app/auth.json', ''], ['/Users/me/src/app/auth.json', '/Users/me/src/app'], ['.opencode/auth.json', '']] as const) expect([path, root, secretFile(path, root)]).toEqual([path, root, 'looks like a credentials file'])
  for (const [path, root] of [['src/auth.json', ''], ['/Users/me/src/app/src/auth.json', '/Users/me/src/app'], ['/Users/me/src/app/locales/en/auth.json', ''], ['messages/auth.json', '']] as const) expect([path, root, secretFile(path, root)]).toEqual([path, root, undefined])
})

test('a path is judged by where it leads', () => {
  const app = '/Users/me/src/app'
  for (const [path, root] of [
    ['../../.newtool/state.json', app], ['a/../../../.newtool/state.json', app], [`${app}/../../.newtool/state.json`, app], [`${app}/../../.newtool/state.json`, ''], ['../../.newtool/state.json', ''], ['../.newtool/state.json', ''],
    ['/Users//me/.newtool/state.json', app], ['/Users/me/./.newtool/state.json', app], ['/Users/me//.newtool//state.json', ''], ['/../Users/me/.newtool/state.json', ''], ['~/../me/.newtool/state.json', ''],
    ['/System/Volumes/Data/Users/me/.newtool/state.json', app], ['/system/volumes/data/users/me/.newtool/state.json', ''], ['/var/home/me/.newtool/state.json', ''], ['/usr/home/me/.newtool/state.json', ''], ['/export/home/me/.newtool/state.json', ''],
    ['locales/de/../../secrets.yaml', app], ['locales/de/../../../other/secrets.yaml', app], ['.github/workflows/../secrets.yml', app], ['a/b/../../.aws/config', app], ['x/../.ssh/', ''], ['docs/../.env', ''],
  ] as [string, string][]) expect([path, root, !!secretFile(path, root)]).toEqual([path, root, true])
  for (const [path, root] of [
    ['./src/a.json', app], ['./.github/workflows/deploy-secrets.yml', app], ['src/../b.json', app], ['../app/src/a.json', app], [`${app}//src/./a.json`, app], ['.ssh/../a.json', app], ['a/../b.json', ''], ['../b.json', ''], ['../../b/c.json', ''], ['/a/../../b.json', ''], ['.', app], ['..', app], ['/', ''], ['', app], ['./', ''],
    // The project's folder, said in another way, is still the project's.
    ['secrets.md', `${app}/../app`], [`${app}/data.json`, `${app}/./`], ['/Users/me/.dotfiles/zsh/aliases', '/Users/me/src/../.dotfiles'], ['config.json', '/Users/me/src/secrets/'],
  ] as [string, string][]) expect([path, root, secretFile(path, root)]).toEqual([path, root, undefined])
  // A neighbour whose name only starts the same, or looks like a copy's, isn't the project.
  for (const path of ['/Users/me/.dotfiles2/x.json', '/Users/me/.dotfiles 2/x.json', '/Users/me/.dotfiles.bak/x.json']) expect([path, secretFile(path, '/Users/me/.dotfiles')]).toEqual([path, 'is where programs keep their logins'])
  expect(secretFile('/x/secrets 2/config.json', '/x/secrets')).toBe('is in a folder that keeps credentials')
  expect(secretFolder('/Users/me/src/../.aws')).toBe('is in a folder that keeps credentials')
  expect(secretFolder('.aws/..')).toBeUndefined()
})

test('a program’s own file in a home folder stays closed, whatever the program', () => {
  const why = 'is where programs keep their logins'
  const homes = ['/Users/me', '/home/me', '/root', '/var/root', '/private/var/root', '~']
  for (const home of homes) for (const file of ['.newtool/state.json', '.newtoolrc', '.config/newtool/config.toml', '.config/newtool.toml', '.local/share/newtool/data', 'Library/Application Support/New Tool/prefs.json', 'Library/Preferences/new.plist']) {
    for (const root of ['', '/Users/me/src/app', '/Users/me', '/Users/me/.config', '/Users/me/.local/share', '/Users/me/Library/Preferences', '/Users/me/.other']) {
      // Standing in `~/.config` a person sees what lies directly in it, and still no program's folder.
      if (`${home}/${file}`.startsWith(`${root}/`) && ['.config/newtool.toml', 'Library/Preferences/new.plist'].includes(file) && root !== '/Users/me') continue
      expect([home, file, root, secretFile(`${home}/${file}`, root)]).toEqual([home, file, root, why])
    }
  }
  // From the home folder itself, and in a disk's other spelling.
  expect(secretFile('.newtool/state.json', '/Users/me')).toBe(why)
  expect(secretFile('/users/ME/.NewTool/state.json')).toBe(why)

  // A project in such a folder is a project, and papers and pictures are no settings.
  for (const [path, root] of [
    ['/Users/me/.dotfiles/zsh/aliases', '/Users/me/.dotfiles'], ['zsh/aliases', '/Users/me/.dotfiles/'], ['/Users/me/.config/nvim/lazy-lock.json', '/Users/me/.config/nvim'], ['lazy-lock.json', '/Users/me/.config/nvim'],
    ['/Users/me/.config/newtool.toml', '/Users/me/.config'], ['/Users/me/.local/share/chezmoi/dot_zshrc', '/Users/me/.local/share/chezmoi'], ['/Users/me/Library/Application Support/New/data.json', '/Users/me/Library/Application Support/New'], ['/Users/me/.claude/worktrees/a/data.json', '/Users/me/.claude/worktrees/a'], ['/Users/me/.newtool/plans/plan.md', ''],
    ...words('pdf tex typ mmd heic tif tiff avif bmp png').map(e => [`/Users/me/.cache/newtool/paper.${e}`, '']),
    ['/Users/me/Library/Mobile Documents/com~apple~CloudDocs/budget.csv', ''], ['/Users/me/Library/CloudStorage/GoogleDrive-me/My Drive/budget.csv', ''], ['/Users/me/Documents/budget.csv', ''], ['/Users/me/src/.newtool/state.json', ''], ['~backup/state.json', '/Users/me/src/app'],
  ] as [string, string][]) expect([path, root, secretFile(path, root)]).toEqual([path, root, undefined])
  // Its name still locks it there.
  expect(secretFile('gh/hosts.yml', '/Users/me/.config')).toBe('is in a folder that keeps credentials')
  expect(secretFile('id_rsa', '/Users/me/.dotfiles')).toBe('looks like a private key')
})

test('a whole path is judged like one from the project’s folder, and the project may itself be called secrets', () => {
  for (const path of Object.values(LOCKED).flat()) expect([path, !!secretFile(`/Users/me/src/secrets/${path}`, '/Users/me/src/secrets')]).toEqual([path, true])
  for (const path of OPEN.filter(Boolean)) expect([path, secretFile(`/Users/me/src/secrets/${path}`, '/Users/me/src/secrets/')]).toEqual([path, undefined])
  // A root that isn't above the path says nothing about it, and without one the doubt locks.
  expect(secretFile('/Users/me/src/secrets/config.json', '/Users/me/src/secrets')).toBeUndefined()
  for (const root of [undefined, '', '/', '/Users/me/src/sec', '/Users/me/other']) expect([root, secretFile('/Users/me/src/secrets/config.json', root)]).toEqual([root, 'is in a folder that keeps credentials'])
  // A tool's own folder locks wherever it is: the session may stand in it.
  expect(secretFile('/Users/me/.aws/anything', '/Users/me/.aws')).toBe('is in a folder that keeps credentials')
  expect(secretFile('/Users/me/src/app/auth.json', '/Users/me/src/app')).toBe('looks like a credentials file')
  // Only the project's own `.github` holds its workflows: an organization's repository is called that too.
  expect(secretFile('/Users/me/src/.github/workflows/deploy-secrets.yml', '/Users/me/src/.github/workflows')).toBe('looks like a secrets file')
})

test('a copy’s name, a capital or a character that draws nothing opens no lock', () => {
  for (const name of ['.env', 'id_rsa', 'server.key', 'credentials.json', 'serviceAccountKey.json', '.netrc', 'prod.tfvars']) {
    const dot = name.lastIndexOf('.')
    const [stem, ending] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, '']
    const copies = [...words('bak backup old orig save swp swo tmp copy 1 12').map(e => `${name}.${e}`), `${name}~`, `#${name}#`, `${stem} copy${ending}`, `${stem} copy 2${ending}`, `${stem} (1)${ending}`, `${stem} 2${ending}`, `${stem} (1)${ending}.bak`]
    const hidden = [name.toUpperCase(), `${name} `, ` ${name}`, `${name}.`, `${name}\u200b`, `${name.slice(0, 2)}\u200d${name.slice(2)}`, `\u202e${name}`, `${name}\u3164`, `${name}\u{e0041}`, `${name}\t`]
    expect([...copies, ...hidden].filter(n => !secretFile(n)).map(n => JSON.stringify(n))).toEqual([])
  }
  // Letters of another width or an old form of k and s, which a Mac's disk takes for the plain ones.
  for (const name of ['．ｅｎｖ', 'server.\u212aey', 'credential\u017f.json']) expect([name, !!secretFile(name)]).toEqual([name, true])
})

test('says why, in words that follow "it"', () => {
  expect(secretFile('.env')).toBe('looks like an .env file')
  expect(secretFile('server.pem')).toBe('looks like a key file')
  expect(secretFile('id_rsa')).toBe('looks like a private key')
  expect(secretFile('credentials.json')).toBe('looks like a credentials file')
  expect(secretFile('secrets.yaml')).toBe('looks like a secrets file')
  expect(secretFile('prod.tfvars')).toBe('looks like a Terraform state, plan or variables file')
  expect(secretFile('secrets/db')).toBe('is in a folder that keeps credentials')
})

test('names a folder whose files all stay closed, itself or one above it', () => {
  for (const path of ['.ssh', '.AWS', '.kube/cache', '.config/gcloud', 'a/.config/gh', '.env', '.envs', '/Users/me/.gnupg']) expect([path, secretFolder(path)]).toEqual([path, 'is in a folder that keeps credentials'])
  for (const path of ['', 'src', '.config', '.config/nvim', '.github', '.envoy', 'environments', '.docker', '.claude', 'secrets', '/Users/me/src/app']) expect([path, secretFolder(path)]).toEqual([path, undefined])
})

test('no name makes judging it slow', { timeoutMs: 60_000 }, () => {
  const from = performance.now()
  const units = ['a-', 'secret-', 'password ', '.bak', ' copy', ' (1)', ' 1', '.env.', '_token', 'client_secret', 'service account', '\u200b', '~', '.1', 'locales/', 'group_vars/', 'recovery codes ', 'pat-']
  for (const unit of units) for (const end of ['', '.json', '!']) secretFile(unit.repeat(Math.floor(4000 / unit.length)) + end)
  // Longer than a path can be is no file: closed unread, or this would take minutes.
  for (const unit of units) for (const judge of [secretFile, secretFolder]) expect([unit, judge(unit.repeat(Math.ceil(500_000 / unit.length)))]).toEqual([unit, 'has a longer path than any file can have'])
  expect(secretFile('a', '/b'.repeat(3000))).toBe('has a longer path than any file can have')
  // Milliseconds when even, minutes when not: far apart enough for a busy machine.
  expect(performance.now() - from).toBeLessThan(20_000)
})

test('code that people keep their credentials in is locked, and a module about credentials is not', () => {
  const locked = [
    // a board's Wi-Fi password, an app's keys, a sketch's header, Rails 3's token, a script that sets variables
    'secrets.py', 'boards/pico/secrets.py', 'secrets.php', 'App/Secrets.swift', 'secrets.lua', 'secrets.h', 'include/secrets.hpp', 'sketch/secrets.ino',
    'my_secrets.h', 'wifi_credentials.h', 'include/wifi-password.hpp', 'WiFiPasswords.h', 'sketch/arduino_secrets.h', 'config/initializers/secret_token.rb', 'config/initializers/100-secret_token.rb', 'config/initializers/app_secret_token.rb',
    'secrets.ps1', 'secrets.psd1', 'secrets.bat', 'secrets.cmd', 'app-secrets.prod.ps1', 'secrets.py.bak', 'secrets copy.py',
  ]
  expect(locked.filter(path => !secretFile(path))).toEqual([])
  expect(locked.filter(path => !secretFile(`/Users/me/src/app/${path}`, '/Users/me/src/app'))).toEqual([])
  const open = [
    'secret.py', 'my_secrets.py', 'test_secrets.py', 'secrets_manager.py', 'credentials.py', 'passwords.py', 'secrets.pyi', 'Password.php', 'my_secrets.php', 'mysecrets.lua', 'Secret.swift', 'KeychainSecrets.swift',
    // gRPC's headers, among others
    'credentials.h', 'include/grpcpp/security/tls_credentials.h', 'wifi_credential.c', 'wifi.h', 'secret.h', 'credential.h', 'password.h', 'mysecrets.h', 'secrets.c', 'secrets.m', 'credentials.hs', 'token.rb', 'secret_token_spec.rb', 'mysecret_token.rb', 'secrets.rb', 'secret_tokens.rb',
    'secrets.go', 'secret.go', 'secrets.ts', 'secrets.js', 'secrets.rs', 'Secrets.kt', 'scripts/rotate-secrets.ps1', 'scripts/check-secrets.bat', 'scripts/get-secrets.cmd', 'discover_secret.ps1x',
  ]
  expect(open.filter(path => secretFile(path))).toEqual([])
})
