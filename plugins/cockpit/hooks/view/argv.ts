// The command lines the tab runs, in one place: typeset.ts runs them, the
// tests check them, and they were tried for real as written here. Each is an
// argv, never a shell line; a path from outside comes after `--`, or is the
// fixed name of a file the mod wrote itself.

/** Folders made for the mod's own pictures: closed to everyone else. */
export const mkdirArgv = (...dirs: string[]) => ['mkdir', '-p', '-m', '700', '--', ...dirs]
// `--` before the mode: a Mac's chmod reads no `--` after it, says "--: No such file or directory" and fails.
export const chmodArgv = (...dirs: string[]) => ['chmod', '--', '700', ...dirs]
export const workDirArgv = (dir: string) => ['mkdir', '-m', '700', '--', dir]

/**
 * latex on the mod's own `f.tex`, in an empty folder: no shell escape, stop
 * at the first error, ask nothing.
 */
export const latexArgv = () => ['latex', '-no-shell-escape', '-halt-on-error', '-interaction=nonstopmode', 'f.tex']

/**
 * `openout_any=p`: TeX writes no file outside its folder, nor a hidden one.
 * `openin_any=p` is asked for too, but it is no lock: TeX Live 2026 read a
 * file outside the folder with it set. What keeps latex from reading is
 * math.ts's list of allowed commands, checked on exactly the text latex gets
 * (`finalMath`); no command that reads a file is on it. That is enough here,
 * since a picture is drawn for the person alone and goes nowhere.
 *
 * The `MKTEX…` zeros: a font nobody knows would otherwise start METAFONT to
 * build it, `-no-shell-escape` or not. No font command is on the list, and
 * this is the lock behind that door.
 */
export const TEX_ENV: Readonly<Record<string, string>> = { openin_any: 'p', openout_any: 'p', shell_escape: 'f', MKTEXTFM: '0', MKTEXMF: '0', MKTEXPK: '0', MKTEXTEX: '0' }

/** dvipng without ghostscript: one PNG per formula, cropped to its ink, see-through around it. */
export const dvipngArgv = (dpi: number) => ['dvipng', '--nogs', '-q', '-T', 'tight', '-D', String(dpi), '-bg', 'Transparent', '-z', '9', '-o', 'p%d.png', 'f.dvi']

/**
 * typst on the mod's own `d.typ`, rooted in its folder, with an empty folder
 * for packages so none is read or fetched. The machine's fonts are left out
 * unless the text needs them (CJK, say): the built-in faces are quicker.
 */
export function typstArgv(dir: string, ppi: number, inputs: readonly string[] = [], hasWideText = false): string[] {
  const none = `${dir}/no-packages`
  return [
    'typst',
    'compile',
    '--root',
    dir,
    '--package-path',
    none,
    '--package-cache-path',
    none,
    ...(hasWideText ? [] : ['--ignore-system-fonts']),
    ...inputs.flatMap(i => ['--input', i]),
    '--format',
    'png',
    '--ppi',
    String(ppi),
    'd.typ',
    'd.png',
  ]
}

/** One page of a PDF as `<out>.png`, at exactly the pixels given: both sides bounded, whatever the page's shape. */
export const pdftoppmArgv = (path: string, page: number, width: number, height: number, out: string) => [
  'pdftoppm',
  '-f',
  String(page),
  '-l',
  String(page),
  '-png',
  '-singlefile',
  '-scale-to-x',
  String(width),
  '-scale-to-y',
  String(height),
  '--',
  path,
  out,
]

export const pdfinfoArgv = (path: string) => ['pdfinfo', '--', path]

/** pdfinfo on one page: its own size, since a PDF's pages can differ. */
export const pdfinfoPageArgv = (path: string, page: number) => ['pdfinfo', '-f', String(page), '-l', String(page), '--', path]

/** How to ask a program whether it is there: poppler's tools take `-v`. */
export const versionArgv = (tool: string) => [tool, tool === 'pdftoppm' || tool === 'pdfinfo' ? '-v' : '--version']

/**
 * The one typst program not made from a scene: a picture at its own size but
 * never past 1600 pixels a side, an SVG drawn up to that size since it has no
 * pixels of its own. The picture is copied in beside it under a fixed name.
 */
export const CONVERT_TYP = `#set page(width: auto, height: auto, margin: 0pt, fill: none)
#context {
  let img = image(sys.inputs.src)
  let s = measure(img)
  let k = calc.min(if sys.inputs.grow == "1" { 100.0 } else { 1.0 }, 1600pt / s.width, 1600pt / s.height)
  image(sys.inputs.src, width: s.width * k)
}
`
