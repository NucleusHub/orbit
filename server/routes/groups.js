import express from 'express'
import mongoose from 'mongoose'
import { DeleteObjectCommand } from '@aws-sdk/client-s3'
import File from '../models/File.js'
import Folder from '../models/Folder.js'
import Group from '../models/Group.js'
import GroupLimits from '../models/GroupLimits.js'
import { cleanMembers, findPeople } from '../utils/rights.js'
import { requireAuth } from '../middleware/auth.js'
import { s3, BUCKET } from './files.js'

const router = express.Router()
router.use(requireAuth)

function requireAdmin(req, res, next) {
  if (req.profile?.role !== 'admin') return res.status(403).json({ error: 'Admin required' })
  next()
}

// Every shared folder, also of groups the admin isn't in.
router.get('/shared', requireAdmin, async (_req, res) => {
  const groups = await Group.find({ sharedOrbit: true }).select('name').sort({ name: 1 }).lean()
  res.json(groups.map(g => ({ _id: g._id, name: g.name })))
})

const membersOf = (group) => findPeople({ _id: { $in: group.memberIds.filter(id => mongoose.isValidObjectId(id)).map(id => new mongoose.Types.ObjectId(id)) } })

router.param('groupId', (req, res, next, id) => {
  if (!mongoose.isValidObjectId(id)) return res.status(404).json({ error: 'Not found' })
  next()
})

router.get('/:groupId/access', requireAdmin, async (req, res) => {
  const group = await Group.findById(req.params.groupId).lean()
  if (!group) return res.status(404).json({ error: 'Not found' })
  const [people, limits] = await Promise.all([membersOf(group), GroupLimits.findById(group._id).lean()])
  res.json({ people, members: limits?.members || {} })
})

router.put('/:groupId/access', requireAdmin, async (req, res) => {
  const group = await Group.findById(req.params.groupId).lean()
  if (!group) return res.status(404).json({ error: 'Not found' })
  const members = cleanMembers(req.body?.members, (await membersOf(group)).map(p => String(p._id)))
  await GroupLimits.updateOne({ _id: group._id }, { $set: { members } }, { upsert: true })
  res.json({ members })
})

router.post('/:groupId/teardown', requireAdmin, async (req, res) => {
  try {
    const { groupId } = req.params
    const { action, targetProfileId } = req.body
    await GroupLimits.deleteOne({ _id: groupId })

    const [files, folders] = await Promise.all([
      File.find({ groupId }).setOptions({ withTrashed: true }),
      Folder.find({ groupId }).setOptions({ withTrashed: true }),
    ])
    if (!files.length && !folders.length) return res.json({ ok: true, empty: true })

    if (action === 'transfer') {
      if (!targetProfileId) return res.status(400).json({ error: 'targetProfileId required' })
      const root = folders.find(f => f.isGroupRoot)

      if (root) {
        await Promise.all([
          Folder.updateMany({ groupId, parentId: root._id }, { $set: { parentId: null } }),
          File.updateMany({ groupId, folderId: root._id }, { $set: { folderId: null } }),
        ])
      }
      await Promise.all([
        Folder.updateMany(
          { groupId, isGroupRoot: { $ne: true } },
          { $set: { profileId: targetProfileId, ownerId: targetProfileId, groupId: null } },
        ),
        File.updateMany(
          { groupId },
          { $set: { profileId: targetProfileId, ownerId: targetProfileId, groupId: null } },
        ),
      ])
      if (root) await Folder.findByIdAndDelete(root._id)
      return res.json({ ok: true, transferred: files.length })
    }

    await Promise.all(files.map(f =>
      s3.send(new DeleteObjectCommand({ Bucket: BUCKET, Key: f.objectKey })).catch(() => {}),
    ))
    await Promise.all([
      File.deleteMany({ groupId }),
      Folder.deleteMany({ groupId }),
    ])
    res.json({ ok: true, deleted: { files: files.length, folders: folders.length } })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

export default router
