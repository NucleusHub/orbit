export function getFileTypeInfo(mimeType = '') {
  if (mimeType.startsWith('image/'))
    return { label: 'Image', color: 'text-emerald-500', bg: 'bg-emerald-500/10 dark:bg-emerald-500/15', icon: 'M2.25 15.75l5.159-5.159a2.25 2.25 0 0 1 3.182 0l5.159 5.159m-1.5-1.5 1.409-1.409a2.25 2.25 0 0 1 3.182 0l2.909 2.909m-18 3.75h16.5a1.5 1.5 0 0 0 1.5-1.5V6a1.5 1.5 0 0 0-1.5-1.5H3.75A1.5 1.5 0 0 0 2.25 6v12a1.5 1.5 0 0 0 1.5 1.5zm10.5-11.25h.008v.008h-.008V8.25zm.375 0a.375.375 0 1 1-.75 0 .375.375 0 0 1 .75 0z' }
  if (mimeType.startsWith('video/'))
    return { label: 'Video', color: 'text-violet-500', bg: 'bg-violet-500/10 dark:bg-violet-500/15', icon: 'M3.375 19.5h17.25m-17.25 0a1.125 1.125 0 0 1-1.125-1.125M3.375 19.5h7.5c.621 0 1.125-.504 1.125-1.125m-9.75 0V5.625m0 12.75v-1.5c0-.621.504-1.125 1.125-1.125m18.375 2.625V5.625m0 12.75c0 .621-.504 1.125-1.125 1.125m1.125-1.125v-1.5c0-.621-.504-1.125-1.125-1.125m0 3.75h-7.5A1.125 1.125 0 0 1 12 18.375m9.75-12.75c0-.621-.504-1.125-1.125-1.125H3.375c-.621 0-1.125.504-1.125 1.125m19.5 0v1.5c0 .621-.504 1.125-1.125 1.125M2.25 5.625v1.5c0 .621.504 1.125 1.125 1.125m0 0h17.25m-17.25 0c-.621 0-1.125.504-1.125 1.125v1.5c0 .621.504 1.125 1.125 1.125m17.25-3.75h.008v.008h-.008V8.25zm.375 0a.375.375 0 1 1-.75 0 .375.375 0 0 1 .75 0zm-17.25 7.5h.008v.008h-.008V15.75zm.375 0a.375.375 0 1 1-.75 0 .375.375 0 0 1 .75 0z' }
  if (mimeType.startsWith('audio/'))
    return { label: 'Audio', color: 'text-pink-500', bg: 'bg-pink-500/10 dark:bg-pink-500/15', icon: 'M9 9l10.5-3m0 6.553v3.75a2.25 2.25 0 0 1-1.632 2.163l-1.32.377a1.803 1.803 0 1 1-.99-3.467l2.31-.66a2.25 2.25 0 0 0 1.632-2.163zm0 0V2.25L9 5.25v10.303m0 0v3.75a2.25 2.25 0 0 1-1.632 2.163l-1.32.377a1.803 1.803 0 0 1-.99-3.467l2.31-.66A2.25 2.25 0 0 0 9 15.553z' }
  if (mimeType === 'application/pdf')
    return { label: 'PDF', color: 'text-red-500', bg: 'bg-red-500/10 dark:bg-red-500/15', icon: 'M19.5 14.25v-2.625a3.375 3.375 0 0 0-3.375-3.375h-1.5A1.125 1.125 0 0 1 13.5 7.125v-1.5a3.375 3.375 0 0 0-3.375-3.375H8.25m0 12.75h7.5m-7.5 3H12M10.5 2.25H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 0 0-9-9z' }
  if (mimeType.includes('zip') || mimeType.includes('tar') || mimeType.includes('rar') || mimeType.includes('7z'))
    return { label: 'Archive', color: 'text-amber-500', bg: 'bg-amber-500/10 dark:bg-amber-500/15', icon: 'M20.25 7.5l-.625 10.632a2.25 2.25 0 0 1-2.247 2.118H6.622a2.25 2.25 0 0 1-2.247-2.118L3.75 7.5M10 11.25h4M3.375 7.5h17.25c.621 0 1.125-.504 1.125-1.125v-1.5c0-.621-.504-1.125-1.125-1.125H3.375c-.621 0-1.125.504-1.125 1.125v1.5c0 .621.504 1.125 1.125 1.125z' }
  if (mimeType.includes('javascript') || mimeType.includes('json') || mimeType.includes('html') || mimeType.includes('css') || (mimeType.includes('xml') && !mimeType.includes('officedocument')) || mimeType.includes('typescript'))
    return { label: 'Code', color: 'text-sky-500', bg: 'bg-sky-500/10 dark:bg-sky-500/15', icon: 'M17.25 6.75 22.5 12l-5.25 5.25m-10.5 0L1.5 12l5.25-5.25m7.5-3-4.5 16.5' }
  if (mimeType.startsWith('text/'))
    return { label: 'Text', color: 'text-slate-500', bg: 'bg-slate-500/10 dark:bg-slate-500/15', icon: 'M19.5 14.25v-2.625a3.375 3.375 0 0 0-3.375-3.375h-1.5A1.125 1.125 0 0 1 13.5 7.125v-1.5a3.375 3.375 0 0 0-3.375-3.375H8.25m0 12.75h7.5m-7.5 3H12M10.5 2.25H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 0 0-9-9z' }
  return { label: 'File', color: 'text-slate-400', bg: 'bg-slate-400/10 dark:bg-slate-400/15', icon: 'M19.5 14.25v-2.625a3.375 3.375 0 0 0-3.375-3.375h-1.5A1.125 1.125 0 0 1 13.5 7.125v-1.5a3.375 3.375 0 0 0-3.375-3.375H8.25m2.25 0H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 0 0-9-9z' }
}

// Text whatever type the browser gave it on upload (.ts, for one, arrives as a video).
const TEXT_EXT = new Set(`txt md markdown csv tsv log ini cfg conf config env properties editorconfig gitignore gitattributes dockerignore
  json jsonc json5 mcmeta webmanifest map yml yaml toml xml xaml resx csproj vbproj props targets sln plist html htm css scss sass less
  js mjs cjs jsx ts mts cts tsx vue svelte cs cshtml vb java kt kts gradle groovy scala c h cpp hpp cc cxx m mm swift go rs py rb php pl lua r dart
  sh bash zsh fish bat cmd ps1 sql graphql proto diff patch srt vtt sub ass mcfunction tex bib reg url nfo`.split(/\s+/))
const TEXT_NAME = new Set(['dockerfile', 'makefile', 'license', 'readme', 'changelog', 'procfile', 'gemfile'])

export function textExtension(filename = '') {
  const name = filename.toLowerCase()
  const ext = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1) : name
  return TEXT_EXT.has(ext) || (TEXT_NAME.has(ext) && !name.includes('.')) ? ext : null
}

// The server's version of a file the browser can't show, behind the same token or path as the file.
export const previewUrl = (file) => file.url.replace(/\/raw(?=\?|$)/, '/preview')

const IMAGE_NEEDS_CONVERT = new Set(['image/heic', 'image/heif', 'image/tiff'])

export function canConvertMedia(file) {
  if (!file || file.onDrive) return false
  if (file.transcodeStatus === 'done' || file.transcodeStatus === 'pending' || file.transcodeStatus === 'processing') return false
  const mime = file.mimeType || ''
  return mime.startsWith('video/') || IMAGE_NEEDS_CONVERT.has(mime)
}

/// Plain .txt files the web can rewrite. A save makes a new file id, so protected and shared files are left out.
export function isEditableTextFile(file) {
  return !!file && !file.onDrive && file.canEdit !== false && !file.protected && !file.shared && /\.txt$/i.test(file.filename || '')
}

export function formatEta(sec) {
  if (sec == null || !Number.isFinite(sec) || sec < 0) return ''
  if (sec < 60) return `${Math.max(1, Math.round(sec))}s`
  const m = Math.floor(sec / 60)
  const s = Math.round(sec % 60)
  return s ? `${m}m ${s}s` : `${m}m`
}

export function formatSize(bytes) {
  if (bytes === 0) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

export function formatRelativeDate(dateStr) {
  const date = new Date(dateStr)
  const now = new Date()
  const diff = now - date
  const mins = Math.floor(diff / 60000)
  const hours = Math.floor(diff / 3600000)
  const days = Math.floor(diff / 86400000)
  if (mins < 1) return 'Just now'
  if (mins < 60) return `${mins}m ago`
  if (hours < 24) return `${hours}h ago`
  if (days < 7) return `${days}d ago`
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}
