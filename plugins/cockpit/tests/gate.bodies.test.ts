// How a task's body is found in the file that holds it.
import { expect, test } from 'claude-code/testing'

import { isPlainlyLocal, justRecipe, makeRecipe, miseTask } from '../hooks/gate/bodies'

test('a make recipe, with its prerequisites first, and make\'s own marks dropped', () => {
  const file = 'VERSION := 1\n.PHONY: deploy build\n\nbuild:\n\tnpm run build\n\ndeploy: build ## ship it\n\t@echo "deploying"\n\t-firebase deploy \\\n\t  --project kiosk-prod\n\ncheck:\n\tnpm test\n'
  expect(makeRecipe(file, 'deploy')).toBe('npm run build\necho "deploying"\nfirebase deploy    --project kiosk-prod')
  expect(makeRecipe(file, 'check')).toBe('npm test')
  expect(makeRecipe(file, 'missing')).toBeUndefined()
  expect(makeRecipe('all:\n\techo $$HOME $(MAKE)\n', 'all')).toBe('echo $HOME $(MAKE)')
})

test('a just recipe, its dependencies first; a shebang recipe is not read', () => {
  const file = 'set shell := ["bash", "-c"]\n\nbuild:\n  vite build\n\ndeploy env="prod": build\n  @firebase deploy --project {{env}}\n\npy:\n  #!/usr/bin/env python3\n  print(1)\n'
  expect(justRecipe(file, 'deploy')).toBe('vite build\nfirebase deploy --project $JUST_VALUE')
  expect(justRecipe(file, 'py')).toBeUndefined()
})

test('a mise task, in each way the file may write it', () => {
  expect(miseTask('[tasks.deploy]\ndescription = "x"\nrun = "firebase deploy"\n', 'deploy')).toBe('firebase deploy')
  expect(miseTask('[tasks."db:migrate"]\nrun = [\n  "alembic upgrade head",\n  \'echo done\',\n]\n', 'db:migrate')).toBe('alembic upgrade head\necho done')
  expect(miseTask('[tasks.release]\nrun = """\nvite build\nnpm publish\n"""\n', 'release')).toBe('vite build\nnpm publish\n')
  expect(miseTask('[tasks]\nbuild = "vite build"\ndeploy = { run = "vercel --prod", description = "x" }\n', 'deploy')).toBe('vercel --prod')
  expect(miseTask('[tasks]\nbuild = "vite build"\n', 'build')).toBe('vite build')
  expect(miseTask('[tools]\nnode = "20"\n', 'deploy')).toBeUndefined()
})

test('plainly local: only tools that stay on this machine, and nothing the reader can\'t follow', () => {
  for (const body of ['vite build', 'tsc -p . && vitest run', 'rm -rf dist && mkdir dist && cp -r public/* dist/', 'git add -A && git commit -m x', 'npm ci && next build']) {
    expect(isPlainlyLocal(body), body).toBe(true)
  }
  for (const body of ['node deploy.mjs', './go.sh', 'npm run other', 'rsync -a dist/ host:/srv', '$CMD', 'curl -X POST https://x.example', 'cat <<EOF | sh\nx\nEOF', 'ssh host ls', 'docker run img ls', '']) {
    expect(isPlainlyLocal(body), body).toBe(false)
  }
})
