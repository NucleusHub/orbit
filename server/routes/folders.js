import express from 'express'
import Folder from '../models/Folder.js'
import File from '../models/File.js'
import { serializeFile } from '../utils/serialize.js'
import { signFileToken, signFolderKey, readFolderKey, isOpened } from '../utils/fileTokens.js'
import { escapeRegex } from '../utils/names.js'
import { folderLock, folderLocks, lockingFolder, MAX_DEPTH } from '../utils/locks.js'
import { isProof, keyTo } from '../utils/unlock.js'
import { trashFolder } from '../trash.js'
import { getProgress } from '../transcodeQueue.js'
import { hashPassword, verifyPassword, verifyHeaderPassword } from '../utils/password.js'
import { requireAuth } from '../middleware/auth.js'
import {
  myGroups, groupAccess, canView, canEdit, may, mayPlace, rightsOn, NOT_ALLOWED,
  childScope, childOwnership, ensureGroupRoot,
} from '../utils/scope.js'

const router = express.Router()
router.use(requireAuth)

async function rescopeTree(folderId, own) {
  // Trashed items keep their old place; restoring sorts out where they go.
  await File.updateMany({ folderId, trashedAt: null }, { $set: own })
  const subfolders = await Folder.find({ parentId: folderId }).select('_id')
  if (subfolders.length) {
    await Folder.updateMany({ parentId: folderId, trashedAt: null }, { $set: own })
    for (const sf of subfolders) await rescopeTree(sf._id, own)
  }
}

async function holdsOthersItems(folderId, profileId) {
  const others = { ownerId: { $ne: profileId } }
  if (await File.exists({ folderId, trashedAt: null, ...others })) return true
  const subfolders = await Folder.find({ parentId: folderId }).select('ownerId')
  for (const f of subfolders) {
    if (String(f.ownerId) !== String(profileId) || await holdsOthersItems(f._id, profileId)) return true
  }
  return false
}

router.use(async (req, _res, next) => {
  try {
    req.groups = await myGroups(req.profile.profileId)
    req.gset = await groupAccess(req.groups, req.profile)
    req.opened = readFolderKey(req.get('X-Orbit-Key'), req.profile.profileId)
    next()
  } catch (err) {
    next(err)
  }
})

function serializeFolder(f, req) {
  const obj = f.toObject ? f.toObject() : { ...f }
  const { passwordHash, ...rest } = obj
  return {
    ...rest,
    protected: !!passwordHash,
    opened: !!passwordHash && isOpened(req, passwordHash),
    shared: !!obj.groupId,
    locked: !!obj.isGroupRoot,
    ...rightsOn(obj, req.profile.profileId, req.gset),
    canAdd: may('add', obj, req.gset),
  }
}

const serialize = (f, req, lock) => serializeFile(f, req, getProgress(f._id), lock, signFileToken)

async function buildBreadcrumbs(folderId) {
  if (!folderId) return []
  const crumbs = []
  let current = await Folder.findById(folderId)
  while (current && crumbs.length < MAX_DEPTH) {
    crumbs.unshift({ _id: current._id, name: current.name })
    if (!current.parentId) break
    current = await Folder.findById(current.parentId)
  }
  return crumbs
}

function visibleFilter(req) {
  const ids = req.groups.map(g => g._id)
  return { $or: [{ profileId: req.profile.profileId, groupId: null }, { groupId: { $in: ids } }] }
}

router.post('/:id/verify', async (req, res) => {
  try {
    const folder = await Folder.findById(req.params.id)
    if (!canView(folder, req.profile.profileId, req.gset)) return res.status(404).json({ error: 'Not found' })
    if (!folder.passwordHash) return res.json({ ok: true })
    if (!verifyPassword(req.body.password, folder.passwordHash))
      return res.status(401).json({ error: 'Wrong password' })
    res.json({ ok: true })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

// Opens a folder and everything inside it: later requests carry the key it answers with.
router.post('/:id/unlock', async (req, res) => {
  try {
    const folder = await Folder.findById(req.params.id)
    if (!canView(folder, req.profile.profileId, req.gset)) return res.status(404).json({ error: 'Not found' })
    const locking = await lockingFolder(folder)
    if (!locking) return res.json({ key: signFolderKey(req.profile.profileId, req.opened, []) })
    if (!isProof(req.body, locking.passwordHash)) return res.status(401).json({ error: 'Wrong password' })
    res.json({ key: await keyTo(locking, req) })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

router.get('/browse', async (req, res) => {
  try {
    const pid = req.profile.profileId
    const { parentId } = req.query
    const folderId = parentId || null

    let parent = null
    let lock = null
    if (folderId) {
      parent = await Folder.findById(folderId)
      if (!canView(parent, pid, req.gset)) return res.status(404).json({ error: 'Not found' })
      lock = await folderLock(parent)
      if (lock && !isOpened(req, lock) && !verifyHeaderPassword(req.headers['x-folder-password'], lock)) {
        return res.status(401).json({ locked: true })
      }
    }

    const scope = parent ? childScope(parent, pid) : { profileId: pid, groupId: null }
    const [folders, rawFiles, breadcrumbs] = await Promise.all([
      Folder.find({ parentId: folderId, ...scope }).sort({ name: 1 }),
      File.find({ folderId, ...scope }).sort({ createdAt: -1 }),
      buildBreadcrumbs(parentId),
    ])

    let folderList = folders
    if (!parent) {
      const roots = await Promise.all(req.groups.filter(g => g.sharedOrbit).map(ensureGroupRoot))
      folderList = [...roots, ...folders]
    }

    res.json({
      folders: folderList.map(f => serializeFolder(f, req)),
      files: rawFiles.map(f => serialize(f, req, lock && 'open')),
      breadcrumbs,
      canAdd: may('add', parent, req.gset),
    })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

router.get('/search', async (req, res) => {
  try {
    const q = (req.query.q || '').trim()
    if (!q) return res.json({ folders: [], files: [] })
    const regex = new RegExp(escapeRegex(q), 'i')
    const vis = visibleFilter(req)
    const [folders, files, all] = await Promise.all([
      Folder.find({ ...vis, name: regex }),
      File.find({ ...vis, filename: regex }),
      Folder.find(vis).select('parentId passwordHash').lean(),
    ])
    const locks = folderLocks(all)
    const lockOf = (f) => {
      const lock = locks.get(String(f.folderId))
      return lock && (isOpened(req, lock) ? 'open' : 'closed')
    }
    res.json({ folders: folders.map(f => serializeFolder(f, req)), files: files.map(f => serialize(f, req, lockOf(f))) })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

router.get('/all', async (req, res) => {
  try {
    const folders = await Folder.find(visibleFilter(req)).sort({ name: 1 })
    res.json(folders.map(f => serializeFolder(f, req)))
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

router.post('/', async (req, res) => {
  try {
    const pid = req.profile.profileId
    const { name, parentId } = req.body
    let parent = null
    if (parentId) {
      parent = await Folder.findById(parentId)
      if (!canView(parent, pid, req.gset)) return res.status(404).json({ error: 'Not found' })
      if (!may('add', parent, req.gset)) return res.status(403).json({ error: NOT_ALLOWED })
    }
    const folder = await Folder.create({
      name,
      parentId: parentId || null,
      ...childOwnership(parent, pid),
    })
    res.status(201).json(serializeFolder(folder, req))
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

async function loadEditable(req, res, right = 'change') {
  const pid = req.profile.profileId
  const folder = await Folder.findById(req.params.id)
  if (!canView(folder, pid, req.gset)) { res.status(404).json({ error: 'Not found' }); return null }
  if (!canEdit(folder, pid, req.gset)) {
    res.status(403).json({ error: folder.isGroupRoot ? 'Shared folder is locked' : 'Only the owner can change this' })
    return null
  }
  if (!may(right, folder, req.gset)) { res.status(403).json({ error: NOT_ALLOWED }); return null }
  return folder
}

router.patch('/:id/rename', async (req, res) => {
  try {
    const folder = await loadEditable(req, res)
    if (!folder) return
    folder.name = req.body.name
    await folder.save()
    res.json(serializeFolder(folder, req))
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

router.patch('/:id/password', async (req, res) => {
  try {
    const folder = await loadEditable(req, res)
    if (!folder) return
    folder.passwordHash = req.body.password ? hashPassword(req.body.password) : null
    await folder.save()
    res.json(serializeFolder(folder, req))
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

router.patch('/:id/move', async (req, res) => {
  try {
    const pid = req.profile.profileId
    const folder = await loadEditable(req, res)
    if (!folder) return

    const target = req.body.parentId || null
    if (target === req.params.id) return res.status(400).json({ error: 'Cannot move folder into itself' })

    let targetFolder = null
    if (target) {
      targetFolder = await Folder.findById(target)
      if (!canView(targetFolder, pid, req.gset)) return res.status(404).json({ error: 'Not found' })
      let cur = targetFolder
      for (let depth = 0; cur && depth < MAX_DEPTH; depth++) {
        if (String(cur._id) === String(folder._id)) return res.status(400).json({ error: 'Cannot move folder into its own descendant' })
        if (!cur.parentId) break
        cur = await Folder.findById(cur.parentId)
      }
    }

    if (!mayPlace(folder, targetFolder, req.gset)) return res.status(403).json({ error: NOT_ALLOWED })

    const oldGroup = folder.groupId ? String(folder.groupId) : null
    const own = childOwnership(targetFolder, pid)
    const newGroup = own.groupId ? String(own.groupId) : null

    // Going to another group or out of one would hand over what others put in the folder.
    if (oldGroup && oldGroup !== newGroup && await holdsOthersItems(folder._id, pid)) {
      return res.status(409).json({ error: "This folder has items from other people, so it can't leave the group" })
    }

    folder.parentId = target
    folder.groupId = own.groupId
    folder.ownerId = own.ownerId
    folder.profileId = own.profileId
    await folder.save()

    if (oldGroup !== newGroup) await rescopeTree(folder._id, own)

    res.json(serializeFolder(folder, req))
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

router.delete('/:id', async (req, res) => {
  try {
    const folder = await loadEditable(req, res, 'delete')
    if (!folder) return
    await trashFolder(folder, req.profile.profileId)
    res.json({ ok: true })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

export default router
