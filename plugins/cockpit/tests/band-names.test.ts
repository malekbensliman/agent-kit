// Safe and unsafe names, local hosts, and widths in cells.
import { expect, test } from 'claude-code/testing'

import { cells, cut, cutName, padCells } from '../hooks/band/cells'
import { isLocalHost, isProdName, isSafeName } from '../hooks/model'

test('a name is safe by a whole part of it, and production wins', () => {
  for (const name of ['kiosk-staging', 'kioskStaging', 'my_dev_project', 'dev2', 'test', 'app-stg-eu', 'local', 'demo-emulator', 'SANDBOX', 'api.stage.internal', 'web-dev-01']) {
    expect([name, isSafeName(name)]).toEqual([name, true])
  }
  for (const name of [
    // A safe word inside another word is no safe part.
    'devops-prod',
    'devops',
    'latest',
    'contest-app',
    'my-family-archive',
    // Not on the safe list, so unsafe.
    'nonprod',
    'preprod',
    // Production wins over any safe part.
    'staging-prod',
    'dev-production',
    'test-prd',
    'stage-live',
    'devProd',
    'prod01-dev',
    'stgLIVE',
    '',
  ]) {
    expect([name, isSafeName(name)]).toEqual([name, false])
  }
  expect(isProdName('acme-prod01')).toBe(true)
  expect(isProdName('product-dev')).toBe(false)
  expect(isProdName('livestream')).toBe(false)
})

test('a database host is local by name, and a production part wins there too', () => {
  for (const host of ['localhost', '127.0.0.1', '127.0.1.1', '::1', '[::1]', 'db', 'postgres', 'my-db', 'db.local', 'api.localhost']) {
    expect([host, isLocalHost(host)]).toEqual([host, true])
  }
  for (const host of ['prod-db', 'db-production', 'live', 'prod.db.local', 'ep-x-pooler.neon.tech', '10.0.0.5', 'db.example.com', '']) {
    expect([host, isLocalHost(host)]).toEqual([host, false])
  }
})

test('widths are counted in cells: CJK and emoji take two, marks none', () => {
  expect(cells('Tasks')).toBe(5)
  expect(cells('仕様を書く')).toBe(10)
  expect(cells('🚀 go')).toBe(5)
  expect(cells('e\u0301')).toBe(1)
  expect(cells('◐◓◑◒◆✕✓○●◉⦗⦘━─❮❯▾▸')).toBe(18)
  expect(cut('Build the band', 9)).toBe('Build th…')
  expect(cut('仕様を書く', 7)).toBe('仕様を…')
  expect(cells(cut('仕様を書く', 6))).toBeLessThanOrEqual(6)
  expect(cut('abc', 3)).toBe('abc')
  expect(cut('abcd', 1)).toBe('…')
  expect(cut('abcd', 0)).toBe('')
  // No space left standing before the ellipsis.
  expect(cut('one two', 5)).toBe('one…')
  expect(padCells('仕様', 6)).toBe('仕様  ')
})

// A sign followed by U+FE0F, a keycap, a joined emoji and a flag are each one
// character two cells wide, as Ghostty draws them; the widths here are written
// out by hand, not taken from cells().
test('an emoji made of several code points is one character, two cells wide, and is never cut inside', () => {
  const table: [string, number][] = [
    ['\u26a0\ufe0f', 2], ['\u2764\ufe0f', 2], ['\u2714\ufe0f', 2], ['\u2139\ufe0f', 2], ['\u23f1\ufe0f', 2], ['1\ufe0f\u20e3', 2],
    ['\u{1f469}\u200d\u{1f4bb}', 2], ['\u{1f468}\u200d\u{1f469}\u200d\u{1f467}', 2], ['\u{1f1fa}\u{1f1f8}', 2], ['\u{1f44d}\u{1f3fd}', 2],
    ['\u26a0', 1], ['a\u0301', 1], ['\u26a0\ufe0f Fix \u26a0\ufe0f', 9],
  ]
  for (const [text, width] of table) expect([text, cells(text)]).toEqual([text, width])
  expect(cut('ab\u{1f469}\u200d\u{1f4bb}cd', 4)).toBe('ab…')
  expect(cut('\u26a0\ufe0f\u26a0\ufe0f\u26a0\ufe0f', 5)).toBe('\u26a0\ufe0f\u26a0\ufe0f…')
  expect(cut('1\ufe0f\u20e3 one', 2)).toBe('…')
})

test('a target is never cut so that prod leaves its name', () => {
  const names = ['acme-company-production-eu-west1', 'production-acme-analytics-eu', 'acme-analytics-eu-west1-prod', 'customer-data-prd-europe-west4', 'kiosk-staging-europe-west4-x']
  for (const name of names) {
    for (let width = 12; width <= name.length; width++) {
      const shown = cutName(name, width)
      expect([name, width, shown.length <= width]).toEqual([name, width, true])
      const decides = /prod|production|prd|staging/.exec(name)![0]
      expect([name, width, shown.includes(decides)]).toEqual([name, width, true])
      if (shown !== name) expect(shown).toContain('…')
    }
  }
  expect(cutName('short', 10)).toBe('short')
  expect(cutName('acme-company-production-eu-west1', 20)).toBe('…production-eu-west1')
  expect(cutName('acme-company-production-eu-west1-x', 16)).toBe('…y-production-e…')
  expect(cutName('my-family-archive-2026', 12)).toBe('my-family-a…')
})

test('a host that says production in any way is never local', () => {
  for (const host of ['dbProd', 'db-PROD', 'prodDb', 'livecache'.replace('cache', '-cache')]) expect([host, isLocalHost(host)]).toEqual([host, false])
  for (const host of ['localhost.', '::ffff:127.0.0.1', '127.0.0.53']) expect([host, isLocalHost(host)]).toEqual([host, true])
})

test('prod hidden by an escape code, an unseen character or look-alike letters still counts', () => {
  for (const name of ['staging\u001b[31mprod', 'staging\u001b[31m-prod', 'staging-pro\u200bd', 'pro\u00add-staging', 'staging-\uff50\uff52\uff4f\uff44', 'd\u0435v', '\u017ftaging', '\ufb06aging', 'stag\u200ding', 'dev\u0662']) expect([name, isSafeName(name)]).toEqual([name, false])
  // Any other character only separates parts.
  for (const name of ['kiosk staging', 'dev ', 'dev-t\u03bfols', 'dev\u{1f680}app', '\u30c6\u30b9\u30c8-dev']) expect([name, isSafeName(name)]).toEqual([name, true])
  expect(isProdName('staging-pro\u200bd')).toBe(true)
  expect(isProdName('staging-\uff50\uff52\uff4f\uff44')).toBe(true)
})

test("24. a cluster's service is not this machine: a .local name of more than two parts isn't local", () => {
  for (const host of ['postgres.default.svc.cluster.local', 'db.cluster.local', 'db.team.local', 'redis.cache.svc.cluster.local.']) expect([host, isLocalHost(host)]).toEqual([host, false])
  for (const host of ['db.local', 'macbook.local', 'DB.LOCAL', 'db', 'app.localhost', 'a.b.localhost']) expect([host, isLocalHost(host)]).toEqual([host, true])
})
