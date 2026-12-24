import hljs from 'highlight.js/lib/common'
import MarkdownIt from 'markdown-it'

// Colouring more than this freezes the page for a moment; it's shown plain instead.
const MAX_COLOURED = 300_000
export const MAX_ROWS = 1000

const LANGUAGES = {
  vue: 'xml', svelte: 'xml', xaml: 'xml', csproj: 'xml', vbproj: 'xml', props: 'xml', targets: 'xml', resx: 'xml', config: 'xml', htm: 'xml',
  mjs: 'js', cjs: 'js', mts: 'ts', cts: 'ts', conf: 'ini', env: 'ini', cfg: 'ini', properties: 'ini', editorconfig: 'ini',
  ps1: 'shell', bat: 'shell', cmd: 'shell', fish: 'bash', cshtml: 'xml', mcmeta: 'json', jsonc: 'json', webmanifest: 'json',
}

const escape = (s) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c])

function colour(text, name) {
  const language = LANGUAGES[name] || name
  if (text.length > MAX_COLOURED || !hljs.getLanguage(language)) return escape(text)
  return hljs.highlight(text, { language, ignoreIllegals: true }).value
}

// Raw HTML in the file stays text (html: false), and links can't run scripts.
const markdown = new MarkdownIt({ html: false, linkify: true, highlight: (code, lang) => colour(code, lang.toLowerCase()) })
const link = markdown.renderer.rules.link_open || ((tokens, i, options, _env, self) => self.renderToken(tokens, i, options))
markdown.renderer.rules.link_open = (tokens, i, ...rest) => {
  tokens[i].attrSet('target', '_blank')
  tokens[i].attrSet('rel', 'noopener noreferrer')
  return link(tokens, i, ...rest)
}

export function parseCsv(text, limit = MAX_ROWS) {
  const first = text.slice(0, (text.indexOf('\n') + 1 || text.length + 1) - 1)
  const separator = [';', '\t', ','].reduce((best, s) => (first.split(s).length > first.split(best).length ? s : best), ',')
  const rows = [[]]
  let cell = ''
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quoted) {
      if (c !== '"') cell += c
      else if (text[i + 1] === '"') { cell += '"'; i++ } else quoted = false
    } else if (c === '"' && !cell) quoted = true
    else if (c === separator) { rows.at(-1).push(cell); cell = '' } else if (c === '\n') {
      rows.at(-1).push(cell.replace(/\r$/, ''))
      cell = ''
      if (rows.length > limit) return { rows: rows.slice(0, limit), cut: true }
      rows.push([])
    } else cell += c
  }
  if (cell || rows.at(-1).length) rows.at(-1).push(cell)
  else rows.pop()
  return { rows, cut: false }
}

export function render(text, ext) {
  if (ext === 'md' || ext === 'markdown') return { kind: 'markdown', html: markdown.render(text) }
  if (ext === 'csv' || ext === 'tsv') return { kind: 'table', ...parseCsv(text) }
  return { kind: 'code', html: colour(text, ext) }
}
