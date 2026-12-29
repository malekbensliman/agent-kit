// What the cockpit keeps in $.state for the session (see SPEC.md).
//
// Each area has two spots, one for its types and one for its keys, and writes
// only there. Its keys start with its name (`filesTree`); the band's came
// first and keep theirs. The engine reads this file as text: it may import
// nothing, and every key must be written out in PluginState below, not merged
// or intersected from elsewhere.

// ── band ──────────────────────────────────────────────────────────────────────

/** The sidebar's tabs. */
export type Tab = 'home' | 'session' | 'files' | 'view' | 'agents' | 'handoffs' | 'services' | 'timeline' | 'stack' | 'cache'

export type StepState = 'pending' | 'running' | 'done'

/** One step of a bar: a task Claude made, a todo, or a plan's step. */
export type Step = {
  id: string
  title: string
  /** What Claude says while it works on it ("Running tests"). */
  active?: string
  stage?: string
  state: StepState
  startedAt?: number
  doneAt?: number
}

/** A plan's step as the plan file names it, kept to place tasks in stages. */
export type PlanStep = { title: string; stage: string }

export type Bar = {
  id: string
  title: string
  source: 'tasks' | 'todos' | 'plan'
  steps: Step[]
  stages: string[]
  plan?: PlanStep[]
  startedAt: number
  doneAt?: number
  /** The last turn ended on a question to the person. */
  isWaiting?: boolean
  /** False for a plan whose steps no task or todo has reported on yet. */
  isReported: boolean
  /** The last turn ended without an answer: an API error, or the model refused. */
  failure?: 'error' | 'refusal'
}

/** A running subagent, as $.agent.list() and its tool calls show it. */
export type AgentStrip = {
  id: string
  name: string
  type: string
  model?: string
  effort?: string
  status: string
  startTime: number
  tokens: number
  tool?: string
}

export type Segment = {
  label: string
  value: string
  isSafe: boolean
  /** Drawn after the value: `as me@x.io`. */
  detail?: string
  /** A note about the row, not a target: `from <folder>`. */
  isNote?: boolean
  /** Why the value is what it is, in words: a reading that failed, or what it rests on. */
  why?: string
}

/** The targets row: unread until the first reading finishes, so a blank row never means "none". */
export type Targets = { isRead: boolean; segments: Segment[] }

/** The fullest rate-limit window: its kind (`five_hour`, `seven_day`), how much of it is used, when it resets. */
export type Usage = { percent: number; resetsAt?: string; kind?: string }

/** The last test run: its runner and exit status in words, never the command. */
export type LastTest = { runner: string; status: string; isFailed: boolean }

// ── files ─────────────────────────────────────────────────────────────────────

/** The folder the Files tab shows: the session's repository, or its folder outside one. */
export type FilesRoot = {
  /** Absolute, as the session spells it. */
  root: string
  /** Where it really is, every link resolved: the fence nothing is shown outside of. */
  real: string
  isRepo: boolean
  /** git's `core.ignorecase`: the disk takes `README` and `readme` for one name. */
  isCaseless: boolean
  /** The session's folder below the root, open from the start ('' at the root). */
  home: string
  /**
   * Whose repository it is: the one the session started in, a worktree of that one, or any
   * other (an unpacked archive, a clone below the project), whose own config names programs
   * the tab starts for nobody. Absent in a root kept by an older build: read as `other`.
   */
  whose?: 'session' | 'worktree' | 'other'
}

/** One path's git status, as porcelain v2 spells it. */
export type FilesGit = {
  /** The index's letter, then the worktree's: `M.`, `.M`, `??`, `UU` (`.` unchanged). */
  xy: string
  /** Where a rename or a copy came from, relative to the root. */
  from?: string
  /** A submodule's own state, `S<commit><tracked><untracked>`, when the path is one. */
  sub?: string
  /** git names the path a second time, as untracked: out of the index and still on disk (`git rm --cached`). */
  isUntracked?: boolean
  /** The file's modification time when the status was read: what tells a command's change. */
  mtimeMs?: number
}

export type FilesStatus = {
  /** When git answered. */
  at: number
  /** `repo`: git answered. `none`: not a repository. `failed`: git did not answer (`why`). */
  kind: 'repo' | 'none' | 'failed'
  why?: string
  /** The branch, or '' when detached. */
  branch: string
  /** The commit checked out, shortened; '' before the first commit. */
  commit: string
  upstream?: string
  /** Absent with no upstream, or one that is gone. */
  ahead?: number
  behind?: number
  /** Changed paths, relative to the root as git spells them; an untracked folder ends in `/`. */
  files: Record<string, FilesGit>
  /** Entries git gave past those kept. */
  dropped: number
  /** Filters of the repository's own config that were switched off for this read: it is not the session's. */
  filtersOff?: string[]
}

/** One entry of a folder, as the disk spells its name. */
export type FilesEntry = {
  name: string
  kind: 'dir' | 'file' | 'link' | 'other'
  size: number
  mtimeMs: number
  isIgnored?: boolean
  /** Not to be previewed: a secret's name, or a rule denies Claude reading it (`guard` says which). */
  guard?: string
  /** A folder that is a repository of its own. */
  repo?: 'repo' | 'submodule' | 'worktree'
  /** Where a link leads: a file or a folder inside the root, outside it, or nowhere. */
  leads?: 'file' | 'dir' | 'outside' | 'nowhere'
  /** A link's target: relative to the root inside it, absolute outside. */
  target?: string
}

export type FilesListing = {
  at: number
  entries: FilesEntry[]
  /** Entries past those kept. */
  more: number
  /** Why the folder could not be read; `entries` is then empty. */
  why?: string
  /** The ignore rules could not be read: no entry is marked ignored. */
  ignoreWhy?: string
  /** What was not looked up for entries past a limit, in words the tree draws as they are. */
  skipped?: string[]
  /** The folder's own modification time when it was listed: unchanged, a huge folder is not listed again. */
  mtimeMs?: number
}

/** Folders the person opened (true) or closed (false) by hand, and those Claude's work opened. */
export type FilesFolds = { hand: Record<string, boolean>; auto: string[] }

/** What Claude did to a path, most recent first. */
export type FilesActivity = {
  /** Relative to the root, as the tool named it. */
  path: string
  kind: 'read' | 'edit' | 'write' | 'command'
  /** `Claude` for the main loop, else the subagent's name. */
  by: string
  /** For `command`: what ran, masked; several since the last read say how many. */
  command?: string
  /** When it started, or when it ended once done. */
  at: number
  /** The tool calls on it still running. */
  running: string[]
}

export type FilesView = {
  isTouchedOnly: boolean
  /** The file previewed, relative to the root. */
  chosen?: string
  /** The row the focus ring is on, so the rows drawn stay around it. */
  focus?: string
}

export type FilesPreview = {
  path: string
  kind: 'text' | 'image' | 'binary' | 'empty' | 'huge' | 'gone' | 'deleted' | 'guarded' | 'folder' | 'outside' | 'failed'
  why?: string
  size?: number
  mtimeMs?: number
  /** The lines held, from `startLine`: a window of the file, never all of it. */
  lines?: string[]
  startLine?: number
  totalLines?: number
  /** The first line drawn, inside the window held; paging moves it. */
  from?: number
  /** The first line git says changed. */
  firstChange?: number
  /** A PNG's bytes, base64, and its size in pixels. */
  png?: string
  width?: number
  height?: number
  /** What a picture or a binary is (`JPEG image`). */
  type?: string
  at: number
}

/** The last thing a press said: copied, opened, or why not. */
export type FilesNote = { text: string; isError: boolean; at: number }

/** What is being read now, so the tab can say so. */
export type FilesLoad = { isStatus: boolean; folders: string[] }

// ── shared: pictures ──────────────────────────────────────────────────────────

/** Whether the terminal draws pictures, as the engine said once one was on the screen, and why not. */
export type PicturesDrawn = { isDrawn: boolean; why?: string }

// ── view ──────────────────────────────────────────────────────────────────────

/** The three views of the View tab. */
export type ViewMode = 'plan' | 'answer' | 'file'

/** What the last event said of the plan, and nothing more. */
export type ViewPlanState = 'writing' | 'reentered' | 'waiting' | 'approved' | 'sentBack' | 'ended'

/** The plan file the engine named in plan mode, as it was last read. */
export type ViewPlan = {
  path: string
  /** Its text, credentials covered. */
  text: string
  title: string
  state: ViewPlanState
  /** When that state began. */
  stateAt: number
  /** When the file was last read, and what its modification time was then. */
  readAt: number
  mtimeMs: number
  /** Why the file couldn't be read when last asked: shown over what was read before, if anything was. */
  why?: string
  /** Characters past what the tab keeps of a text, left out before it was split. */
  cut?: number
  /** Which round of plan mode it is: a new round may open the tab again, the same one never. */
  round: number
}

/** Claude's last turn on the main loop, its texts in order. */
export type ViewAnswer = {
  /** The turn's texts, credentials covered. */
  texts: string[]
  /** The one the rule took for the answer, and the one shown now. */
  chosen: number
  shown: number
  /** When the turn ended, how long it took, and how: answer, aborted, refusal, error. Absent when read back, since nobody saw it end. */
  at?: number
  durationMs?: number
  reason: string
  /** Read back from the transcript after a reload: other texts of the turn may be missing. */
  isFromTranscript?: boolean
  /** Characters of each text past what the tab keeps, left out before it was split. */
  cuts?: number[]
  /** A turn since that ended with no text (Esc, an error): it replaced nothing, and is said above. */
  after?: { reason: string; at: number }
}

/** A file shown with /view. */
export type ViewFile = {
  path: string
  /** Where the path landed when it was checked: what is read and drawn, never the spelling again. */
  real?: string
  kind: 'image' | 'pdf' | 'markdown'
  /** An image's format, by its bytes. */
  format?: string
  size: number
  mtimeMs: number
  /** A PDF's page shown, its pages, and its first page's size in points. */
  page: number
  pages?: number
  pageWidth?: number
  pageHeight?: number
  /** A Markdown file's text, credentials covered, and the characters past what the tab keeps. */
  text?: string
  cut?: number
  at: number
  /** Why it can't be shown now, when it can't. */
  why?: string
}

/** A picture made from a source, by its key: being made, made, or why not. */
export type ViewPicture = {
  state: 'working' | 'ready' | 'failed'
  /** The PNG, in the mod's own folder or where the picture was. */
  file?: string
  width?: number
  height?: number
  why?: string
  /** The program that would make it, when it isn't installed. */
  tool?: string
  at: number
}

// ── agents tab ────────────────────────────────────────────────────────────────

/**
 * Where an agent's loop stands, as the cockpit last heard: `AgentStatus`, with
 * `stopped` for a run someone stopped, and `unknown` for one that left the
 * agent list while it seemed to run, its end unseen.
 */
export type AgentsTabStatus = 'pending' | 'running' | 'waiting' | 'idle' | 'completed' | 'failed' | 'stopped' | 'unknown'

/** Who started an agent: the main loop, another agent, or a plugin. */
export type AgentsTabOrigin = { kind: 'main' } | { kind: 'agent'; id: string } | { kind: 'plugin'; name: string }

/** Token counts its requests reported, summed: input in three parts, as the API splits it. */
export type AgentsTabTally = {
  /** Input neither read from the cache nor written to it. */
  input: number
  cacheRead: number
  cacheWrite: number
  output: number
}

export type AgentsTabTokens = AgentsTabTally & {
  /** The requests that reported usage, and so are counted above. */
  requests: number
  /** Requests that ended with no usage reported: failed, stopped mid-stream, or answered by a hook. */
  unreported: number
}

/** A stretch of an agent's time: a tool running, a request under way, a wait. */
export type AgentsTabSpan = { kind: 'tool' | 'think' | 'wait'; start: number; end: number }

/** One run of an agent's loop; a resumed agent has a second. */
export type AgentsTabRun = { start: number; end?: number }

/**
 * An agent's oldest runs and spans, once there were too many to keep apart:
 * one digit a `step` from `from`, the most that went on in it (1 a run, 2 a
 * wait, 3 a request, 4 a tool; 0 none). Coarse, but nothing in it is dropped.
 */
export type AgentsTabHistory = { from: number; step: number; cells: string }

/** A tool call under way, named as `toolSummary` names it, its input masked. */
export type AgentsTabTool = { id: string; summary: string; since: number }

/** One agent as the cockpit saw it. Every text in it is cleaned and masked already. */
export type AgentsTabAgent = {
  id: string
  /** What SendMessage addresses it by, when it has a name. */
  name: string
  /** The Agent call's few words of its task. */
  task: string
  type: string
  model?: string
  effort?: string
  origin?: AgentsTabOrigin
  isTeammate: boolean
  status: AgentsTabStatus
  /** When an event last said where it stood: a list read asked before then says older news. */
  statusAt?: number
  /**
   * The list ended its run, in a read asked then, and no event had: an event
   * after that, or a later read that says it runs, takes it back.
   */
  listEndAsked?: number
  /**
   * The list has said its run is over, in reads asked from then on, while the
   * tab's own hooks were inside a request or a tool of it: it is believed once
   * it has said so for a while.
   */
  listEndSaid?: number
  /** How its last run or turn ended, in words, when that says more than its status. */
  note?: string
  /** The note tells of a fault: an API error, a refusal. */
  isNoteError?: boolean
  /** False until its spawn or $.agent.list() names it: until then it may be one of the engine's own forks. */
  isConfirmed: boolean
  /** True when the cockpit saw it from its start, so every request it made was counted. */
  isWhole: boolean
  isListed: boolean
  startedAt: number
  /** When the cockpit first heard of it. */
  seenAt: number
  /** When its run ended; with `isEndUnseen`, when the cockpit first knew it had. */
  endedAt?: number
  /**
   * The list said it was over, read too long after anything was last heard of
   * it to say when: it ended at or before `endedAt`, and after `aliveUntil`.
   */
  isEndUnseen?: boolean
  /** With an end unseen: the last moment it was known to run. */
  aliveUntil?: number
  runs: AgentsTabRun[]
  /** Runs let go to keep the record small: how many, and how long they ran together. */
  earlier?: { runs: number; ms: number }
  /** Its oldest runs and spans, kept coarse. */
  history?: AgentsTabHistory
  tools: AgentsTabTool[]
  /** A request of its loop has been under way since then. */
  requestSince?: number
  /** The list has said `waiting` since then. */
  waitSince?: number
  /** The wait was first seen long after it was last heard of: it began at or before `waitSince`. */
  isWaitUnseen?: boolean
  spans: AgentsTabSpan[]
  tokens: AgentsTabTokens
  /** The turn under way, and how many of its requests reported usage. */
  turn?: { id: string; steps: number }
  /** `/cost`'s own count of its requests, from $.agent.list(). */
  ledger?: AgentsTabTally
  /** Its progress summary from the list, when it says more than the task. */
  label?: string
  /** Its latest visible text, a few lines. */
  text: string[]
  /** The opening of its last report. */
  report: string[]
}

/** What the tab keeps: every agent it saw, small and capped. */
export type AgentsTabRecord = {
  agents: AgentsTabAgent[]
  /** Finished agents let go to keep the record small. */
  dropped: number
  /** When the cockpit began keeping it. */
  since: number
  /** Why $.agent.list() last failed; '' while it answers. */
  listWhy: string
  /** When $.agent.list() first answered; 0 before it has. A later answer leaves it, so a read that changes nothing writes nothing. */
  listedAt: number
}

/** Why the main view couldn't show an agent's transcript. */
export type AgentsTabNote = { id: string; text: string }

// ── handoffs ──────────────────────────────────────────────────────────────────

/** A handoff note: work that one session leaves to another. */
export type Handoff = {
  /** The note's file, and what the tab says of it: its name, or its path in the home folder. */
  path: string
  where: string
  /** Its first heading. */
  title: string
  writtenAt: number
  /** The checkout the work is in, and its branch; a note in the home folder names no branch. */
  folder: string
  branch?: string
  /** Whether it is a file of the repository, deleted once its work is done. */
  isInRepo: boolean
}

/** A plan: a Markdown file of this checkout with boxes to tick. */
export type HandoffPlan = {
  path: string
  /** Its path below the session's root, which is the folder to go on in. */
  where: string
  folder: string
  title: string
  /** Boxes ticked, of all. */
  done: number
  total: number
  /** The first step that isn't ticked. */
  next?: string
  changedAt: number
}

/** The project's notes, newest first; `more` were found and not read, `why` says what could not be. And its plans, the last changed first. */
export type HandoffsBoard = { project: string; list: Handoff[]; more: number; plans: HandoffPlan[]; why?: string }

// ── gate ──────────────────────────────────────────────────────────────────────

/** One call the gate asked about, as the dialogs above the engine's prompt name it. */
export type GateLine = {
  safety: 'safe' | 'production' | 'unknown'
  /** The reason's sentence: "Deploys to Firebase project kiosk-prod (production)". */
  text: string
  /** The target as named: "Firebase project kiosk-prod". */
  target: string
  account?: string
  /** What else it changes: "only hosting", "forced". */
  change?: string
  /** Where the target came from, or what was missing. */
  detail?: string
  /** The command as it runs, secrets masked. */
  command: string
}

/** An ask the gate made, kept by the call's id for the dialog to draw. */
export type GateAsk = {
  id: string
  /** Production, or not known: the cockpit asks before the engine's dialog does. */
  isHard: boolean
  lines: GateLine[]
  /** The person chose to go on at that step. */
  isPassed?: boolean
}

/** The production step on screen: its question, and the call it is for. */
export type GatePending = {
  question: string
  title: string
  line: GateLine
}

/** What the redactor kept from Claude this session, by kind. */
export type GateHidden = { total: number; kinds: Record<string, number> }

// ── services ──────────────────────────────────────────────────────────────────

export type ServiceId = 'apphosting' | 'run' | 'functions' | 'hosting' | 'vercel' | 'actions'

/** How a thing stands, as the provider says it: `other` is a state the cockpit doesn't rank, never a healthy one. */
export type ServiceState = 'building' | 'failed' | 'waiting' | 'healthy' | 'other'

/** One step of a rollout, a build or a CI job, as the provider names it. */
export type ServiceStep = { name: string; state: 'done' | 'running' | 'failed' | 'ahead' | 'skipped' }

/**
 * What "Ask Claude" names: ids and resource names only. A run's title or
 * branch can come from a stranger's pull request, so it is never here.
 */
export type ServiceAsk =
  | { kind: 'actions'; runId: string; repo: string }
  | { kind: 'google'; what: string; name: string; project: string }
  | { kind: 'vercel'; id: string }

/** One thing a provider lists: a backend, a service, a function, a channel, a deployment, a CI run. */
export type ServiceItem = {
  id: string
  name: string
  state: ServiceState
  /** The state in words: the provider's own where it has no word of ours. */
  word: string
  /** A build, a revision, a commit, a version. */
  version?: string
  /** When it started, in ms since the epoch: for a schedule whose run failed, its last attempt; none where nobody says when. */
  at?: number
  /** How long it took, or has taken so far while it runs. */
  durationMs?: number
  isRunning?: boolean
  /** Where it is served: a host; for a CI run, its branch. */
  where?: string
  /** A trigger, a branch, a traffic split: what doesn't age. */
  detail?: string
  /** A scheduled function's next run, in ms since the epoch: drawn as "next in 7h" as it is drawn. */
  nextAt?: number
  /** When a preview channel expires, in ms since the epoch. */
  expiresAt?: number
  /** When it was deployed, where `at` says something else (a schedule's last attempt). */
  deployedAt?: number
  /** Why it failed, as the provider words it. */
  reason?: string
  steps?: ServiceStep[]
  /** An https page about it, on a known host. */
  page?: string
  /** Its own public address, for a health check. */
  healthUrl?: string
  /** Why its address is not checked, where it has one: a function runs when asked. */
  uncheckedWhy?: string
  /** A function's own Cloud Run service, by its resource name: that service is never checked either. */
  runService?: string
  /** It serves production: the live channel, a production deployment, a thing in a production project. */
  isProd?: boolean
  /** A CI run's branch, cleaned, as the band may name it. */
  branch?: string
  /** A CI run of an outside event that failed over a day ago: it keeps its line, and the band is quiet about it. */
  isPast?: boolean
  /**
   * Its log is known to hold only the project's own: a push, a schedule, a
   * build. Anything else can carry a stranger's words (a pull request, and a
   * running service or function, which logs what anyone sent it), and its log
   * is read with a warning.
   */
  isInside?: boolean
  /** What it is or ran for, in words with their article ("a pull request", "a service that takes requests"), when it is not known to come from inside. */
  outsideEvent?: string
  ask?: ServiceAsk
}

export type ServiceSection = {
  id: ServiceId
  title: string
  /** The Google project its requests use. */
  project?: string
  /** Whose account it reads as, where the tool signs in by itself. */
  account?: string
  isReading: boolean
  /** The last good read, in ms since the epoch. */
  readAt?: number
  /** The last read that failed, and why; the last good answer stays. */
  failure?: { why: string; at: number }
  /** Set when the provider says there is nothing of it here, in the provider's terms: "not used here", "no runs yet". */
  unused?: string
  items: ServiceItem[]
  /** What was left unread: a page limit, an answer the cockpit doesn't know. */
  notes: string[]
}

export type ServicesHeader = {
  isReady: boolean
  /** The folder's name; '' until it is known. */
  folder: string
  /** False while no command has recorded its targets: Google is not asked. */
  isRecorded: boolean
  /** The folder the record was written in, when it is another. */
  recordedIn?: string
  gcp?: string
  firebase?: string
  /** The folder uses Firebase, and names no project for it: its sections read the gcloud project. */
  isFirebaseUnknown?: boolean
  account?: string
  /** A service account the record's gcloud impersonates: the reads go as it. */
  impersonating?: string
  /** Why the record's own gcloud gave no project or account. */
  why?: string
  /** gcloud answered before and no longer does: why, and when it last did. What is shown is from then. */
  stale?: { why: string; at: number }
  /** Services the folder shows signs of that Google was not asked about, for the reason above. */
  unasked?: ServiceId[]
}

export type ServicesView = { header: ServicesHeader; sections: ServiceSection[] }

/** A request to a service's own public address: its status and how long it took, or why it gave none. */
export type HealthCheck = { status?: number; ms?: number; at: number; why?: string }

// ── timeline ──────────────────────────────────────────────────────────────────

/** Files changed, and lines added and removed, between two snapshots. */
export type TimelineCounts = { files: number; added: number; removed: number }

/** How a point's turn ended, or that it still runs. */
export type TimelineEnding = 'running' | 'answered' | 'stopped' | 'failed' | 'refused'

/** One snapshot of the files, or why there is none. */
export type TimelineSnap = {
  /** The commit in the cockpit's own store; absent when there is no snapshot. */
  commit?: string
  /** Why there is none, in words ("not ready in 5 s"). */
  why?: string
  /** How many files it left out. */
  leftOut?: number
  /** Nothing had changed since the one before, so this is that one. */
  isSame?: boolean
  at: number
}

/** One point of the timeline: a prompt and its turn, or a restore. */
export type TimelinePoint = {
  id: string
  kind: 'prompt' | 'restore'
  at: number
  /** The prompt's opening words, credentials covered; a restore's, what it restored to. */
  words: string
  /** Who sent the prompt, as far as the engine says. */
  from?: 'you' | 'task' | 'schedule' | 'peer' | 'plugin' | 'other'
  /** The repository's top folder the snapshots are of; absent outside one. */
  root?: string
  endedAt?: number
  ending?: TimelineEnding
  /** The files when the prompt came; a restore's, before it wrote. */
  start: TimelineSnap
  /** The files as the turn left them; a restore's, after it wrote. */
  end?: TimelineSnap
  /** What changed in the turn, start to end. */
  claude?: TimelineCounts
  /** What changed since the point before: the person's, as far as is known. */
  between?: TimelineCounts
  /** Subagents or background commands still ran when the turn ended. */
  hadBackground?: boolean
  /** The prompt row's id, to fork the conversation ahead of it. */
  promptRow?: string
  /** Prompts typed into the turn while it ran. */
  extraPrompts?: number
  /** A restore's target: the point it put files back to, and to which snapshot. */
  restoredTo?: { pointId: string; side: 'start' | 'end'; words: string; at: number }
  /** A restore's outcome: done, some files failed, or cut off before it finished. */
  restoreState?: 'done' | 'partial' | 'cut-off'
  /** The folder the session had moved to when the turn ended: what changed there is not in this point. */
  movedTo?: string
}

/** A file a restore leaves as it is, or could not write, and why. */
export type TimelineSkip = { path: string; why: string }

/** A file a restore would put back, change or remove. */
export type TimelinePlanItem = { path: string; does: 'put back' | 'change' | 'remove' }

/** A file that changed between two snapshots. */
export type TimelineFile = { path: string; status: 'A' | 'D' | 'M' | 'T'; added: number; removed: number; isBinary: boolean }

/** The cockpit's store for the session's repository, as the tab says it. */
export type TimelineStore =
  | { state: 'loading' }
  | { state: 'ready'; root: string; name: string; sizeKB?: number }
  | { state: 'none'; why: string }
  | { state: 'error'; why: string }

/** What the tab has open. */
export type TimelineView = {
  point?: string
  /** Which changes the open point lists: its turn's, or those before it. */
  side?: 'claude' | 'between'
  /** The file whose diff is shown. */
  file?: string
  /** The first file listed, and the first diff line shown. */
  fileFrom?: number
  diffFrom?: number
  /** The first line shown of what a restore would change. */
  planFrom?: number
  /** The first shown of the files a restore leaves alone or could not write. */
  skipFrom?: number
}

/** The files of the open point's changes. `key` names the two snapshots. */
export type TimelineFiles =
  | { key: string; state: 'loading' }
  | { key: string; state: 'ready'; changes: TimelineFile[]; leftOut: [string, string][]; nested: string[] }
  | { key: string; state: 'error'; why: string; /** Nothing failed: there is no list yet, or none to make. */ isNone?: boolean }

/** One file's diff. `key` names the two snapshots and the file. */
export type TimelineDiff =
  | { key: string; state: 'loading' }
  | { key: string; state: 'ready'; lines: string[]; isBinary: boolean; isCut: boolean }
  | { key: string; state: 'error'; why: string }

/** A restore the person asked for: being listed, listed and waiting for the second press, or writing. */
export type TimelinePlan =
  | { pointId: string; side: 'start' | 'end'; state: 'making' }
  | {
      pointId: string
      side: 'start' | 'end'
      state: 'ready'
      target: string
      /** The snapshot of what was there when the list was made. */
      base: string
      items: TimelinePlanItem[]
      skipped: TimelineSkip[]
      /** The files changed after the first list, so this one was made again. */
      isRemade?: boolean
    }
  | { pointId: string; side: 'start' | 'end'; state: 'writing'; done: number; total: number }

/** What the tab last has to say: a restore's or a fork's outcome, or why one could not go ahead. */
export type TimelineNote = {
  tone: 'done' | 'error' | 'waiting'
  text: string
  /** Files the restore could not write, or left as they were. */
  failed?: TimelineSkip[]
  skipped?: TimelineSkip[]
  /** The point a finished restore went to, to offer a fork from it too. */
  forkFrom?: string
  /** The restore's own point, to undo it. */
  undo?: string
}

/**
 * A restore that a reload or a killed session cut off, found at the next start.
 * `isLive`: not cut off, but another session's, writing in this folder now.
 * `elsewhere`: cut off in another work tree of the repository (its folder, or
 * '' when the mark names none): told, and never restored from here.
 */
export type TimelineCutOff = { at: number; sid: string; before: string; words: string; isThisSession: boolean; isLive?: boolean; elsewhere?: string }

// ── stack ─────────────────────────────────────────────────────────────────────

/** The kinds of thing the Stack tab lists, one section each, in this order. */
export type StackKind = 'plugins' | 'servers' | 'skills' | 'agents' | 'commands' | 'hooks' | 'memory' | 'styles' | 'settings'

/**
 * How a thing stands: in force, passed over for another of its name, set off,
 * failed, waiting on a sign-in, still connecting, or not to be told.
 */
export type StackState = 'active' | 'shadowed' | 'off' | 'failed' | 'auth' | 'pending' | 'unknown'

/** One thing that is live (or passed over) here, cleaned and masked for drawing. */
export type StackItem = {
  /** Unique within a snapshot: kind, scope and name. */
  id: string
  kind: StackKind
  name: string
  state: StackState
  /** The words that go with a state other than active ("shadowed by project"). */
  stateText?: string
  /** managed, flag, local, project, user, plugin, built in, and the engine's other words. */
  scope: string
  /** The plugin that brings it, where one does and is known. */
  plugin?: string
  /** One line: what it is, or what it holds. */
  detail: string
  /** Its cost in context tokens, where the engine counts it. */
  tokens?: number
  /** Lines shown once it is pressed: where it's defined, what it shadows, its description. */
  more: string[]
  /** The engine's own rows (the permission mode, the rules) stand first in their section, in this order, and are never folded into "more". */
  pin?: number
}

/** A section's own word: a whole kind that could not be read, or what its list leaves out. */
export type StackNote = { kind: StackKind; text: string; isProblem: boolean }

export type StackSnapshot = {
  /** When it was read, in `$.clock.now()`'s milliseconds. */
  at: number
  items: StackItem[]
  notes: StackNote[]
}

export type StackFilter = 'all' | 'active' | 'problems'

/** The last read that failed as a whole, and why: kept until a read works. */
export type StackFault = { at: number; why: string }

/** What the person chose in the tab: the filter, the open row, folded and expanded sections. */
export type StackView = { filter: StackFilter; open: string | null; folded: StackKind[]; expanded: StackKind[] }

/** What a plugin brought as it loaded, as the engine read it off its folder (`plugin.register`). */
export type StackPlugin = {
  name: string
  root: string
  provenance: string
  version?: string
  skills: string[]
  commands: string[]
  agents: string[]
  styles: string[]
  /** Its settings hooks: the event with its matcher, and what each runs, masked. */
  hooks: { name: string; detail: string }[]
  /** Its hooks modules, by path under its folder. */
  modules: string[]
  /** Its MCP servers: the name, and what it runs or dials, masked. */
  servers: { name: string; target: string }[]
  /** How many of each it brought, where a list above keeps fewer. */
  counts?: { skills: number; commands: number; agents: number; styles: number; hooks: number; modules: number; servers: number }
}

// ── cache ─────────────────────────────────────────────────────────────────────

/** One request of the main conversation, as `turn.step`'s result reported its usage. */
export type CacheRequest = {
  /** Unique: the turn's id and the step's place in it. */
  id: string
  /** The turn's number in the cockpit's count, from 1. */
  turn: number
  /** The step's place in its turn, from 0, as `turn.step` gave it. */
  step: number
  at: number
  model: string
  /** Input tokens read from the cache. */
  read: number
  /** Input tokens written to it. */
  written: number
  /** Input tokens neither read nor written: new. */
  fresh: number
  output: number
  /** Read well under half of what the request before had cached, and wrote it again. */
  isMiss: boolean
  /** The first request the cockpit heard: nothing before it to have lost, so never a miss. */
  isFirst: boolean
  /** The engine's likely causes of its latest miss, in its own words, as read after this request. */
  causes?: string[]
  /** The causes were the same before this request: they may be an earlier miss's. */
  isCauseOld?: boolean
  /**
   * Why it has no figures: the caller left before it answered, it failed
   * beneath, its response carried no usage, or its counts were no counts.
   * Its numbers are 0 and count for nothing.
   */
  note?: 'stopped' | 'failed' | 'no usage' | 'unreadable'
}

/** Every main request the cockpit has heard that reported usage, summed; the record itself keeps only the latest. */
export type CacheTotals = {
  requests: number
  turns: number
  read: number
  written: number
  fresh: number
  output: number
  /** When the first was heard. */
  since: number
  /** The last turn's id, to count turns. */
  lastTurnId: string
  /** Requests made by subagents, which keep caches of their own and are left out. */
  subagentRequests: number
  /** Main requests that reported no usage (stopped, failed, none in the response, unreadable): counted, and in no sum. */
  unreported: number
}

/** The requests the record keeps, newest last, and the totals of every one heard. */
export type CacheRecord = {
  requests: CacheRequest[]
  totals: CacheTotals | null
  /** The engine's latest miss causes as read after the last request, to tell its next word from this one. */
  causesKey?: string
}

/** The engine's last measure of the session, from `session.measure` or `$.session.usage()`. */
export type CacheMeasure = {
  at: number
  context: { tokens?: number; window: number; percent?: number }
  rateLimits: { kind: string; percentUsed: number; resetsAt?: string }[]
  cost?: { usd: number; hasUnknownPrice?: boolean }
  promptCache?: { isWarm: boolean; expiresAt?: number; ttl: '5m' | '1h'; lastMissCauses?: string[]; recacheTokens?: number }
}

/** The last read of the session's usage that failed, and why: kept until a measure comes in. */
export type CacheFault = { at: number; why: string }

/** Where auto-compaction starts, from the context breakdown; read while the tab is shown. */
export type CacheCompaction = {
  at: number
  /** Whether auto-compaction is on; undefined when the engine gave no breakdown to say. */
  isEnabled?: boolean
  threshold?: number
}

// ── session ───────────────────────────────────────────────────────────────────

/** What a turn did, its subagents' work while it ran included. */
export type SessionTally = {
  requests: number
  calls: number
  edits: number
  /** The files edited, as the tools named them. */
  files: string[]
  agents: number
  consults: number
  errors: number
  refused: number
}

/** A turn of the main conversation: running, or the last one that ended. */
export type SessionTurn = {
  id: string
  startedAt: number
  endedAt?: number
  durationMs?: number
  reason?: string
  /** What the session had cost as it started, and once it ended. Absent when that wasn't read. */
  costFrom?: number
  costTo?: number
  /** A model whose price isn't known is in the cost. */
  isRough?: boolean
  tally: SessionTally
}

/** One permission check on a call: the verdict, who gave it, and how the call ended. */
export type SessionCheck = {
  id: string
  at: number
  /** The agent whose call it was, '' for Claude's own. */
  by: string
  /** The call in a few words, credentials covered. */
  what: string
  decision: 'allow' | 'ask' | 'deny'
  /** The rule, the plugin or the reason that decided. */
  why?: string
  /** Who settled an ask, when that is known. `the app`: the program that runs the session, through its own dialog or none. */
  who?: 'you' | 'the app' | 'auto mode'
  /** Who can be asked about the call; absent where nobody can. */
  approver?: 'host' | 'person'
  /** Absent while the call hasn't ended. */
  outcome?: 'ran' | 'failed' | 'refused'
}

export type SessionEntry = {
  id: number
  at: number
  kind: 'prompt' | 'agent' | 'advisor' | 'edit' | 'error' | 'refused' | 'question' | 'compact' | 'turn'
  text: string
  by: string
  /** How many times in a row. */
  times: number
}

/** The advisor's consults, and the advisor agents at work now, by id with their start. */
export type SessionConsults = {
  count: number
  ms: number
  /** Consults whose end wasn't told, so not in `ms`. */
  untimed: number
  lastAt?: number
  lastMs?: number
  running: Record<string, number>
}

export type SessionRecord = {
  /** Of the main conversation's last request; absent before the first. */
  model?: string
  effort?: string
  /** The permission mode, as the last prompt or call told it. */
  mode?: string
  /** What the session waits on the person for, while it does. */
  waitingFor?: string
  turns: number
  turn?: SessionTurn
  last?: SessionTurn
  checks: SessionCheck[]
  /** `allowed` at once. Of those `asked` about: let through by the person, and by auto mode, where that is known. */
  counts: { allowed: number; asked: number; refused: number; byYou: number; byMode: number }
  log: SessionEntry[]
  lastEntry: number
  consults: SessionConsults
  /** Calls running now: their ids, each with its agent's id, '' for Claude's own. */
  calls: Record<string, string>
  /** Agents at work now. */
  agents: string[]
}

/** A question Claude left with the person. Nobody can tell whether it was answered: `isOlder` says they have written since. */
export type SessionQuestion = { id: string; at: number; text: string; from: 'answer' | 'dialog'; isOlder: boolean }

export type SessionMeasure = {
  at: number
  percent?: number
  window: number
  limits: { kind: string; percentUsed: number; resetsAt?: string }[]
  usd?: number
  isRough?: boolean
}

/** What the person unfolded in the tab, and what the last press said. */
export type SessionView = { showsAllChecks: boolean; showsAllLog: boolean; note: string }

// ── keys ──────────────────────────────────────────────────────────────────────

declare module 'claude-code' {
  interface PluginState {
    cockpit: {
      // shared: the animation clock (hooks/shared/motion.ts)
      frame: number
      isWorking: boolean
      // shared: written back unchanged to learn whether a drawing is over (hooks/shared/after.ts)
      probe: number
      // shared: whether the terminal draws pictures, null until it is known (hooks/shared/pictures.tsx)
      picturesDrawn: PicturesDrawn | null
      // shared: the sidebar (hooks/shared/tabs.ts)
      /** The tab it holds, open or not. */
      sidebarTab: Tab
      /** Whether it can be seen, as last noted. */
      isSidebarShown: boolean

      // home
      /** Whether the sidebar opened by itself in this session. */
      homeHasOpened: boolean

      // band
      bars: Shaped<Bar[]>
      agents: AgentStrip[]
      /** Why the last read of the agents failed, '' when it didn't: the rows shown are the last read. */
      bandAgentsWhy: string
      targets: Shaped<Targets>
      usage: Usage | null
      lastTest: Shaped<LastTest | null>
      isHidden: boolean
      /** The person's choice for the agent rows, null until they make one. */
      bandAgentsOpen: boolean | null
      /** The bars whose list of steps is open. */
      bandSteps: string[]
      /** A second's tick while anything live is shown, so times move with effects off. */
      bandTick: number
      /** Tasks whose bar the person closed: their later updates bring no bar back. */
      bandClosed: string[]

      // files: `files…`
      filesRoot: FilesRoot | null
      filesStatus: FilesStatus | null
      filesListings: Record<string, FilesListing>
      filesFolds: FilesFolds
      filesActivity: FilesActivity[]
      filesView: FilesView
      filesPreview: FilesPreview | null
      filesNote: FilesNote | null
      filesLoad: FilesLoad
      filesNow: number

      // view: `view…`
      viewMode: ViewMode | null
      viewPlan: ViewPlan | null
      viewAnswer: ViewAnswer | null
      viewFile: ViewFile | null
      viewPictures: Record<string, ViewPicture>
      viewSources: string[]
      viewAllSources: boolean
      viewOpenedPlan: string
      viewClosedPlan: string
      viewFitWidth: boolean
      /** The chat's pictures pressed: each shows its source. */
      viewChatSources: string[]
      /** What Claude was told about pictures as the session's first prompt went out, '' for nothing: it stays the same, or the prompt's cache would break. */
      viewChatTold: string | null
      /** What the tools here can draw in the chat, for the home page to say; null until they were asked after. */
      viewChatDraws: { math: boolean; scenes: boolean } | null

      // agents tab: `agentsTab…`
      agentsTabRecord: Shaped<AgentsTabRecord>
      /** What the person chose for a card, by agent id: true folded, false open. */
      agentsTabChoices: Record<string, boolean>
      agentsTabView: 'cards' | 'timeline'
      agentsTabIsRunningOnly: boolean
      /** Counts the seconds while the tab is shown and something runs. */
      agentsTabTick: number
      agentsTabNote: AgentsTabNote | null

      // handoffs: `handoffs…`
      handoffsBoard: Shaped<HandoffsBoard | null>
      /** The note whose text shows under its row. */
      handoffsText: { path: string; text: string } | null
      /** When a session was started for a note, by the note's path; from this session alone. */
      handoffsStarted: Readonly<Record<string, number>>
      /** What came of the last press, under the note's row. */
      handoffsSaid: { path: string; text: string } | null
      handoffsShowsOlder: boolean

      // gate: `gate…`
      gateAsks: GateAsk[]
      gatePending: GatePending[]
      gateHidden: GateHidden

      // services: `services…`
      servicesView: Shaped<ServicesView>
      servicesHealth: Record<string, HealthCheck>
      servicesOpen: string[]
      servicesBandTick: number
      servicesTick: number

      // timeline: `timeline…`
      timelineStore: TimelineStore
      timelineSession: string
      timelinePoints: TimelinePoint[]
      timelineView: TimelineView
      timelineFiles: TimelineFiles | null
      timelineDiff: TimelineDiff | null
      timelinePlan: TimelinePlan | null
      timelineNote: TimelineNote | null
      timelineCutOff: TimelineCutOff | null
      timelineShells: string[]
      timelineCompactedAt: number

      // stack: `stack…`
      stackSnapshot: Shaped<StackSnapshot | null>
      stackView: Shaped<StackView>
      stackPlugins: Shaped<StackPlugin[]>
      stackIsReading: boolean
      stackFault: StackFault | null

      // cache: `cache…`
      cacheRecord: Shaped<CacheRecord>
      cacheMeasure: Shaped<CacheMeasure | null>
      cacheCompaction: Shaped<CacheCompaction | null>
      cacheFault: CacheFault | null
      cacheOpen: string | null
      cacheShowsAll: boolean
      cacheTick: number
      cacheBandTick: number

      // session: `session…`
      sessionRecord: Shaped<SessionRecord>
      sessionMeasure: Shaped<SessionMeasure | null>
      sessionQuestions: Shaped<SessionQuestion[]>
      sessionView: Shaped<SessionView>
    }
  }
}
