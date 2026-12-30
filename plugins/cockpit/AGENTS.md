# cockpit

A Claude Code plugin (a "mod") that shows what a session is really doing: a band
above the prompt, and a sidebar with a home page and tabs. `SPEC.md` is the
design; its principles, layout and stages are the plan. The rules for the whole
repository are in the `AGENTS.md` at its root. Paths and commands here start
from this folder.

## Rules

- **Truth:** every value comes from an engine event, a provider's API or the
  session record. When something can't be known, the cockpit says so; it never
  guesses.
- **Read-only toward the world:** the cockpit shows and asks. It never deploys,
  approves or changes anything outside Claude Code.
- **Terminals:** Ghostty first, tmux second.

## Layout

| Path | What it holds |
| --- | --- |
| `hooks/register.tsx` | One import and one call per area, nothing else |
| `hooks/<area>/` | One area: `band`, `session`, `files`, `view`, `agents`, `handoffs`, `gate`, `services`, `timeline`, `stack`, `cache`, and `home`, the sidebar that holds the tabs |
| `hooks/env/` | The SessionStart script that gives commands their folder's mise environment and writes the session record |
| `hooks/model.ts` | Pure logic the band and others share: no `$` |
| `hooks/shared/` | Commands and files, which tab shows, work after a drawing, whether the terminal draws pictures, icons, the animation clock, sounds, glyphs and colors, credential shapes, the names of files that hold secrets |
| `skills/<name>/` | One skill each: `SKILL.md`, and its scripts in `scripts/` |
| `docs/` | `details.md`, what the README leaves out, and the README's pictures |
| `types/index.d.ts` | The state contract, with a section per area |
| `.claude-plugin/plugin.json` | The manifest and `/config` settings |
| `tests/` | One set of files per area, plus `kit.ts`, what they share |

A change to an area stays in its own folder and tests, its own section of the
state contract, and its own settings.

## What the engine refuses

The engine reads a mod's source before it runs it, and one mistake refuses the
whole mod, every area with it.

- **Give every hook a matcher,** `{}` if nothing else:
  `on('tool.call', {}, hook)`. Two hooks on one event with no matcher refuse the
  mod, so two areas that each pass alone would fail together.
- **Pass `$` across an import only to a `function` declaration.** An arrow
  constant that takes `$` is refused, and so is `$` stored or put in an object.
- **Read and write state through an atom made in the same file.** To share a
  value, export a function that reads it (`readMotion` in `hooks/shared/`).
- **A function that takes `on` returns nothing** that its caller uses.
- **Name an environment variable in the call itself:** `$.env.get('HOME')`. A
  name held in a constant is refused.
- **A command name can be refused, with a throw.** Built-ins hold `/agents`,
  `/usage`, `/context` and `/rewind`, and another plugin may hold any other.
  End every `$.command.register(…)` with `.catch(() => undefined)`, or a taken
  name stops the rest of `session.start`.

Three more things it does without a word, or with one in the debug log alone:

- **A drawing may not write,** nor may what it starts, until the drawing is
  answered, and a newer drawing cuts off what an older one had under way. Start
  work from a drawing with `afterDrawing($, work)`, never with a timer of 0 ms:
  on a busy machine that one fires too early.
- **The mod's own hooks don't hear what the mod itself does:** a pane it opens or
  closes, a scroll, a state it writes. A tab that reads afresh when it comes into
  view compares `visits()` with the count at its last drawing.
- **`$.state` starts over with another conversation:** a `/clear`, a resume, a
  branch, or a load of our own. What a module holds stays, and a reload does it
  the other way round. Read what must come along before the change, as
  `holdForSwap` does, and test it with `forgetful` from `tests/kit.ts`.

## Working here

- The sidebar is one pane, and `hooks/home/` draws it. An area draws its tab at
  its own address, `TABS[tab].id`, as if it had a pane to itself, and says in a
  glance (`hooks/shared/glance.ts`) what the home page's line should say.
- Draw a row to press as a plain Button with its content as children, in a column
  Box: the sidebar makes it a card. It hides key hints while the prompt has the
  keyboard, so give a button its `hotkey` and say no more about it. Mark the
  button the focus ring starts at with `autoFocus`, if it isn't the first row.
- Name a command `cockpit-<what>`, so that typing `/cockpit` lists it. The short
  name is an alias.
- Draw with theme color keys, never raw colors, and take a state's glyph and
  color from `hooks/shared/look.ts`.
- Draw a picture only where `readDrawn($)` says that the terminal can. Its file is
  named by its source, its ink and its size: when you change how something is
  drawn, raise the number at the start of its key in `hooks/view/layout.ts`
  (`s3-…`), or people keep the old picture.
- Move only while Claude works: read `readMotion($)` as you draw, and start no
  timer to animate.
- Never poll for a tab that is hidden: ask `isTabShown($, tab)` first.
- Cover credentials in text from tools, files and providers, then clean it:
  `plain(mask(text))`. Cleaned first, a key with a color code inside falls into
  two halves that no shape fits.
- Start programs with `ask()` or `askJson()` from `hooks/shared/engine.ts`, and
  git with `GIT_ENV` too: English words, no lock taken, nothing fetched.
- Test speed by the best of several runs, or by how the time grows. One slow run
  on a busy machine proves nothing.

## Types

Type-check before you push. An interactive session started with
`claude --plugin-dir .` lays this build's types in `.claude-plugin/types/`, and
then `tsc -p .` works. The `plugin-authoring` skill writes the same types to a
folder of its own.
