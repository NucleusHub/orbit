import Folder from '../models/Folder.js'

const MAX_DEPTH = 100

// The password hash guarding a folder: its own, or the nearest one above it.
export async function folderLock(folder, load = (id) => Folder.findById(id).select('parentId passwordHash').lean()) {
  let cur = folder
  for (let depth = 0; cur && depth < MAX_DEPTH; depth++) {
    if (cur.passwordHash) return cur.passwordHash
    cur = cur.parentId ? await load(cur.parentId) : null
  }
  return null
}

export async function fileLock(file) {
  if (file.passwordHash) return file.passwordHash
  if (!file.folderId) return null
  return folderLock(await Folder.findById(file.folderId).select('parentId passwordHash').lean())
}

// Ids of the folders that need a password, their own or one above, out of a flat list.
export function lockedFolderIds(folders) {
  const byId = new Map(folders.map((f) => [String(f._id), f]))
  const locked = new Set()
  for (const f of folders) {
    let cur = f
    for (let depth = 0; cur && depth < MAX_DEPTH; depth++) {
      if (cur.passwordHash) { locked.add(String(f._id)); break }
      cur = cur.parentId ? byId.get(String(cur.parentId)) : null
    }
  }
  return locked
}
