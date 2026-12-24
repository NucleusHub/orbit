import mongoose from 'mongoose'

export const RIGHTS = ['add', 'change', 'delete']

// Keeps only known people and known rights out of { profileId: [what they may not do] }.
export function cleanMembers(input, allowedIds) {
  const out = {}
  for (const id of allowedIds) {
    if (!input || !Object.hasOwn(input, id)) continue
    out[id] = RIGHTS.filter((r) => Array.isArray(input[id]) && input[id].includes(r))
  }
  return out
}

// Admins aren't offered: they are never limited.
export async function findPeople(filter = {}) {
  return mongoose.connection.db.collection('profiles')
    .find({ isGuest: { $ne: true }, role: { $ne: 'admin' }, ...filter }, { projection: { name: 1, emoji: 1, color: 1 } })
    .sort({ name: 1 })
    .toArray()
}
