import { DeleteObjectsCommand } from '@aws-sdk/client-s3'
import File from './models/File.js'
import Folder from './models/Folder.js'
import Group from './models/Group.js'
import { ensureGroupRoot } from './utils/scope.js'
import { NOT_TRASHED } from './utils/trashable.js'
import { forgetPreviews, fileKey } from './previews.js'

export const TRASH_DAYS = Number(process.env.ORBIT_TRASH_DAYS) || 30
const DAY_MS = 24 * 60 * 60 * 1000
const withTrashed = { withTrashed: true }
const sid = (v) => (v == null ? '' : String(v))

export const expiresAt = (trashedAt) => new Date(new Date(trashedAt).getTime() + TRASH_DAYS * DAY_MS)

export async function foldersBelow(folderId) {
  const ids = []
  const seen = new Set([sid(folderId)])
  let level = [folderId]
  while (level.length) {
    const found = await Folder.find({ parentId: { $in: level } }).select('_id').lean()
    // Two moves racing each other can leave a loop.
    level = found.map((f) => f._id).filter((id) => !seen.has(sid(id)) && seen.add(sid(id)))
    ids.push(...level)
  }
  return ids
}

export async function trashFile(file, profileId) {
  file.set({ trashedAt: new Date(), trashedBy: sid(profileId), trashRoot: sid(file._id), trashTop: true })
  await file.save()
}

export async function trashFolder(folder, profileId) {
  const below = await foldersBelow(folder._id)
  const mark = { trashedAt: new Date(), trashedBy: sid(profileId), trashRoot: sid(folder._id), trashTop: false }
  // The folder itself goes first, so what's inside is out of reach even if this is cut short.
  await Folder.updateOne({ _id: folder._id }, { $set: { ...mark, trashTop: true } })
  await Folder.updateMany({ _id: { $in: below }, trashedAt: null }, { $set: mark })
  await File.updateMany({ folderId: { $in: [folder._id, ...below] }, trashedAt: null }, { $set: mark })
}

// Puts an item back where it was, or at the top when that folder is gone. Returns the files whose conversion was cut short.
export async function restore(type, item) {
  const parentKey = type === 'file' ? 'folderId' : 'parentId'
  const parent = item[parentKey] ? await Folder.findById(item[parentKey]) : null
  const samePlace = !item[parentKey] ? !item.groupId : parent && sid(parent.groupId) === sid(item.groupId)
  if (!samePlace) {
    const group = item.groupId ? await Group.findById(item.groupId).lean() : null
    item[parentKey] = group ? (await ensureGroupRoot(group))._id : null
    await item.save()
  }
  const root = { trashRoot: sid(item._id) }
  const unfinished = await File.find({ ...root, transcodeStatus: { $in: ['pending', 'processing'] } }, null, withTrashed).select('_id').lean()
  await File.updateMany(root, { $set: NOT_TRASHED })
  await Folder.updateMany(root, { $set: NOT_TRASHED })
  return unfinished.map((f) => f._id)
}

// Deletes an item for good. A file whose object couldn't be removed keeps its record, so the next purge retries it.
export async function purge(s3, bucket, item) {
  const root = { trashRoot: sid(item._id) }
  const files = await File.find(root, null, withTrashed).select('objectKey').lean()
  let failed = 0
  // S3 DeleteObjects accepts at most 1000 keys.
  for (let i = 0; i < files.length; i += 1000) {
    const chunk = files.slice(i, i + 1000)
    let bad = new Set()
    try {
      const out = await s3.send(new DeleteObjectsCommand({
        Bucket: bucket, Delete: { Objects: chunk.map((f) => ({ Key: f.objectKey })), Quiet: true },
      }))
      bad = new Set((out.Errors || []).map((e) => e.Key))
    } catch (err) {
      console.error('[orbit] trash: storage refused a delete:', err.message)
      bad = new Set(chunk.map((f) => f.objectKey))
    }
    failed += bad.size
    const gone = chunk.filter((f) => !bad.has(f.objectKey))
    await File.deleteMany({ _id: { $in: gone.map((f) => f._id) } })
    await forgetPreviews(gone.map((f) => fileKey(f.objectKey)))
  }
  if (!failed) await Folder.deleteMany(root)
  return failed
}

export async function purgeExpired(s3, bucket, now = Date.now()) {
  const old = { trashTop: true, trashedAt: { $ne: null, $lt: new Date(now - TRASH_DAYS * DAY_MS) } }
  const items = [...await File.find(old).select('_id').lean(), ...await Folder.find(old).select('_id').lean()]
  for (const item of items) await purge(s3, bucket, item)
  return items.length
}

export function startPurging(s3, bucket) {
  const run = () => purgeExpired(s3, bucket)
    .then((n) => { if (n) console.log(`[orbit] trash: removed ${n} item(s) older than ${TRASH_DAYS} days`) })
    .catch((err) => console.error('[orbit] trash purge failed:', err.message))
  run()
  setInterval(run, 60 * 60 * 1000).unref()
}
