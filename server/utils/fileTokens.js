import jwt from 'jsonwebtoken'
import mongoose from 'mongoose'
import { loadJwtSecret } from '../core/server/auth.js'

let secret = null

// Call once the database is connected; without JWT_SECRET the shared secret lives there.
export async function loadFileTokenSecret() {
  secret = await loadJwtSecret(mongoose.connection.db)
}

const holds = (token, claim, id) => {
  try { return jwt.verify(String(token || ''), secret)?.[claim] === String(id) } catch { return false }
}

// Proof that the file's password was given.
export const signFileToken = (id) => jwt.sign({ fid: String(id) }, secret, { expiresIn: '6h' })
export const isUnlocked = (token, id) => holds(token, 'fid', id)

// Proof that someone who can see the file shared it, e.g. in a chat message.
export const signShareToken = (id) => jwt.sign({ share: String(id) }, secret)
export const isShared = (token, id) => holds(token, 'share', id)
