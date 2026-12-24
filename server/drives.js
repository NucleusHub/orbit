import path from 'node:path'
import { createHash } from 'node:crypto'
import { readFile, realpath, lstat, stat, statfs, readdir, open, rename, mkdir, rm, rmdir, chown, unlink } from 'node:fs/promises'

// Where the container sees the host's drives and what the kernel and udev know about them.
export const sources = {
  root: '/drives',
  mountinfo: '/proc/self/mountinfo',
  udev: '/run/udev/data',
  blocks: '/sys/class/block',
}

export class DriveError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

const inside = (dir, p) => p === dir || p.startsWith(`${dir}/`)
const unescape = (s) => s.replace(/\\([0-7]{3})/g, (_, o) => String.fromCharCode(parseInt(o, 8)))

// Everything mounted below `root`, one entry per mount point; a later mount covers an earlier one.
export function parseMounts(text, root) {
  const mounts = new Map()
  for (const line of text.split('\n')) {
    const f = line.split(' ')
    const sep = f.indexOf('-', 6)
    if (sep === -1) continue
    const point = unescape(f[4])
    if (!inside(root, point) || point === root) continue
    const options = [...f[5].split(','), ...(f[sep + 3] || '').split(',')]
    mounts.set(point, { dev: f[2], fsRoot: unescape(f[3]), point, source: unescape(f[sep + 2]), readOnly: options.includes('ro') })
  }
  return [...mounts.values()]
}

// FUSE and btrfs mounts report device 0:x, so theirs is looked up by the partition's name.
async function deviceNumber(mount) {
  if (!mount.dev.startsWith('0:')) return mount.dev
  return (await readFile(path.join(sources.blocks, path.basename(mount.source), 'dev'), 'utf8')).trim()
}

async function udevInfo(mount) {
  try {
    const text = await readFile(path.join(sources.udev, `b${await deviceNumber(mount)}`), 'utf8')
    const get = (key) => text.match(new RegExp(`^E:${key}=(.+)$`, 'm'))?.[1]
    return { uuid: get('ID_FS_UUID'), label: get('ID_FS_LABEL') }
  } catch {
    return {}
  }
}

export async function listDrives() {
  let text
  try {
    text = await readFile(sources.mountinfo, 'utf8')
  } catch {
    return []
  }
  const mounts = parseMounts(text, sources.root)
  const drives = new Map()
  for (const mount of mounts.filter((m) => m.source.startsWith('/dev/'))) {
    const { uuid, label } = await udevInfo(mount)
    // Without a UUID another drive could turn up under the same path, so it can't be assigned to anyone.
    const key = uuid ? `uuid:${uuid}:${mount.fsRoot}` : `path:${mount.point}`
    const id = createHash('sha256').update(key).digest('base64url').slice(0, 24)
    if (drives.has(id)) continue
    drives.set(id, {
      id,
      name: label || path.basename(mount.point),
      root: mount.point,
      readOnly: mount.readOnly,
      assignable: !!uuid,
      nested: mounts.map((m) => m.point).filter((p) => p !== mount.point && inside(mount.point, p)),
    })
  }
  return [...drives.values()].sort((a, b) => a.name.localeCompare(b.name))
}

export async function driveSpace(drive) {
  try {
    const s = await statfs(drive.root)
    return { size: s.blocks * s.bsize, free: s.bavail * s.bsize }
  } catch {
    return { size: null, free: null }
  }
}

function relative(rel) {
  if (typeof rel !== 'string' || rel.includes('\0')) throw new DriveError(400, 'Invalid path')
  return path.posix.join('/', rel)
}

// Symlinks are resolved first: a link on the drive must not lead out of it or into another drive.
export async function locate(drive, rel) {
  const target = await realpath(path.join(drive.root, relative(rel)))
  if (!inside(drive.root, target) || drive.nested.some((n) => inside(n, target))) throw new DriveError(404, 'Not found')
  return target
}

export async function locateFolder(drive, rel) {
  const dir = await locate(drive, rel)
  if (!(await stat(dir)).isDirectory()) throw new DriveError(404, 'Not found')
  return dir
}

// For changes: the item itself, never what a link points to, and never the drive or a drive mounted inside it.
export async function locateItem(drive, rel) {
  const clean = relative(rel).replace(/\/$/, '')
  if (!clean) throw new DriveError(400, 'The drive itself can\'t be changed')
  const item = path.join(await locate(drive, path.posix.dirname(clean)), path.posix.basename(clean))
  if (drive.nested.some((n) => inside(item, n) || inside(n, item))) throw new DriveError(409, 'Another drive is mounted in this folder')
  const info = await lstat(item)
  if (!info.isFile() && !info.isDirectory()) throw new DriveError(400, 'Only files and folders can be changed')
  return item
}

export function validName(name) {
  const clean = typeof name === 'string' ? name.trim() : ''
  if (!clean || clean === '.' || clean === '..' || /[/\0]/.test(clean) || Buffer.byteLength(clean) > 255) {
    throw new DriveError(400, 'Invalid name')
  }
  return clean
}

const SYSTEM = new Set(['System Volume Information', '$RECYCLE.BIN', 'lost+found'])

export async function listFolder(dir) {
  const entries = (await readdir(dir, { withFileTypes: true }))
    .filter((e) => (e.isFile() || e.isDirectory()) && !e.name.startsWith('.') && !SYSTEM.has(e.name))
  const folders = entries.filter((e) => e.isDirectory()).map((e) => e.name)
  const files = await Promise.all(entries.filter((e) => e.isFile()).map(async (e) => {
    const info = await stat(path.join(dir, e.name)).catch(() => null)
    return info && { name: e.name, size: info.size, modified: info.mtime }
  }))
  const byName = (a, b) => a.localeCompare(b, undefined, { numeric: true })
  return { folders: folders.sort(byName), files: files.filter(Boolean).sort((a, b) => byName(a.name, b.name)) }
}

// The server runs as root; new items take their folder's owner so they stay usable on the host. FAT has no owners.
async function adopt(item, dir) {
  try {
    const { uid, gid } = await stat(dir)
    await chown(item, uid, gid)
  } catch {}
}

export async function createFolder(dir, name, reuse = false) {
  const target = path.join(dir, name)
  try {
    await mkdir(target)
  } catch (err) {
    if (err.code === 'EEXIST' && reuse && (await lstat(target)).isDirectory()) return target
    throw err
  }
  await adopt(target, dir)
  return target
}

// Puts a finished upload under its name, or "name (2)" if that's taken. The empty file reserves the name.
export async function placeUpload(tmp, dir, name) {
  const ext = path.extname(name)
  const base = name.slice(0, name.length - ext.length)
  let target
  for (let n = 1; !target; n++) {
    const candidate = path.join(dir, n === 1 ? name : `${base} (${n})${ext}`)
    try {
      await (await open(candidate, 'wx')).close()
      target = candidate
    } catch (err) {
      if (err.code !== 'EEXIST') throw err
    }
  }
  try {
    // Flushed before it's reported as saved: people unplug drives.
    const handle = await open(tmp, 'r+')
    try { await handle.sync() } finally { await handle.close() }
    await rename(tmp, target)
  } catch (err) {
    await unlink(target).catch(() => {})
    throw err
  }
  await adopt(target, dir)
  return target
}

// Renames or moves within one drive, never over something else.
export async function moveItem(item, dir, name) {
  const target = path.join(dir, name)
  if (target === item) return target
  if (inside(item, dir)) throw new DriveError(400, 'Cannot move folder into itself')
  const [from, existing] = await Promise.all([
    lstat(item, { bigint: true }),
    lstat(target, { bigint: true }).catch((err) => { if (err.code === 'ENOENT') return null; throw err }),
  ])
  // On FAT, "a.txt" and "A.txt" are the same file, so changing only the case is fine.
  if (existing && !(existing.ino === from.ino && existing.dev === from.dev)) throw new DriveError(409, 'Something with that name is already there')
  await rename(item, target)
  return target
}

export const deleteItem = (item) => rm(item, { recursive: true })

const JUNK = new Set(['.DS_Store', 'Thumbs.db'])

// Clears away the folders a move to Orbit emptied. Anything still in one keeps it.
export async function removeEmptyFolders(dir) {
  for (const e of await readdir(dir, { withFileTypes: true })) {
    if (e.isDirectory()) await removeEmptyFolders(path.join(dir, e.name))
  }
  const left = await readdir(dir)
  if (!left.every((name) => JUNK.has(name))) return
  for (const name of left) await unlink(path.join(dir, name))
  await rmdir(dir)
}

const BY_CODE = {
  ENOENT: [404, 'Not found'],
  ENOTDIR: [404, 'Not found'],
  ENODEV: [404, 'The drive is no longer connected'],
  EIO: [502, 'The drive could not be read. Is it still connected?'],
  EEXIST: [409, 'Something with that name is already there'],
  ENOSPC: [507, 'The drive is full'],
  EROFS: [403, 'The drive is read-only'],
  EACCES: [403, 'The drive doesn\'t allow this'],
  EPERM: [403, 'The drive doesn\'t allow this'],
  EFBIG: [413, 'The file is too large for this drive'],
  EINVAL: [400, 'The drive doesn\'t support this name'],
  ENAMETOOLONG: [400, 'The name is too long'],
}

export function describeError(err) {
  if (err instanceof DriveError) return [err.status, err.message]
  return BY_CODE[err?.code] || [500, 'Something went wrong with the drive']
}
