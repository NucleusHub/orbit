import Folder from '../models/Folder.js'

export const MAX_DEPTH = 100

// The folder whose password guards this one: itself, or the nearest one above it.
export async function lockingFolder(folder, load = (id) => Folder.findById(id).select('parentId passwordHash').lean()) {
  let cur = folder
  for (let depth = 0; cur && depth < MAX_DEPTH; depth++) {
    if (cur.passwordHash) return cur
    cur = cur.parentId ? await load(cur.parentId) : null
  }
  return null
}

export const folderLock = async (folder, load) => (await lockingFolder(folder, load))?.passwordHash ?? null

export async function fileLock(file) {
  if (file.passwordHash) return file.passwordHash
  if (!file.folderId) return null
  return folderLock(await Folder.findById(file.folderId).select('parentId passwordHash').lean())
}

// The password hash guarding each folder that has one, its own or one above, out of a flat list.
export function folderLocks(folders) {
  const byId = new Map(folders.map((f) => [String(f._id), f]))
  const locked = new Map()
  for (const f of folders) {
    let cur = f
    for (let depth = 0; cur && depth < MAX_DEPTH; depth++) {
      if (cur.passwordHash) { locked.set(String(f._id), cur.passwordHash); break }
      cur = cur.parentId ? byId.get(String(cur.parentId)) : null
    }
  }
  return locked
}
