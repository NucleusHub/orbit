const BASE = '/api/orbit'

// The server's key to every folder opened in this tab. All requests carry it, so each password is asked for once.
const KEY = 'orbit:key'
function keepKey({ key, ...rest }) {
  if (key) sessionStorage.setItem(KEY, key)
  return rest
}

async function req(method, path, body) {
  const key = sessionStorage.getItem(KEY)
  const opts = { method, headers: key ? { 'X-Orbit-Key': key } : {} }
  if (body !== undefined) {
    opts.headers['Content-Type'] = 'application/json'
    opts.body = JSON.stringify(body)
  }
  const res = await fetch(`${BASE}${path}`, opts)
  if (!res.ok) {
    let data = {}
    try { data = await res.json() } catch {}
    const err = new Error(data.error || `HTTP ${res.status}`)
    err.status = res.status
    err.data = data
    throw err
  }
  return res.json()
}

export const api = {
  browse: (parentId) =>
    req('GET', `/folders/browse${parentId ? `?parentId=${parentId}` : ''}`),
  createFolder: (name, parentId) =>
    req('POST', '/folders', { name, parentId }),
  renameFolder: (id, name) =>
    req('PATCH', `/folders/${id}/rename`, { name }),
  deleteFolder: (id) =>
    req('DELETE', `/folders/${id}`),
  getAllFolders: () =>
    req('GET', '/folders/all'),
  search: (q) =>
    req('GET', `/folders/search?q=${encodeURIComponent(q)}`),
  moveFolder: (id, parentId) =>
    req('PATCH', `/folders/${id}/move`, { parentId }),
  moveFile: (id, folderId) =>
    req('PATCH', `/files/${id}/move`, { folderId }),
  // `proof` is what the person unlocks with: { password } today, Touch ID could be another.
  unlockFolder: (id, proof) =>
    req('POST', `/folders/${id}/unlock`, proof).then(keepKey),
  setFolderPassword: (id, password) =>
    req('PATCH', `/folders/${id}/password`, { password }),
  setFilePassword: (id, password) =>
    req('PATCH', `/files/${id}/password`, { password }),
  unlockFile: (id, proof) =>
    req('POST', `/files/${id}/unlock`, proof).then(keepKey),
  upload: (file, folderId, onProgress) =>
    new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest()
      xhr.upload.onprogress = e => {
        if (e.lengthComputable && onProgress) onProgress(e.loaded, e.total)
      }
      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) resolve(JSON.parse(xhr.responseText))
        else reject(new Error(`Upload failed: ${xhr.status} ${xhr.responseText}`))
      }
      xhr.onerror = () => reject(new Error('Network error during upload'))
      xhr.open('POST', `${BASE}/files/upload`)
      const fd = new FormData()
      fd.append('file', file)
      if (folderId) fd.append('folderId', folderId)
      xhr.send(fd)
    }),
  renameFile: (id, filename) =>
    req('PATCH', `/files/${id}/rename`, { filename }),
  deleteFile: (id) =>
    req('DELETE', `/files/${id}`),
  getTrash: () =>
    req('GET', '/trash'),
  restoreFromTrash: (type, id) =>
    req('POST', `/trash/${type}/${id}/restore`),
  deleteFromTrash: (type, id) =>
    req('DELETE', `/trash/${type}/${id}`),
  emptyTrash: () =>
    req('DELETE', '/trash'),
  transcodeFile: (id) =>
    req('POST', `/files/${id}/transcode`),
  convertAll: () =>
    req('POST', '/files/convert-all'),
  getSettings: () =>
    req('GET', '/settings'),
  saveSettings: (patch) =>
    req('PUT', '/settings', patch),
}
