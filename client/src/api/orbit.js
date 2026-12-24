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

function sendFile(path, file, onProgress, fields = {}) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.upload.onprogress = e => {
      if (e.lengthComputable && onProgress) onProgress(e.loaded, e.total)
    }
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) resolve(JSON.parse(xhr.responseText))
      else reject(new Error(`Upload failed: ${xhr.status} ${xhr.responseText}`))
    }
    xhr.onerror = () => reject(new Error('Network error during upload'))
    xhr.open('POST', `${BASE}${path}`)
    const fd = new FormData()
    fd.append('file', file)
    for (const [key, value] of Object.entries(fields)) fd.append(key, value)
    xhr.send(fd)
  })
}

// The server answers with a line of JSON per progress step, then the stored file or an error.
async function copyToOrbit(path, body, onProgress) {
  const res = await fetch(`${BASE}${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `HTTP ${res.status}`)
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
  let rest = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (done) throw new Error('The connection was lost before the copy finished')
    const lines = (rest + value).split('\n')
    rest = lines.pop()
    for (const line of lines.map(l => JSON.parse(l))) {
      if (line.error) throw new Error(line.error)
      if (line.file) return line.file
      onProgress?.(line.loaded, line.total)
    }
  }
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
    sendFile('/files/upload', file, onProgress, folderId ? { folderId } : {}),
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
  getDrives: () =>
    req('GET', '/drives'),
  getDrivePeople: () =>
    req('GET', '/drives/people'),
  setDriveMembers: (id, members) =>
    req('PUT', `/drives/${id}/members`, { members }),
  copyFromDrive: (id, path, folderId, move, onProgress) =>
    copyToOrbit(`/drives/${id}/to-orbit`, { path, folderId, move }, onProgress),
  tidyDriveFolder: (id, path) =>
    req('POST', `/drives/${id}/tidy`, { path }),
  getSharedFolders: () =>
    req('GET', '/groups/shared'),
  getGroupAccess: (id) =>
    req('GET', `/groups/${id}/access`),
  setGroupAccess: (id, members) =>
    req('PUT', `/groups/${id}/access`, { members }),
  browseDrive: (id, path) =>
    req('GET', `/drives/${id}/browse?path=${encodeURIComponent(path)}`),
  createDriveFolder: (id, path, name, reuse = false) =>
    req('POST', `/drives/${id}/folders`, { path, name, reuse }),
  changeDriveItem: (id, change) =>
    req('PATCH', `/drives/${id}/item`, change),
  deleteDriveItem: (id, path) =>
    req('DELETE', `/drives/${id}/item?path=${encodeURIComponent(path)}`),
  uploadToDrive: (id, path, file, onProgress) =>
    sendFile(`/drives/${id}/upload?path=${encodeURIComponent(path)}`, file, onProgress),
}
