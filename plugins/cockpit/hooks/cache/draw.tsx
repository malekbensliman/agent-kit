// The Cache and usage tab, drawn from plain data: no `$` here. Charts are
// characters, so they read the same in tmux, in a docked pane and on the
// desktop. Every color comes with a glyph or a word.
import type { BoxProps, ButtonProps, ElementConstructor, RenderElement, TextProps } from 'claude-code'

import type { CacheCompaction, CacheFault, CacheMeasure, CacheRequest, CacheTotals } from '../../types'
import { fill, plain, tokens } from '../model'
import { LOOK } from '../shared/look'
import {
  causeWords,
  clockText,
  countdownOf,
  missText,
  noteText,
  percentText,
  recentShare,
  resetText,
  shareOf,
  stack,
  thousands,
  timeText,
  turnsOf,
  unreportedText,
  usageColor,
  windowName,
} from './model'

export type Elements = {
  Box: ElementConstructor<BoxProps>
  Text: ElementConstructor<TextProps>
  Button: ElementConstructor<ButtonProps>
}

export type CacheData = {
  now: number
  columns: number
  isWidget: boolean
  list: readonly CacheRequest[]
  totals: CacheTotals | null
  measure: CacheMeasure | null
  compaction: CacheCompaction | null
  /** The last read of the usage that failed, if any. */
  fault: CacheFault | null
  open: string | null
  showsAll: boolean
}

export type CacheActions = {
  open: (id: string) => unknown
  showAll: () => unknown
  refresh: () => unknown
}

// The chart's parts: read, written and new, each its own glyph and color.
const PARTS = [
  { name: 'read', glyph: '█', color: 'success' },
  { name: 'written', glyph: '▓', color: 'warning' },
  { name: 'new', glyph: '░', color: 'suggestion' },
] as const

// Requests drawn before "show all": the newest turns, this many requests at most.
const SHOWN = 24

export function drawCache(ui: Elements, d: CacheData, act: CacheActions): RenderElement {
  const { Box, Text, Button } = ui
  const width = Math.max(20, Math.floor(d.columns))
  const pc = d.measure?.promptCache

  function countdownRows() {
    const c = countdownOf(pc, d.now)
    if (c.state === 'cold') {
      return [
        <Text key="cold" color={LOOK.idle.color} wrap="truncate">{`${LOOK.idle.glyph} nothing cached yet`}</Text>,
      ]
    }
    const again = pc?.recacheTokens !== undefined ? `${tokens(pc.recacheTokens)} tokens to cache again` : 'size known after the next response'
    if (c.state === 'expired') {
      // A time, not an age: it stays true with nothing to draw it again.
      const when = c.isAtKnown && pc?.expiresAt !== undefined ? `expired at ${timeText(pc.expiresAt, d.now)}` : 'not warm: the last request cached nothing'
      return [
        <Text key="state" color={LOOK.idle.color} wrap="truncate">{`${LOOK.idle.glyph} ${when}`}</Text>,
        <Text key="again" color="inactive" wrap="wrap" maxLines={2}>{pc?.recacheTokens !== undefined ? `${again} on the next request` : again}</Text>,
      ]
    }
    const look = c.isEnding ? LOOK.waiting : LOOK.done
    const scale = ` of ${pc?.ttl ?? '5m'}`
    const f = fill(Math.max(4, width - scale.length), c.fraction * 100)
    return [
      <Text key="state" color={look.color} wrap="truncate" tabular>
        {`${look.glyph} ${c.isEnding ? 'expires in' : 'warm ·'} ${clockText(c.leftMs)}${c.isEnding ? '' : ' left'}`}
      </Text>,
      <Text key="bar" wrap="truncate">
        <Text color={look.color}>{f.done}</Text>
        <Text color="subtle">{f.empty}</Text>
        <Text color="inactive">{scale}</Text>
      </Text>,
      <Text key="again" color="inactive" wrap="wrap" maxLines={2}>{pc?.recacheTokens !== undefined ? `${again} if it runs out` : again}</Text>,
    ]
  }

  function shareRows() {
    const t = d.totals
    const session = t ? shareOf(t) : undefined
    const left = unreportedText(t)
    // Requests that carried nothing in have no share: said as that, never as 0% or as nothing heard.
    if (t && t.requests > 0 && session === undefined) {
      return [
        <Text key="none" color="inactive" wrap="wrap" maxLines={2}>{`no share: ${t.requests === 1 ? 'the request' : `${t.requests} requests`} reported no input`}</Text>,
        ...(left ? [<Text key="unreported" color="inactive" wrap="wrap" maxLines={2}>{left}</Text>] : []),
      ]
    }
    if (!t || session === undefined) return [<Text key="none" color="inactive" wrap="wrap" maxLines={2}>{left || 'no request reported yet'}</Text>]
    const recent = recentShare(d.list)
    const input = t.read + t.written + t.fresh
    const label = (text: string) => text.padEnd(Math.min(13, width - 9))
    // Since the first request the cockpit heard: a resumed session's earlier ones aren't in it.
    return [
      <Text key="session" wrap="truncate">
        <Text color="inactive">{label(`since ${timeText(t.since, d.now)}`)}</Text>
        <Text bold>{percentText(session)}</Text>
        <Text color="inactive">{` of ${tokens(input)}${width >= 40 ? ` in ${t.requests} ${t.requests === 1 ? 'request' : 'requests'}` : ''}`}</Text>
      </Text>,
      ...(recent.share !== undefined && recent.turns > 1 && t.turns > recent.turns
        ? [
            <Text key="recent" wrap="truncate">
              <Text color="inactive">{label(`last ${recent.turns} turns`)}</Text>
              <Text bold>{percentText(recent.share)}</Text>
            </Text>,
          ]
        : []),
      ...(left ? [<Text key="unreported" color="inactive" wrap="wrap" maxLines={2}>{left}</Text>] : []),
    ]
  }

  // Every bar of the chart has the same cells, so all are on one scale: the
  // total and a mark beside each (` ○ first`), and at wide widths, where the
  // record holds a miss, room for its cause.
  const LABEL = 6
  const MARK = 8
  const hasMiss = d.list.some(r => r.isMiss)
  const causeRoom = hasMiss && width >= 70 ? Math.min(30, width - 2 - LABEL - MARK - 30) : 0
  const cells = Math.max(4, width - 2 - LABEL - MARK - causeRoom)

  // A request with no figures: a line of words where its bar would be. Nothing to open, so no Button.
  function notedRow(r: CacheRequest) {
    const look = r.note === 'failed' || r.note === 'unreadable' ? LOOK.error : LOOK.idle
    return (
      <Text key={`noted-${r.id}`} wrap="truncate">
        <Text color="inactive">{'  '}</Text>
        <Text color={look.color}>{`${look.glyph} ${noteText(r.note ?? 'no usage')}`}</Text>
        <Text color="inactive">{width >= 44 ? ': no figures' : ''}</Text>
      </Text>
    )
  }

  function requestRow(r: CacheRequest, scale: number) {
    if (r.note) return notedRow(r)
    const total = r.read + r.written + r.fresh
    const label = ` ${tokens(total).padStart(LABEL - 1)}`
    const mark = r.isMiss ? ` ${LOOK.error.glyph} miss` : r.isFirst ? ` ${LOOK.idle.glyph} first` : ''
    const cause = r.isMiss && causeRoom >= 10 ? plain(`: ${missText(r)}`, causeRoom) : ''
    const lengths = stack(cells, scale, [r.read, r.written, r.fresh])
    const used = lengths.reduce((s, n) => s + n, 0)
    const isOpen = d.open === r.id
    return (
      <Button key={`req-${r.id}`} plain onPress={() => act.open(r.id)}>
        <Text color="inactive">{isOpen ? '▾ ' : '  '}</Text>
        {PARTS.map((p, i) => (
          <Text color={p.color}>{p.glyph.repeat(lengths[i] ?? 0)}</Text>
        ))}
        <Text>{' '.repeat(Math.max(0, cells - used))}</Text>
        <Text color="inactive">{label}</Text>
        {mark ? <Text color={r.isMiss ? LOOK.error.color : LOOK.idle.color}>{mark}</Text> : ''}
        {cause ? <Text color="inactive">{cause}</Text> : ''}
      </Button>
    )
  }

  function requestDetail(r: CacheRequest) {
    const miss = missText(r)
    return (
      <Box key={`detail-${r.id}`} flexDirection="column" paddingLeft={2}>
        <Text color="inactive" wrap="truncate">{`read ${thousands(r.read)} · written ${thousands(r.written)}`}</Text>
        <Text color="inactive" wrap="truncate">{`new ${thousands(r.fresh)} · output ${thousands(r.output)}`}</Text>
        <Text color="inactive" wrap="truncate">{r.model || 'model not reported'}</Text>
        {r.isMiss ? <Text color={LOOK.error.color} wrap="wrap" maxLines={3}>{`${LOOK.error.glyph} miss: ${miss}`}</Text> : ''}
        {r.isMiss && r.isCauseOld && r.causes?.length ? (
          <Text color="inactive" wrap="wrap" maxLines={3}>{`The engine's last causes, unchanged since an earlier miss: ${r.causes.map(causeWords).join(', ')}`}</Text>
        ) : (
          ''
        )}
        {r.isFirst ? (
          <Text color="inactive" wrap="wrap" maxLines={3}>
            {r.read ? 'the first request heard: it read a cache made before the cockpit was listening' : 'the first request heard: the cache was written from nothing'}
          </Text>
        ) : (
          ''
        )}
      </Box>
    )
  }

  // The newest requests, cut inside a turn where one turn alone holds more;
  // every one the record keeps once asked. A turn not drawn whole says how
  // many requests it had, from its steps' places.
  function chartRows() {
    if (!d.list.length) return [<Text key="empty" color="inactive" wrap="wrap" maxLines={3}>Nothing reported yet: each request of the conversation shows here once it answers.</Text>]
    const drawn = d.showsAll ? d.list : d.list.slice(-SHOWN)
    const shown = turnsOf(drawn)
    const heard = Math.max(d.list.length, (d.totals?.requests ?? 0) + (d.totals?.unreported ?? 0))
    const scale = Math.max(1, ...drawn.map(r => r.read + r.written + r.fresh))
    const rows: RenderElement[] = [
      <Text key="legend" wrap="truncate">
        {PARTS.flatMap((p, i) => [<Text color={p.color}>{p.glyph}</Text>, <Text color="inactive">{` ${p.name}${i < PARTS.length - 1 ? '  ' : ''}`}</Text>])}
      </Text>,
    ]
    if (drawn.length < d.list.length) {
      rows.push(
        <Box key="earlier" gap="sm">
          <Text color="inactive" wrap="truncate">{`… ${heard - drawn.length} earlier`}</Text>
          <Button key="show-all" plain hotkey="e" label="show all" onPress={() => act.showAll()} />
        </Box>,
      )
    } else if (heard > d.list.length) {
      // Some of them may have reported nothing, and those are in no share: the counts above hold them all.
      rows.push(<Text key="dropped" color="inactive" wrap="wrap" maxLines={2}>{`… ${heard - d.list.length} earlier, counted above but no longer kept`}</Text>)
    }
    for (const g of shown) {
      const first = g.requests[0]
      const had = (g.requests.at(-1)?.step ?? 0) + 1
      const count = g.requests.length < had ? ` · newest ${g.requests.length} of ${had} requests` : had > 1 ? ` · ${had} requests` : ''
      rows.push(
        <Text key={`turn-${g.turn}`} color="inactive" wrap="truncate">
          {`Turn ${g.turn}${count}${first ? ` · ${timeText(first.at, d.now)}` : ''}`}
        </Text>,
      )
      for (const r of g.requests) {
        rows.push(requestRow(r, scale))
        if (d.open === r.id && !r.note) rows.push(requestDetail(r))
      }
    }
    if (d.showsAll && d.list.length > SHOWN) rows.push(<Button key="show-fewer" plain hotkey="e" label="show fewer" onPress={() => act.showAll()} />)
    return rows
  }

  // A table in cells: names as wide as the longest (cut past 14), a space,
  // the percentage, then bars all of one width, so the reset times line up too.
  function usageRows() {
    const m = d.measure
    // A read that failed since the last measure: said, and what was measured before stays, with its time.
    const f = d.fault
    const faultRow = f ? (
      <Text key="fault" color={LOOK.error.color} wrap="wrap" maxLines={3}>{`${LOOK.error.glyph} couldn't read the usage at ${timeText(f.at, d.now)}: ${f.why}`}</Text>
    ) : null
    if (!m) return [faultRow ?? <Text key="none" color="inactive">no usage reported yet</Text>]
    const rows: RenderElement[] = faultRow ? [faultRow] : []
    const nameW = Math.min(14, Math.max('context'.length, ...m.rateLimits.map(w => windowName(w.kind).length)))
    const name = (text: string) => `${text.length > nameW ? `${text.slice(0, nameW - 1)}…` : text.padEnd(nameW)} `
    const indent = ' '.repeat(nameW + 1)
    const isWide = width >= 44
    // A reset that has come: the percentage was measured before it, so it says so, dimmed.
    const isPast = m.rateLimits.map(w => w.resetsAt !== undefined && Date.parse(w.resetsAt) <= d.now)
    const resets = m.rateLimits.map((w, i) => {
      const at = resetText(w.resetsAt, d.now)
      return at ? (isPast[i] ? ` · reset at ${at}` : ` → ${at}`) : ''
    })
    const resetW = Math.max(0, ...resets.map(r => r.length))
    const barW = Math.min(20, width - indent.length - 5 - resetW)
    const hasBars = isWide && barW >= 6
    for (const [i, w] of m.rateLimits.entries()) {
      const pct = Math.max(0, w.percentUsed)
      const reset = resets[i] ?? ''
      const bar = hasBars ? fill(barW, Math.min(100, pct)) : undefined
      rows.push(
        <Text key={`limit-${i}`} wrap="truncate">
          <Text color="inactive">{name(windowName(w.kind))}</Text>
          <Text color={isPast[i] ? 'inactive' : usageColor(pct)}>{`${Math.round(pct)}%`.padStart(4)}</Text>
          {bar ? <Text color={isPast[i] ? 'inactive' : usageColor(pct)}>{` ${bar.done}`}</Text> : ''}
          {bar ? <Text color="subtle">{bar.empty}</Text> : ''}
          {reset ? <Text color="inactive">{reset}</Text> : ''}
        </Text>,
      )
    }
    const ctx = m.context
    if (ctx.tokens === undefined || ctx.percent === undefined) {
      rows.push(
        <Text key="context" wrap="truncate">
          <Text color="inactive">{name('context')}</Text>
          <Text color="inactive">{`not measured yet · ${tokens(ctx.window)} window`}</Text>
        </Text>,
      )
    } else {
      const c = d.compaction
      const at = c?.isEnabled && c.threshold ? Math.min(100, (c.threshold / Math.max(1, ctx.window)) * 100) : undefined
      const color = at !== undefined && ctx.percent >= at - 10 ? 'warning' : 'claude'
      rows.push(
        <Text key="context" wrap="truncate">
          <Text color="inactive">{name('context')}</Text>
          <Text color={color}>{`${Math.round(ctx.percent)}%`.padStart(4)}</Text>
          <Text color="inactive">{` of ${tokens(ctx.window)}`}</Text>
        </Text>,
      )
      if (isWide) {
        const cells = Math.min(30, width - indent.length)
        const lit = Math.min(cells, Math.round((cells * Math.min(100, ctx.percent)) / 100))
        const mark = at === undefined ? -1 : Math.min(cells - 1, Math.round((cells * at) / 100))
        const track = [...Array(cells)].map((_, i) => (i === mark ? '┊' : i < lit ? '━' : '─'))
        rows.push(
          <Text key="context-bar" wrap="truncate">
            <Text>{indent}</Text>
            <Text color={color}>{track.slice(0, lit).join('')}</Text>
            <Text color="subtle">{track.slice(lit).join('')}</Text>
          </Text>,
        )
      }
      // Off and not reported are told apart: a missing breakdown says neither.
      const when =
        !c ? 'compaction point not read yet'
        : c.isEnabled === undefined ? 'compaction point not reported'
        : !c.isEnabled ? 'auto-compact is off'
        : c.threshold ? `compacts at ${tokens(c.threshold)}`
        : 'compaction point not reported'
      rows.push(<Text key="compacts" color="inactive" wrap="truncate">{`${indent}${when}`}</Text>)
    }
    rows.push(
      <Text key="cost" wrap="truncate">
        <Text color="inactive">{name('cost')}</Text>
        {m.cost ? <Text>{`$${m.cost.usd.toFixed(2)}`}</Text> : <Text color="inactive">not reported</Text>}
        {m.cost ? <Text color="inactive">{' (estimate)'}</Text> : ''}
      </Text>,
    )
    if (m.cost?.hasUnknownPrice) {
      rows.push(
        <Box key="cost-note" paddingLeft={indent.length}>
          <Text color="inactive" wrap="wrap" maxLines={3}>a model with no known price is counted at another's</Text>
        </Box>,
      )
    }
    if (!m.rateLimits.length) rows.push(<Text key="no-limits" color="inactive" wrap="truncate">no rate limits reported</Text>)
    return rows
  }

  const section = (key: string, title: string, rows: RenderElement[], note = '') => (
    <Box key={key} flexDirection="column">
      <Text wrap="truncate">
        <Text bold>{title}</Text>
        {note ? <Text color="inactive">{` · ${note}`}</Text> : ''}
      </Text>
      {rows}
    </Box>
  )

  if (d.isWidget) {
    const t = d.totals
    const session = t ? shareOf(t) : undefined
    return (
      <Box flexDirection="column">
        {countdownRows().slice(0, 1)}
        <Text color="inactive" wrap="truncate">{session !== undefined ? `${percentText(session)} read from the cache` : t?.requests || t?.unreported ? 'no usage reported yet' : 'no request yet'}</Text>
      </Box>
    )
  }

  const subagents = d.totals?.subagentRequests ?? 0
  // Bars, columns and the usage table line up in spaces: on the monospaced
  // cell, so they line up on the desktop as in a terminal.
  return (
    <Box flexDirection="column" gap="md" mono>
      <Box key="head" flexDirection="column">
        <Box gap="sm" justifyContent="space-between">
          <Box flexShrink={1}>
            <Text wrap="truncate">
              <Text bold>Cache</Text>
              <Text color="inactive"> · main conversation</Text>
            </Text>
          </Box>
          <Box flexShrink={0}>
            <Button key="refresh" plain hotkey="r" label="refresh" onPress={() => act.refresh()} />
          </Box>
        </Box>
        {countdownRows()}
      </Box>
      {section('share', 'Read from the cache', shareRows())}
      {section('requests', 'Requests, newest last', chartRows())}
      {section('usage', 'Usage', usageRows(), d.measure ? `as of ${timeText(d.measure.at, d.now)}` : '')}
      <Box key="foot" flexDirection="column">
        {subagents > 0 ? (
          <Text color="inactive" wrap="wrap" maxLines={3}>{`${subagents} subagent ${subagents === 1 ? 'request' : 'requests'} left out: each subagent keeps a cache of its own.`}</Text>
        ) : (
          <Text color="inactive" wrap="wrap" maxLines={2}>Subagents keep caches of their own and are left out.</Text>
        )}
        {d.list.some(r => !r.note) ? <Text color="inactive" wrap="wrap" maxLines={2}>{`Press a request for its numbers.`}</Text> : ''}
      </Box>
    </Box>
  )
}

