import Folder from '../models/Folder.js'
import { foldersBelow } from '../trash.js'
import { matchingHashes, verifyPassword } from './password.js'
import { signFolderKey } from './fileTokens.js'

// What opens a lock. Touch ID on the web would be one more proof here (a passkey), answered with the same key.
export const isProof = (proof, passwordHash) => verifyPassword(proof?.password || '', passwordHash)

// The key to a folder whose password was just given, and to folders inside it that have the same one.
export async function keyTo(folder, req) {
  const inside = await Folder.find({ _id: { $in: await foldersBelow(folder._id) }, passwordHash: { $ne: null } }).select('passwordHash').lean()
  const same = await matchingHashes(req.body.password || '', inside.map((f) => f.passwordHash))
  return signFolderKey(req.profile.profileId, req.opened, [...same, folder.passwordHash])
}
