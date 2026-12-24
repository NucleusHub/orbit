import { rightsOn } from './scope.js'
import { previewKind } from '../previews.js'

export const rawUrl = (id, token) => `/api/orbit/files/${id}/raw${token ? `?t=${token}` : ''}`

// `lock`: 'open' when the folder's password was given, 'closed' when it's needed.
export function serializeFile(f, req, prog = null, lock = null, sign) {
  const obj = f.toObject ? f.toObject() : { ...f }
  const { passwordHash, ...rest } = obj
  const base = {
    ...rest,
    shared: !!obj.groupId,
    preview: previewKind(obj.filename),
    ...rightsOn(obj, req.profile.profileId, req.gset),
    transcodeStatus: obj.transcodeStatus || 'none',
    ...(prog ? { transcodeProgress: prog.percent, transcodeEta: prog.eta } : {}),
  }
  if (passwordHash || lock === 'closed') {
    const { objectKey, ...hidden } = base
    return { ...hidden, protected: true }
  }
  return { ...base, url: rawUrl(obj._id, lock === 'open' ? sign(obj._id) : undefined) }
}
