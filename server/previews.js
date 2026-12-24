import path from 'node:path'
import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readdir, rename, rm, stat, utimes, writeFile, chown, chmod, copyFile, open } from 'node:fs/promises'
import sharp from 'sharp'
import { convertToJpeg } from './utils/image.js'
import { contentHeaders } from './utils/contentHeaders.js'

// Files the browser can't show, turned into something it can. The results live only in this cache, which nothing
// lists or serves except the two /preview routes, and those check access like the file itself.
export const config = {
  dir: '/previews',
  work: '/tmp/orbit-previews',
  maxBytes: 2 * 1024 ** 3,
  maxAgeMs: 30 * 24 * 60 * 60 * 1000,
  maxSource: 1024 ** 3,
  timeoutMs: 90_000, // Cloudflare gives up on a request after 100 s.
}

const SHEETS = ['.xls', '.xlsx', '.xlsm', '.xlsb', '.ods']
const OFFICE = [...SHEETS, '.doc', '.docx', '.docm', '.dot', '.dotx', '.odt', '.rtf', '.ppt', '.pptx', '.pptm', '.pps', '.ppsx', '.ppsm', '.pot', '.potx', '.odp']
const RAW = ['.nef', '.nrw', '.cr2', '.cr3', '.arw', '.dng', '.orf', '.rw2', '.raf', '.pef', '.srw']
const PHOTO = ['.heic', '.heif', '.tif', '.tiff']
const PAINT = ['.psd', '.tga']
const ARCHIVE = ['.zip', '.jar', '.7z', '.rar', '.tar', '.tgz', '.gz', '.tbz2', '.bz2', '.txz', '.xz', '.cab', '.iso']

const MAKERS = new Map([
  ...OFFICE.map((ext) => [ext, { kind: 'pdf', make: officeToPdf }]),
  ['.ai', { kind: 'pdf', make: illustratorToPdf }],
  ...RAW.map((ext) => [ext, { kind: 'image', make: rawToJpeg }]),
  ...PHOTO.map((ext) => [ext, { kind: 'image', make: convertToJpeg }]),
  ...PAINT.map((ext) => [ext, { kind: 'image', make: paintToJpeg }]),
  ...ARCHIVE.map((ext) => [ext, { kind: 'archive', make: listArchive }]),
])
const TYPES = { pdf: 'application/pdf', image: 'image/jpeg', archive: 'application/json' }
const extOf = (name) => path.extname(name || '').toLowerCase()

// What the file's preview will be: 'pdf', 'image', 'archive', or undefined when the client shows the file itself.
export const previewKind = (name) => MAKERS.get(extOf(name))?.kind

export class PreviewError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

const NOBODY = 65534
const asRoot = process.getuid?.() === 0

// Documents come from anywhere, so their parsers run without rights or our secrets.
function run(cmd, args, { cwd, maxOutput = 64 * 1024 * 1024 }) {
  return new Promise((resolve, reject) => {
    const child = spawn('nice', ['-n', '10', cmd, ...args], {
      cwd,
      // Its own process group: LibreOffice's launcher starts the real program as a child.
      detached: true,
      env: { PATH: process.env.PATH, HOME: cwd, LANG: 'C.UTF-8' },
      stdio: ['ignore', 'pipe', 'ignore'],
      ...(asRoot ? { uid: NOBODY, gid: NOBODY } : {}),
    })
    const kill = () => { try { process.kill(-child.pid, 'SIGKILL') } catch {} }
    const out = []
    let size = 0
    let cut = false
    let late = false
    const timer = setTimeout(() => { late = true; kill() }, config.timeoutMs)
    child.stdout.on('data', (chunk) => {
      if (cut) return
      out.push(chunk)
      size += chunk.length
      if (size > maxOutput) { cut = true; kill() }
    })
    child.on('error', (err) => { clearTimeout(timer); reject(err) })
    child.on('close', (code) => {
      clearTimeout(timer)
      if (late || (code !== 0 && !cut)) return reject(new Error(`${cmd} ${late ? 'took too long' : `failed (${code})`}`))
      resolve({ out: Buffer.concat(out), cut })
    })
  })
}

const OFFICE_SETTINGS = `<?xml version="1.0" encoding="UTF-8"?>
<oor:items xmlns:oor="http://openoffice.org/2001/registry">
${['DisableMacrosExecution', 'BlockUntrustedRefererLinks'].map((name) =>
    `<item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="${name}" oor:op="fuse"><value>true</value></prop></item>`).join('\n')}
</oor:items>`

async function officeToPdf(src, out, dir) {
  const user = path.join(dir, 'profile', 'user')
  await mkdir(user, { recursive: true })
  await writeFile(path.join(user, 'registrymodifications.xcu'), OFFICE_SETTINGS)
  if (asRoot) for (const p of [path.dirname(user), user, path.join(user, 'registrymodifications.xcu')]) await chown(p, NOBODY, NOBODY)
  // A sheet stays on one page instead of being cut into A4 pieces.
  const format = SHEETS.includes(extOf(src)) ? 'pdf:calc_pdf_Export:{"SinglePageSheets":{"type":"boolean","value":"true"}}' : 'pdf'
  await run('soffice', [`-env:UserInstallation=file://${dir}/profile`, '--headless', '--norestore', '--convert-to', format, '--outdir', dir, src], { cwd: dir })
  await rename(path.join(dir, 'source.pdf'), out)
}

// Illustrator files saved the default way are PDFs already.
async function illustratorToPdf(src, out) {
  const file = await open(src)
  try {
    const { buffer } = await file.read(Buffer.alloc(5), 0, 5, 0)
    if (buffer.toString('latin1') !== '%PDF-') throw new Error('no PDF inside')
  } finally {
    await file.close()
  }
  await rename(src, out)
}

// Cameras put a finished JPEG inside every RAW photo.
async function rawToJpeg(src, out, dir) {
  const jpeg = path.join(dir, 'embedded.jpg')
  for (const tag of ['-JpgFromRaw', '-PreviewImage', '-OtherImage']) {
    const found = (await run('exiftool', ['-b', tag, src], { cwd: dir })).out
    if (!found.length) continue
    await writeFile(jpeg, found)
    if (asRoot) await chown(jpeg, NOBODY, NOBODY)
    // It's stored unrotated; only the RAW knows which way is up.
    await run('exiftool', ['-q', '-overwrite_original', '-tagsFromFile', src, '-Orientation', jpeg], { cwd: dir })
    return convertToJpeg(jpeg, out)
  }
  throw new Error('no picture inside')
}

async function paintToJpeg(src, out, dir) {
  const png = path.join(dir, 'flat.png')
  await run('ffmpeg', ['-v', 'error', '-i', src, '-frames:v', '1', png], { cwd: dir })
  await sharp(png).flatten({ background: '#fff' }).jpeg({ quality: 85 }).toFile(out)
}

const MAX_LISTING = 1024 * 1024

// mtree is the one bsdtar listing with unambiguous names: everything odd in them is a \ooo byte.
export function parseMtree(text) {
  const entries = []
  for (const line of text.split('\n')) {
    const m = /^(\S+) .*?type=(file|dir)/.exec(line)
    if (!m) continue
    const name = Buffer.from(m[1].replace(/\\([0-7]{3})/g, (_, o) => String.fromCharCode(parseInt(o, 8))), 'latin1').toString('utf8').normalize().replace(/^\.\//, '')
    if (name && name !== '.') entries.push({ path: name, dir: m[2] === 'dir', size: Number(/ size=(\d+)/.exec(line)?.[1] || 0) })
  }
  return entries
}

async function listArchive(src, out, dir) {
  const { out: listing, cut } = await run('bsdtar', ['-cf', '-', '--format=mtree', '--options=!all,type,size', `@${src}`], { cwd: dir, maxOutput: MAX_LISTING })
  let text = listing.toString('latin1')
  if (cut) text = text.slice(0, text.lastIndexOf('\n'))
  await writeFile(out, JSON.stringify({ entries: parseMtree(text), cut }))
}

// LibreOffice is heavy, so one at a time; the rest may overtake it.
function lane(size) {
  const waiting = []
  let busy = 0
  const next = () => {
    if (busy >= size || !waiting.length) return
    busy++
    const { job, resolve, reject } = waiting.shift()
    job().then(resolve, reject).finally(() => { busy--; next() })
  }
  return (job) => new Promise((resolve, reject) => { waiting.push({ job, resolve, reject }); next() })
}
const office = lane(1)
const others = lane(2)

const cacheName = (key) => createHash('sha256').update(key).digest('hex')
const making = new Map()

async function make(name, { filename, fetch }) {
  await mkdir(config.work, { recursive: true })
  const dir = await mkdtemp(path.join(config.work, 'job-'))
  const { make: maker } = MAKERS.get(extOf(filename))
  try {
    const src = path.join(dir, `source${extOf(filename)}`)
    const out = path.join(dir, 'preview')
    await fetch(src)
    await chmod(src, 0o600)
    if (asRoot) for (const p of [dir, src]) await chown(p, NOBODY, NOBODY)
    await maker(src, out, dir)
    // Copied next to its final place first, so a half-written preview is never served.
    const temp = path.join(config.dir, `.${name}-${randomUUID()}`)
    await mkdir(config.dir, { recursive: true, mode: 0o700 })
    await copyFile(out, temp)
    await chmod(temp, 0o600)
    await rename(temp, path.join(config.dir, name))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
  prune().catch((err) => console.error('[orbit] preview cache cleanup failed:', err.message))
}

// `key` changes whenever the content does; `fetch(path)` puts the file there.
export async function getPreview({ key, filename, size, fetch }) {
  const kind = previewKind(filename)
  if (!kind) throw new PreviewError(404, 'No preview for this type')
  const name = cacheName(key)
  const file = path.join(config.dir, name)
  const now = new Date()
  try {
    await utimes(file, now, now)
  } catch {
    if (size > config.maxSource) throw new PreviewError(413, 'File is too large to preview')
    if (!making.has(name)) {
      const inLane = OFFICE.includes(extOf(filename)) ? office : others
      making.set(name, inLane(() => make(name, { filename, fetch })).finally(() => making.delete(name)))
    }
    try {
      await making.get(name)
    } catch (err) {
      console.error(`[orbit] no preview for a ${extOf(filename)} file:`, err.message)
      throw new PreviewError(422, 'This file could not be previewed')
    }
  }
  return { file, kind, name }
}

export async function sendPreview(res, source) {
  const { file, kind, name } = await getPreview(source)
  const shown = kind === 'pdf' ? `${path.parse(source.filename).name}.pdf` : source.filename
  res.type(TYPES[kind])
  contentHeaders(res, TYPES[kind])
  res.set({
    'Cache-Control': 'private, no-cache',
    ETag: `"${name}"`,
    'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(shown)}`,
  })
  res.sendFile(file, { dotfiles: 'allow', cacheControl: false, lastModified: false }, (err) => {
    if (!err || err.code === 'ECONNABORTED') return
    if (res.headersSent) res.destroy()
    else res.status(err.status || 500).end()
  })
}

// For files that are gone for good.
export const forgetPreviews = (keys) =>
  Promise.all(keys.map((key) => rm(path.join(config.dir, cacheName(key)), { force: true }))).catch(() => {})

export const fileKey = (objectKey) => `file:${objectKey}`

// Drops what hasn't been opened for a month, then the oldest until the rest fits.
export async function prune(now = Date.now()) {
  const names = await readdir(config.dir).catch(() => [])
  const files = (await Promise.all(names.map(async (n) => {
    const info = await stat(path.join(config.dir, n)).catch(() => null)
    return info && { path: path.join(config.dir, n), size: info.size, used: info.mtimeMs }
  }))).filter(Boolean).sort((a, b) => b.used - a.used)
  let total = 0
  for (const f of files) {
    total += f.size
    if (total > config.maxBytes || now - f.used > config.maxAgeMs) await rm(f.path, { force: true })
  }
}

export async function startPreviews() {
  // Left behind by a conversion that was killed.
  await rm(config.work, { recursive: true, force: true })
  const clean = () => prune().catch((err) => console.error('[orbit] preview cache cleanup failed:', err.message))
  clean()
  setInterval(clean, 24 * 60 * 60 * 1000).unref()
}
