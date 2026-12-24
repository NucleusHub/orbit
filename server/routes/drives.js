import express from 'express'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { stat, unlink, copyFile } from 'node:fs/promises'
import multer from 'multer'
import Drive from '../models/Drive.js'
import Folder from '../models/Folder.js'
import { MAX_UPLOAD_BYTES, storeFile } from '../storage.js'
import { RIGHTS, cleanMembers, findPeople } from '../utils/rights.js'
import { myGroups, groupAccess, canView, may, NOT_ALLOWED } from '../utils/scope.js'
import { serializeFile } from '../utils/serialize.js'
import { contentHeaders } from '../utils/contentHeaders.js'
import { mimeFor } from '../utils/mime.js'
import { previewKind, sendPreview, PreviewError } from '../previews.js'
import {
  DriveError, listDrives, driveSpace, locate, locateFolder, locateItem, listFolder,
  validName, createFolder, placeUpload, moveItem, deleteItem, removeEmptyFolders, describeError,
} from '../drives.js'

// Mounted behind requireAuth in index.js.
const router = express.Router()

const isAdmin = (req) => req.profile?.role === 'admin'

function requireAdmin(req, res, next) {
  if (!isAdmin(req)) return res.status(403).json({ error: 'Admin required' })
  next()
}

router.get('/', async (req, res) => {
  const drives = await listDrives()
  const assigned = await Drive.find({ _id: { $in: drives.map((d) => d.id) } }).lean()
  const members = new Map(assigned.map((d) => [d._id, d.members || {}]))
  const pid = String(req.profile.profileId)
  const visible = isAdmin(req) ? drives : drives.filter((d) => d.assignable && Object.hasOwn(members.get(d.id) || {}, pid))
  res.json({
    admin: isAdmin(req),
    drives: await Promise.all(visible.map(async (d) => ({
      id: d.id,
      name: d.name,
      readOnly: d.readOnly,
      ...(await driveSpace(d)),
      ...(isAdmin(req) ? { assignable: d.assignable, members: members.get(d.id) || {} } : {}),
    }))),
  })
})

router.get('/people', requireAdmin, async (_req, res) => {
  res.json(await findPeople())
})

// Someone without access gets the same answer as for a drive that isn't there.
router.param('driveId', async (req, res, next, id) => {
  const drive = (await listDrives()).find((d) => d.id === id)
  let denied = drive && isAdmin(req) ? [] : null
  if (drive?.assignable && !denied) {
    const members = (await Drive.findById(id).lean())?.members || {}
    const pid = String(req.profile.profileId)
    if (Object.hasOwn(members, pid)) denied = members[pid]
  }
  if (!denied) return res.status(404).json({ error: 'Drive not found' })
  req.drive = drive
  req.can = Object.fromEntries(RIGHTS.map((r) => [r, !drive.readOnly && !denied.includes(r)]))
  next()
})

const requireRight = (right) => (req, res, next) => {
  if (req.can[right]) return next()
  res.status(403).json({ error: req.drive.readOnly ? 'The drive is read-only' : NOT_ALLOWED })
}

router.put('/:driveId/members', requireAdmin, async (req, res) => {
  if (!req.drive.assignable) throw new DriveError(409, 'This drive has no ID to recognise it by, so it can\'t be assigned')
  if (!req.body?.members || typeof req.body.members !== 'object') throw new DriveError(400, 'members required')
  const members = cleanMembers(req.body.members, (await findPeople()).map((p) => String(p._id)))
  await Drive.updateOne({ _id: req.drive.id }, { $set: { name: req.drive.name, members } }, { upsert: true })
  res.json({ members })
})

const relOf = (drive, target) => path.relative(drive.root, target)

// Shaped like Orbit's own files and folders, with the path on the drive as the id.
const rightsJson = ({ change, delete: del }) => ({ canEdit: change || del, canChange: change, canDelete: del })

function folderJson(rel, can) {
  return { _id: rel, name: path.basename(rel), onDrive: true, ...rightsJson(can) }
}

function fileJson(drive, rel, info, can) {
  return {
    _id: rel,
    filename: path.basename(rel),
    mimeType: mimeFor(rel),
    preview: previewKind(rel),
    size: info.size,
    createdAt: info.modified,
    onDrive: true,
    ...rightsJson(can),
    url: `/api/orbit/drives/${drive.id}/raw?path=${encodeURIComponent(rel)}`,
  }
}

router.get('/:driveId/browse', async (req, res) => {
  const dir = await locateFolder(req.drive, req.query.path || '')
  const rel = relOf(req.drive, dir)
  const { folders, files } = await listFolder(dir)
  res.json({
    drive: { id: req.drive.id, name: req.drive.name, readOnly: req.drive.readOnly },
    can: req.can,
    path: rel,
    folders: folders.map((name) => folderJson(path.join(rel, name), req.can)),
    files: files.map((f) => fileJson(req.drive, path.join(rel, f.name), f, req.can)),
  })
})

router.get('/:driveId/raw', async (req, res, next) => {
  const target = await locate(req.drive, req.query.path || '')
  const mimeType = mimeFor(target)
  res.type(mimeType)
  contentHeaders(res, mimeType)
  res.set('Cache-Control', 'private, no-cache')
  res.sendFile(target, { dotfiles: 'allow', cacheControl: false }, (err) => {
    if (!err || err.code === 'ECONNABORTED') return
    if (res.headersSent) return res.destroy()
    if (err.status === 416) return res.status(416).end()
    next(err.code === 'EISDIR' ? new DriveError(404, 'Not found') : err)
  })
})

router.get('/:driveId/preview', async (req, res) => {
  const target = await locate(req.drive, req.query.path || '')
  const info = await stat(target)
  if (!info.isFile()) throw new DriveError(404, 'Not found')
  await sendPreview(res, {
    key: `drive:${req.drive.id}:${relOf(req.drive, target)}:${info.size}:${info.mtimeMs}`,
    filename: path.basename(target),
    size: info.size,
    fetch: (to) => copyFile(target, to),
  })
})

// The folder is in the query, so access is settled before any bytes are written.
router.post('/:driveId/upload', requireRight('add'), async (req, res) => {
  const dir = await locateFolder(req.drive, req.query.path || '')
  const upload = multer({
    storage: multer.diskStorage({
      // Hidden on the drive itself: finishing is then a rename, not a second copy.
      destination: (_req, _file, cb) => cb(null, dir),
      filename: (_req, _file, cb) => cb(null, `.orbit-upload-${randomUUID()}`),
    }),
    limits: { fileSize: MAX_UPLOAD_BYTES },
  }).single('file')
  await new Promise((resolve, reject) => upload(req, res, (err) => (err ? reject(err) : resolve())))
    .catch((err) => {
      if (err.code === 'LIMIT_FILE_SIZE') throw new DriveError(413, `File exceeds the ${Math.round(MAX_UPLOAD_BYTES / 1024 / 1024)} MB limit`)
      throw err instanceof multer.MulterError || err.message === 'Request aborted' ? new DriveError(400, err.message) : err
    })
  if (!req.file) throw new DriveError(400, 'No file provided')
  try {
    // Multer decodes multipart filenames as latin1.
    const name = validName(Buffer.from(req.file.originalname, 'latin1').toString('utf8'))
    const target = await placeUpload(req.file.path, dir, name)
    res.status(201).json(fileJson(req.drive, relOf(req.drive, target), { size: req.file.size, modified: new Date() }, req.can))
  } catch (err) {
    await unlink(req.file.path).catch(() => {})
    throw err
  }
})

router.post('/:driveId/folders', requireRight('add'), async (req, res) => {
  const { path: rel = '', name, reuse } = req.body || {}
  const dir = await locateFolder(req.drive, rel)
  const target = await createFolder(dir, validName(name), !!reuse)
  res.status(201).json(folderJson(relOf(req.drive, target), req.can))
})

// `name` renames, `folder` moves; both paths are relative to the drive.
router.patch('/:driveId/item', requireRight('change'), async (req, res) => {
  const { path: rel, name, folder } = req.body || {}
  const item = await locateItem(req.drive, rel)
  const dir = folder === undefined ? path.dirname(item) : await locateFolder(req.drive, folder)
  const target = await moveItem(item, dir, name === undefined ? path.basename(item) : validName(name))
  res.json({ path: relOf(req.drive, target) })
})

router.delete('/:driveId/item', requireRight('delete'), async (req, res) => {
  await deleteItem(await locateItem(req.drive, req.query.path))
  res.json({ ok: true })
})

// After every file of a folder was moved to Orbit.
router.post('/:driveId/tidy', requireRight('delete'), async (req, res) => {
  const dir = await locateItem(req.drive, req.body?.path)
  if (!(await stat(dir)).isDirectory()) throw new DriveError(400, 'Not a folder')
  await removeEmptyFolders(dir)
  res.json({ ok: true })
})

// Stores one file in Orbit the way an upload would; `move` then takes it off the drive. A big file on a slow drive
// takes minutes, so progress is sent as lines of JSON, which also keeps proxies from timing out.
router.post('/:driveId/to-orbit', async (req, res) => {
  const { path: rel, folderId, move } = req.body || {}
  if (move && !req.can.delete) throw new DriveError(403, req.drive.readOnly ? 'The drive is read-only' : NOT_ALLOWED)
  const source = await locateItem(req.drive, rel)
  const info = await stat(source)
  if (!info.isFile()) throw new DriveError(400, 'Not a file')
  if (!info.size) throw new DriveError(400, 'File is empty')
  if (info.size > MAX_UPLOAD_BYTES) throw new DriveError(413, `File exceeds the ${Math.round(MAX_UPLOAD_BYTES / 1024 / 1024)} MB limit`)

  const pid = req.profile.profileId
  req.gset = await groupAccess(await myGroups(pid), req.profile)
  const parent = folderId ? await Folder.findById(String(folderId)) : null
  if (folderId && !canView(parent, pid, req.gset)) throw new DriveError(404, 'Not found')
  if (!may('add', parent, req.gset)) throw new DriveError(403, NOT_ALLOWED)

  res.type('application/x-ndjson').set({ 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' })
  const send = (line) => { if (!res.destroyed) res.write(`${JSON.stringify(line)}\n`) }
  let read = 0
  const report = () => send({ loaded: Math.floor(read / 2), total: info.size })
  report()
  const timer = setInterval(report, 500)
  try {
    const doc = await storeFile({
      filePath: source, name: path.basename(source), size: info.size, parent, pid,
      onBytes: (n) => { read += n },
    })
    if (move) {
      await unlink(source).catch((err) => {
        throw new DriveError(500, `Copied to Orbit, but still on the drive: ${describeError(err)[1]}`)
      })
    }
    send({ file: serializeFile(doc, req) })
  } catch (err) {
    if (!(err instanceof DriveError)) console.error('[orbit] copy from drive failed:', err.message)
    const [status, message] = describeError(err)
    send({ error: status === 500 && !(err instanceof DriveError) ? 'Could not store the file in Orbit' : message })
  } finally {
    clearInterval(timer)
    res.end()
  }
})

router.use((err, _req, res, _next) => {
  const [status, error] = err instanceof PreviewError ? [err.status, err.message] : describeError(err)
  if (status === 500) console.error('[orbit] drive error:', err)
  if (res.headersSent) return res.destroy()
  res.status(status).json({ error })
})

export default router
