import { createHash } from 'node:crypto'
import jwt from 'jsonwebtoken'

let secret = null
export const setTokenSecret = (value) => { secret = value }

const holds = (token, claim, id) => {
  try { return jwt.verify(String(token || ''), secret)?.[claim] === String(id) } catch { return false }
}

// Proof that the file's password was given.
export const signFileToken = (id) => jwt.sign({ fid: String(id) }, secret, { expiresIn: '6h' })
export const isUnlocked = (token, id) => holds(token, 'fid', id)

// Proof that someone who can see the file shared it, e.g. in a chat message.
export const signShareToken = (id) => jwt.sign({ share: String(id) }, secret)
export const isShared = (token, id) => holds(token, 'share', id)

// Names a lock without giving its salt away. A new password is a new lock, so old keys don't open it.
const lockName = (passwordHash) => createHash('sha256').update(passwordHash).digest('base64url').slice(0, 16)
// Keeps the header well under nginx's 8 KB; the oldest drop out first.
const MAX_LOCKS = 100

// The folder locks a profile has opened. The client sends it along, so each password is asked for once.
export function signFolderKey(profileId, opened, hashes) {
  const locks = [...new Set([...opened, ...hashes.map(lockName)])].slice(-MAX_LOCKS)
  return jwt.sign({ opener: String(profileId), locks }, secret, { expiresIn: '30d' })
}

export function readFolderKey(key, profileId) {
  return new Set(holds(key, 'opener', profileId) ? jwt.decode(key).locks : [])
}

export const isOpened = (req, passwordHash) => req.opened.has(lockName(passwordHash))
