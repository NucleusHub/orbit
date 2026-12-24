import { ref } from 'vue'
import { api } from '../api/orbit.js'

export function useFiles() {
  const folders = ref([])
  const files = ref([])
  const breadcrumbs = ref([])
  const canAdd = ref(true)
  const loading = ref(false)
  const error = ref(null)
  const currentFolderId = ref(null)
  const lockedFolderId = ref(null)

  // Only the newest listing may land; an older, slower one is dropped.
  let request = 0

  async function browse(folderId = null) {
    const mine = ++request
    loading.value = true
    error.value = null
    lockedFolderId.value = null
    currentFolderId.value = folderId
    try {
      const data = await api.browse(folderId)
      if (mine !== request) return
      folders.value = data.folders
      files.value = data.files.map(f => {
        if (f.protected && !f.url) {
          const cached = sessionStorage.getItem(`orbit:url:file:${f._id}`)
          if (cached) return { ...f, url: cached }
        }
        return f
      })
      breadcrumbs.value = data.breadcrumbs
      canAdd.value = data.canAdd !== false
    } catch (e) {
      if (mine !== request) return
      if (e.status === 401 && e.data?.locked) {
        lockedFolderId.value = folderId
        return
      }
      error.value = e.message
    } finally {
      if (mine === request) loading.value = false
    }
  }

  async function silentRefresh() {
    try {
      const mine = request
      const data = await api.browse(currentFolderId.value)
      if (mine !== request) return
      canAdd.value = data.canAdd !== false
      folders.value = data.folders
      files.value = data.files.map(f => {
        if (f.protected && !f.url) {
          const cached = sessionStorage.getItem(`orbit:url:file:${f._id}`)
          if (cached) return { ...f, url: cached }
        }
        return f
      })
    } catch {
    }
  }

  // Throws when the proof (a password) is refused.
  async function unlockFolder(folderId, proof) {
    await api.unlockFolder(folderId, proof)
    await browse(folderId)
  }

  function cancelFolderUnlock() {
    const parentId = breadcrumbs.value[breadcrumbs.value.length - 1]?._id ?? null
    lockedFolderId.value = null
    browse(parentId)
  }

  function unlockFileInList(fileId, url) {
    sessionStorage.setItem(`orbit:url:file:${fileId}`, url)
    files.value = files.value.map(f => f._id === fileId ? { ...f, url } : f)
  }

  function updateItem(type, updated) {
    if (type === 'folder') {
      const idx = folders.value.findIndex(f => f._id === updated._id)
      if (idx !== -1) folders.value[idx] = updated
    } else {
      const idx = files.value.findIndex(f => f._id === updated._id)
      if (idx !== -1) files.value[idx] = updated
    }
  }

  async function createFolder(name) {
    const folder = await api.createFolder(name, currentFolderId.value)
    folders.value = [...folders.value, folder].sort((a, b) => a.name.localeCompare(b.name))
  }

  async function renameFolder(id, name) {
    const updated = await api.renameFolder(id, name)
    const idx = folders.value.findIndex(f => f._id === id)
    if (idx !== -1) folders.value[idx] = updated
  }

  async function deleteFolder(id) {
    await api.deleteFolder(id)
    folders.value = folders.value.filter(f => f._id !== id)
  }

  async function renameFile(id, filename) {
    const updated = await api.renameFile(id, filename)
    const idx = files.value.findIndex(f => f._id === id)
    if (idx !== -1) files.value[idx] = { ...updated, url: files.value[idx].url }
  }

  async function deleteFile(id) {
    await api.deleteFile(id)
    files.value = files.value.filter(f => f._id !== id)
    sessionStorage.removeItem(`orbit:url:file:${id}`)
  }

  /// The server can't rewrite a file's bytes: upload the new text, then delete the old file.
  async function saveText(file, text) {
    const saved = await api.upload(new File([text], file.filename, { type: 'text/plain' }), file.folderId ?? null)
    await api.deleteFile(file._id)
    sessionStorage.removeItem(`orbit:url:file:${file._id}`)
    await browse(currentFolderId.value)
    return saved
  }

  return {
    folders, files, breadcrumbs, canAdd, loading, error, currentFolderId, lockedFolderId,
    browse, silentRefresh, unlockFolder, cancelFolderUnlock, unlockFileInList, updateItem,
    createFolder, renameFolder, deleteFolder, renameFile, deleteFile, saveText,
  }
}
