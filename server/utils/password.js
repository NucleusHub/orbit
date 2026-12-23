import { randomBytes, scrypt, scryptSync, timingSafeEqual } from 'crypto'
import { promisify } from 'util'

const scryptAsync = promisify(scrypt)

export function hashPassword(password) {
  const salt = randomBytes(16).toString('hex')
  const hash = scryptSync(password, salt, 64).toString('hex')
  return `${salt}:${hash}`
}

export function verifyPassword(password, stored) {
  try {
    const [salt, hash] = stored.split(':')
    const derived = scryptSync(password, salt, 64)
    return timingSafeEqual(derived, Buffer.from(hash, 'hex'))
  } catch {
    return false
  }
}

// The hashes this password fits. Off the main thread, since there can be many.
export async function matchingHashes(password, hashes) {
  const fits = await Promise.all(hashes.map(async (stored) => {
    const [salt, hash] = stored.split(':')
    return timingSafeEqual(await scryptAsync(password, salt, 64), Buffer.from(hash, 'hex'))
  }))
  return hashes.filter((_, i) => fits[i])
}

// Header values arrive as latin1, while clients may send the password's UTF-8 bytes.
export function verifyHeaderPassword(header, stored) {
  if (!header) return false
  const raw = String(header)
  const utf8 = Buffer.from(raw, 'latin1').toString('utf8')
  return verifyPassword(utf8, stored) || (utf8 !== raw && verifyPassword(raw, stored))
}
