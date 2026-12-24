import Group from '../models/Group.js'
import Folder from '../models/Folder.js'
import GroupLimits from '../models/GroupLimits.js'

const sid = (v) => (v == null ? '' : String(v))

export async function myGroups(profileId) {
  return Group.find({ memberIds: sid(profileId) }).lean()
}

export function groupIdSet(groups) {
  return new Set(groups.map(g => sid(g._id)))
}

export const NOT_ALLOWED = "You don't have permission to do this here"

// The groups someone is in, each with what they may not do there. Admins are never limited.
export async function groupAccess(groups, profile) {
  const limits = profile.role === 'admin' || !groups.length
    ? []
    : await GroupLimits.find({ _id: { $in: groups.map(g => g._id) } }).lean()
  const byGroup = new Map(limits.map(l => [sid(l._id), l.members?.[sid(profile.profileId)]]))
  return new Map(groups.map(g => [sid(g._id), new Set(byGroup.get(sid(g._id)))]))
}

// Whether a group's limits allow 'add', 'change' or 'delete'; outside groups everything is.
export function may(right, doc, gset) {
  return !doc?.groupId || !gset.get(sid(doc.groupId))?.has(right)
}

// Moving into a group adds to it, and moving out takes away from it.
export function mayPlace(doc, targetFolder, gset) {
  if (sid(doc.groupId) === sid(targetFolder?.groupId)) return true
  return may('delete', doc, gset) && may('add', targetFolder, gset)
}

export function rightsOn(doc, profileId, gset) {
  const own = canEdit(doc, profileId, gset)
  const canChange = own && may('change', doc, gset)
  const canDelete = own && may('delete', doc, gset)
  return { canEdit: canChange || canDelete, canChange, canDelete }
}

export function canView(doc, profileId, gset) {
  if (!doc) return false
  if (doc.groupId) return gset.has(sid(doc.groupId))
  return sid(doc.profileId) === sid(profileId)
}

export function canEdit(doc, profileId, gset) {
  if (!doc) return false
  if (doc.isGroupRoot) return false
  if (doc.groupId) return gset.has(sid(doc.groupId)) && sid(doc.ownerId) === sid(profileId)
  return sid(doc.profileId) === sid(profileId)
}

export function childScope(parent, profileId) {
  if (parent?.groupId) return { groupId: parent.groupId }
  return { profileId, groupId: null }
}

export function childOwnership(parent, profileId) {
  if (parent?.groupId) return { groupId: parent.groupId, ownerId: profileId, profileId }
  return { groupId: null, ownerId: profileId, profileId }
}

export async function ensureGroupRoot(group) {
  const name = `Group - ${group.name}`
  let root = await Folder.findOne({ groupId: group._id, isGroupRoot: true })
  if (!root) {
    root = await Folder.create({
      groupId: group._id, isGroupRoot: true, name,
      parentId: null, profileId: null, ownerId: null,
    })
  } else if (root.name !== name) {
    root.name = name
    await root.save()
  }
  return root
}
