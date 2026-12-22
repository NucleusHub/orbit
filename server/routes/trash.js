import express from 'express'
import File from '../models/File.js'
import Folder from '../models/Folder.js'
import { requireAuth } from '../middleware/auth.js'
import { myGroups, groupIdSet, canEdit } from '../utils/scope.js'
import { s3, BUCKET } from './files.js'
import { enqueue } from '../transcodeQueue.js'
import { TRASH_DAYS, expiresAt, purge, restore } from '../trash.js'

const router = express.Router()
router.use(requireAuth)

const MODELS = { file: File, folder: Folder }

// The items this person deleted themselves; what went along with a folder isn't listed on its own.
async function mine(req, extra = {}) {
  const pid = String(req.profile.profileId)
  const gset = groupIdSet(await myGroups(pid))
  const filter = { trashedBy: pid, trashTop: true, trashedAt: { $ne: null }, ...extra }
  const [files, folders] = await Promise.all([File.find(filter), Folder.find(filter)])
  const editable = (item) => canEdit(item, pid, gset)
  return [
    ...files.filter(editable).map((item) => ({ type: 'file', item })),
    ...folders.filter(editable).map((item) => ({ type: 'folder', item })),
  ]
}

router.get('/', async (req, res) => {
  try {
    const items = await mine(req)
    const sizes = await File.aggregate([
      { $match: { trashRoot: { $in: items.map((i) => String(i.item._id)) } } },
      { $group: { _id: '$trashRoot', size: { $sum: '$size' }, files: { $sum: 1 } } },
    ])
    const byRoot = new Map(sizes.map((s) => [s._id, s]))
    res.json({
      days: TRASH_DAYS,
      items: items
        .map(({ type, item }) => ({
          type,
          _id: item._id,
          name: type === 'file' ? item.filename : item.name,
          mimeType: item.mimeType,
          size: byRoot.get(String(item._id))?.size || 0,
          files: byRoot.get(String(item._id))?.files || 0,
          trashedAt: item.trashedAt,
          expiresAt: expiresAt(item.trashedAt),
        }))
        .sort((a, b) => b.trashedAt - a.trashedAt),
    })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

async function loadMine(req, res) {
  const { type, id } = req.params
  if (!MODELS[type]) { res.status(404).json({ error: 'Not found' }); return null }
  const found = (await mine(req, { _id: id })).find((i) => i.type === type)
  if (!found) { res.status(404).json({ error: 'Not found' }); return null }
  return found
}

router.post('/:type/:id/restore', async (req, res) => {
  try {
    const found = await loadMine(req, res)
    if (!found) return
    const unfinished = await restore(found.type, found.item)
    if (unfinished.length) await File.updateMany({ _id: { $in: unfinished } }, { $set: { transcodeStatus: 'pending' } })
    unfinished.forEach(enqueue)
    res.json({ ok: true, folderId: (found.type === 'file' ? found.item.folderId : found.item.parentId) || null })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

async function purgeAll(items, res) {
  let failed = 0
  for (const { item } of items) failed += await purge(s3, BUCKET, item)
  if (failed) return res.status(502).json({ error: 'Some files could not be deleted. Try again later.' })
  res.json({ ok: true, deleted: items.length })
}

router.delete('/:type/:id', async (req, res) => {
  try {
    const found = await loadMine(req, res)
    if (found) await purgeAll([found], res)
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

router.delete('/', async (req, res) => {
  try {
    await purgeAll(await mine(req), res)
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

export default router
