import { ref } from 'vue'
import { api } from '../api/orbit.js'

const MAX_CONCURRENT = 4

// `target` says where files go: Orbit itself, or a drive.
export function useUpload(onComplete, target = api) {
  const uploads = ref([])

  function patch(id, changes) {
    uploads.value = uploads.value.map(u => (u.id === id ? { ...u, ...changes } : u))
  }

  async function uploadOne(file, folderId, folderError) {
    const id = Math.random().toString(36).slice(2)
    uploads.value = [...uploads.value, {
      id, filename: file.name, progress: 0, status: 'uploading',
      error: null, loaded: 0, total: file.size || 0, speed: 0, eta: null,
    }]

    const start = Date.now()
    let lastTime = start
    let lastLoaded = 0
    let speed = 0

    try {
      if (folderError) throw folderError
      const saved = await target.upload(file, folderId, (loaded, total) => {
        const now = Date.now()
        const dt = (now - lastTime) / 1000
        if (dt >= 0.25) {
          const inst = (loaded - lastLoaded) / dt
          speed = speed ? speed * 0.6 + inst * 0.4 : inst
          lastTime = now
          lastLoaded = loaded
        }
        const pct = total ? Math.round((loaded / total) * 100) : 0
        const eta = speed > 0 ? (total - loaded) / speed : null
        patch(id, { progress: pct, loaded, total, speed, eta })
      })

      patch(id, { progress: 100, status: 'done', eta: 0, speed: 0 })
      onComplete?.(saved)
      setTimeout(() => { uploads.value = uploads.value.filter(u => u.id !== id) }, 2500)
      return true
    } catch (e) {
      patch(id, { status: 'error', error: e.message })
      return false
    }
  }

  async function ensureFolderPath(segments, baseFolderId, cache) {
    let parentId = baseFolderId || null
    let key = ''
    for (const name of segments) {
      key = key ? `${key}/${name}` : name
      if (!cache.has(key)) {
        const folder = await target.createFolder(name, parentId)
        cache.set(key, folder._id)
      }
      parentId = cache.get(key)
    }
    return parentId
  }

  function toEntry(item) {
    if (item && item.file && typeof item.relativePath === 'string') {
      return { file: item.file, relativePath: item.relativePath }
    }
    return { file: item, relativePath: item.webkitRelativePath || item.name }
  }

  const dirOf = relativePath => relativePath.split('/').slice(0, -1).join('/')

  // `folders` are created even if nothing goes in them. Resolves to whether everything made it.
  async function uploadFiles(input, folderId, folders = []) {
    const entries = Array.from(input || []).map(toEntry).filter(e => e.file)
    if (!entries.length && !folders.length) return true

    const cache = new Map()
    const failed = new Map()
    const dirs = [...new Set([...folders, ...entries.map(e => dirOf(e.relativePath)).filter(Boolean)])]
      .sort((a, b) => a.split('/').length - b.split('/').length)

    for (const dir of dirs) {
      try {
        await ensureFolderPath(dir.split('/'), folderId, cache)
      } catch (e) {
        failed.set(dir, e)
      }
    }

    const tasks = entries.map(e => () => {
      const dir = dirOf(e.relativePath)
      return uploadOne(e.file, dir ? cache.get(dir) : folderId, failed.get(dir))
    })

    const done = await runPool(tasks, MAX_CONCURRENT)
    return !failed.size && done.every(Boolean)
  }

  async function runPool(tasks, limit) {
    let next = 0
    const results = []
    const worker = async () => {
      while (next < tasks.length) {
        const idx = next++
        results[idx] = await tasks[idx]()
      }
    }
    await Promise.all(Array.from({ length: Math.min(limit, tasks.length) }, worker))
    return results
  }

  function dismiss(id) {
    uploads.value = uploads.value.filter(u => u.id !== id)
  }

  return { uploads, uploadFiles, dismiss }
}
