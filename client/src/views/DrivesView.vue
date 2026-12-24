<script setup>
import { ref, computed, watch, onUnmounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import AppSidebar from '@core/AppSidebar.vue'
import AppHeader from '@core/AppHeader.vue'
import TemplateModal from '@core/TemplateModal.vue'
import SelectionToolbar from '@core/SelectionToolbar.vue'
import { useI18n } from '@core/useI18n.js'
import { Icon, Spinner } from '@core/icons'
import Breadcrumbs from '../components/Breadcrumbs.vue'
import FileBrowser from '../components/FileBrowser.vue'
import UploadProgress from '../components/UploadProgress.vue'
import CreateFolderModal from '../components/CreateFolderModal.vue'
import FilePreviewModal from '../components/FilePreviewModal.vue'
import AccessModal from '../components/AccessModal.vue'
import MoveModal from '../components/MoveModal.vue'
import DriveMoveModal from '../components/DriveMoveModal.vue'
import { useUpload } from '../composables/useUpload.js'
import { useDnd } from '../composables/useDnd.js'
import { readDataTransferEntries } from '../utils/dropEntries.js'
import { formatSize } from '../utils/fileType.js'
import { DRIVE_ICON, TO_ORBIT_ICON } from '../utils/driveIcon.js'
import { api } from '../api/orbit.js'
import FolderPlusIcon from '@/assets/icons/folder-plus.svg?component'
import ArrowUpTrayIcon from '@/assets/icons/arrow-up-tray.svg?component'

const { t } = useI18n()
const { isDragging } = useDnd()
const route = useRoute()
const router = useRouter()

// Paths on a drive are relative, so '/' is free to stand for the list of drives.
const LIST = '/'
const POLL_MS = 10_000

const sidebarOpen = ref(false)
const viewMode = ref(localStorage.getItem('orbit:viewMode') || 'grid')
watch(viewMode, (v) => localStorage.setItem('orbit:viewMode', v))

const admin = ref(false)
const drives = ref([])
const drive = ref(null)
const folders = ref([])
const files = ref([])
const loading = ref(true)
const error = ref('')
const problem = ref('')

const driveId = computed(() => String(route.params.id || ''))
const path = computed(() => String(route.query.path || ''))
// What this person may do here; nothing while another drive is still loading.
const rights = ref({})
const can = computed(() => (drive.value?.id === driveId.value ? rights.value : {}))

let request = 0
async function load(silent = false) {
  const mine = ++request
  if (!silent) loading.value = true
  try {
    if (driveId.value) {
      const found = await api.browseDrive(driveId.value, path.value)
      if (mine !== request) return
      drive.value = found.drive
      rights.value = found.can
      folders.value = found.folders
      files.value = found.files
    } else {
      const found = await api.getDrives()
      if (mine !== request) return
      drive.value = null
      admin.value = found.admin
      drives.value = found.drives
    }
    error.value = ''
  } catch (e) {
    if (mine === request) error.value = e.message
  } finally {
    if (mine === request) loading.value = false
  }
}
watch([driveId, path], () => {
  selection.value = []
  problem.value = ''
  previewFile.value = null
  load()
})

// Drives come and go while the list is open.
const poll = setInterval(() => { if (!driveId.value && !document.hidden) load(true) }, POLL_MS)
onUnmounted(() => clearInterval(poll))

const crumbs = computed(() => {
  const list = [{ _id: LIST, name: t('orbit.drives.title') }]
  if (!drive.value) return list
  list.push({ _id: '', name: drive.value.name })
  const parts = path.value.split('/').filter(Boolean)
  parts.forEach((name, i) => list.push({ _id: parts.slice(0, i + 1).join('/'), name }))
  return list
})
const parentPath = computed(() => (path.value ? path.value.split('/').slice(0, -1).join('/') : LIST))

function navigate(target) {
  if (target === null) router.push('/')
  else if (target === LIST) router.push('/drives')
  else router.push({ path: `/drives/${driveId.value}`, query: target ? { path: target } : {} })
}

const accessFor = ref(null)

const previewFile = ref(null)
const creatingFolder = ref(false)
const renaming = ref(null)
const moving = ref([])
const deleting = ref([])
const selection = ref([])

const nameOf = ({ type, item }) => (type === 'file' ? item.filename : item.name)

function toggleSelect(type, item) {
  const rest = selection.value.filter((s) => !(s.type === type && s.item._id === item._id))
  selection.value = rest.length < selection.value.length ? rest : [...selection.value, { type, item }]
}
const selectionActions = computed(() => [
  { key: 'copy', label: t('orbit.drives.copyToOrbit'), icon: TO_ORBIT_ICON },
  ...(can.value.change ? [{ key: 'move', label: t('orbit.selection.move'), icon: 'M7.5 21 3 16.5m0 0L7.5 12M3 16.5h13.5m0-13.5L21 7.5m0 0L16.5 12M21 7.5H7.5' }] : []),
  ...(can.value.delete ? [{ key: 'delete', label: t('orbit.selection.delete'), iconTrash: true, danger: true }] : []),
])
function onSelectionAction(key) {
  if (key === 'copy') toOrbit.value = { list: [...selection.value], move: false }
  else if (key === 'move') moving.value = [...selection.value]
  else deleting.value = [...selection.value]
}

// One at a time, so a drive that stops answering fails once. What did go through still shows.
async function change(list, action) {
  problem.value = ''
  try {
    for (const entry of list) await action(entry)
  } catch (e) {
    problem.value = e.message
  }
  selection.value = []
  await load(true)
}

function onRename(id, name) {
  return change([id], () => api.changeDriveItem(driveId.value, { path: id, name }))
}
function onRenameSubmit(name) {
  const id = renaming.value._id
  renaming.value = null
  onRename(id, name)
}
function moveTo(list, folder) {
  return change(list, ({ item }) => api.changeDriveItem(driveId.value, { path: item._id, folder }))
}
function onMove(folder) {
  const list = moving.value
  moving.value = []
  moveTo(list, folder)
}
function onDropOnFolder({ id, targetId }) {
  if (can.value.change && targetId !== LIST) moveTo([{ item: { _id: id } }], targetId)
}
function onDelete() {
  const list = deleting.value
  deleting.value = []
  change(list, ({ item }) => api.deleteDriveItem(driveId.value, item._id))
}
function onCreateFolder(name) {
  creatingFolder.value = false
  change([name], () => api.createDriveFolder(driveId.value, path.value, name))
}

// The destination carries its drive, so a running upload isn't redirected by opening another one.
const { uploads, uploadFiles, dismiss } = useUpload(() => load(true), {
  upload: (file, to, onProgress) => api.uploadToDrive(to.drive, to.path, file, onProgress),
  createFolder: async (name, to) => {
    const made = await api.createDriveFolder(to.drive, to.path, name, true)
    return { _id: { drive: to.drive, path: made._id } }
  },
})
const upload = (entries) => uploadFiles(entries, { drive: driveId.value, path: path.value })

// Goes through the same queue as uploads, so it shows the same progress and recreates folders the same way.
const { uploads: copies, uploadFiles: copyFiles, dismiss: dismissCopy } = useUpload(undefined, {
  upload: ({ from, path: source, move }, folderId, onProgress) => api.copyFromDrive(from, source, folderId, move, onProgress),
  createFolder: api.createFolder,
})
const toOrbit = ref(null)

async function collect(from, folder, name, move, out) {
  out.folders.push(name)
  const found = await api.browseDrive(from, folder)
  for (const f of found.files) out.files.push({ file: { name: f.filename, size: f.size, from, path: f._id, move }, relativePath: `${name}/${f.filename}` })
  for (const f of found.folders) await collect(from, f._id, `${name}/${f.name}`, move, out)
}

async function onToOrbit(folderId) {
  const { list, move } = toOrbit.value
  const from = driveId.value
  toOrbit.value = null
  selection.value = []
  problem.value = ''
  try {
    const out = { files: [], folders: [] }
    for (const { type, item } of list) {
      if (type === 'folder') await collect(from, item._id, item.name, move, out)
      else out.files.push({ file: { name: item.filename, size: item.size, from, path: item._id, move }, relativePath: item.filename })
    }
    const complete = await copyFiles(out.files, folderId, out.folders)
    if (!move) return
    if (complete) for (const { type, item } of list) if (type === 'folder') await api.tidyDriveFolder(from, item._id)
  } catch (e) {
    problem.value = e.message
  }
  if (move) load(true)
}

const fileInput = ref(null)
function onFileInput(e) {
  if (e.target.files.length) upload(e.target.files)
  e.target.value = ''
}
function onDragover(e) {
  if (!isDragging.value && can.value.add) e.preventDefault()
}
async function onDrop(e) {
  if (isDragging.value || !can.value.add || e.target.closest('[data-upload-zone]')) return
  e.preventDefault()
  const entries = await readDataTransferEntries(e.dataTransfer)
  if (entries.length) upload(entries)
}

load()
</script>

<template>
  <div class="min-h-screen" @dragover="onDragover" @drop="onDrop">
    <AppSidebar :open="sidebarOpen" @close="sidebarOpen = false" />
    <input ref="fileInput" type="file" multiple class="hidden" @change="onFileInput" />

    <AppHeader>
      <template #left>
        <button
          class="cursor-pointer p-2 -ml-1 rounded-xl text-slate-400 dark:text-slate-500 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-black/5 dark:hover:bg-white/8 transition-colors"
          :aria-label="t('orbit.toolbar.openNav')"
          @click="sidebarOpen = true"
        >
          <Icon name="menu" class="w-5 h-5" />
        </button>
      </template>
      <template #right>
        <button
          v-if="drive"
          class="cursor-pointer px-3 py-1.5 text-sm font-medium text-slate-700 dark:text-slate-300 bg-black/5 dark:bg-white/8 hover:bg-black/8 dark:hover:bg-white/12 rounded-xl transition-colors"
          @click="viewMode = viewMode === 'grid' ? 'list' : 'grid'"
        >
          {{ viewMode === 'grid' ? t('orbit.toolbar.listView') : t('orbit.toolbar.gridView') }}
        </button>
        <template v-if="can.add">
          <button
            class="cursor-pointer flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium text-slate-700 dark:text-slate-300 bg-black/5 dark:bg-white/8 hover:bg-black/8 dark:hover:bg-white/12 rounded-xl transition-colors"
            :aria-label="t('orbit.toolbar.newFolder')"
            @click="creatingFolder = true"
          >
            <FolderPlusIcon class="w-4 h-4 shrink-0" />
            <span class="hidden sm:inline">{{ t('orbit.toolbar.newFolder') }}</span>
          </button>
          <button
            class="cursor-pointer flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium text-white bg-indigo-600 hover:bg-indigo-500 rounded-xl transition-colors"
            :aria-label="t('orbit.toolbar.upload')"
            @click="fileInput.click()"
          >
            <ArrowUpTrayIcon class="w-4 h-4 shrink-0" />
            <span class="hidden sm:inline">{{ t('orbit.toolbar.upload') }}</span>
          </button>
        </template>
      </template>
    </AppHeader>

    <Breadcrumbs :crumbs="crumbs" @navigate="navigate">
      <template v-if="drive?.readOnly" #actions>
        <span class="px-2 py-1 text-xs font-medium rounded-lg text-amber-600 dark:text-amber-400 bg-amber-500/10">{{ t('orbit.drives.readOnly') }}</span>
      </template>
    </Breadcrumbs>

    <main class="px-4 md:px-6 pt-6 pb-24">
      <p v-if="problem" role="alert" class="mb-4 px-4 py-2.5 text-sm rounded-xl text-red-600 dark:text-red-400 bg-red-500/10">{{ problem }}</p>

      <div v-if="loading" class="flex items-center justify-center py-20">
        <Spinner class="w-8 h-8 text-indigo-500 animate-spin" />
      </div>

      <div v-else-if="error" class="flex flex-col items-center justify-center py-20 gap-3 text-center">
        <Icon name="infoDot" class="w-12 h-12 text-red-400" :sw="1.5" />
        <p class="text-sm text-slate-500 dark:text-slate-400">{{ error }}</p>
        <button class="cursor-pointer text-sm text-indigo-600 dark:text-indigo-400 hover:underline" @click="load()">{{ t('orbit.error.tryAgain') }}</button>
      </div>

      <template v-else-if="!driveId">
        <p v-if="!drives.length" class="py-20 text-center text-sm text-slate-400 dark:text-slate-500">
          {{ admin ? t('orbit.drives.emptyAdmin') : t('orbit.drives.empty') }}
        </p>
        <div v-else class="grid gap-3" style="grid-template-columns: repeat(auto-fill, minmax(min(280px, 100%), 1fr))">
          <div
            v-for="d in drives"
            :key="d.id"
            class="flex flex-col gap-3 p-4 rounded-2xl border border-slate-200 dark:border-white/10 bg-white/60 dark:bg-white/5"
          >
            <button class="cursor-pointer flex items-center gap-3 text-left" @click="router.push(`/drives/${d.id}`)">
              <span class="w-12 h-12 shrink-0 rounded-2xl bg-indigo-500/10 dark:bg-indigo-500/20 flex items-center justify-center">
                <svg class="w-6 h-6 text-indigo-500" fill="none" stroke="currentColor" stroke-width="1.5" viewBox="0 0 24 24">
                  <path stroke-linecap="round" stroke-linejoin="round" :d="DRIVE_ICON" />
                </svg>
              </span>
              <span class="min-w-0 flex-1">
                <span class="block truncate text-sm font-medium text-slate-900 dark:text-white">{{ d.name }}</span>
                <span class="block truncate text-xs text-slate-400 dark:text-slate-500">
                  <template v-if="d.size">{{ t('orbit.drives.space', { free: formatSize(d.free), size: formatSize(d.size) }) }}</template>
                  <template v-if="d.readOnly"> · {{ t('orbit.drives.readOnly') }}</template>
                </span>
              </span>
            </button>
            <div v-if="admin" class="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
              <template v-if="d.assignable">
                <span class="flex-1">{{ Object.keys(d.members).length ? t('orbit.drives.assigned', { count: Object.keys(d.members).length }) : t('orbit.drives.onlyAdmins') }}</span>
                <button
                  class="cursor-pointer shrink-0 px-3 py-1.5 font-medium rounded-lg text-indigo-600 dark:text-indigo-300 bg-indigo-500/10 hover:bg-indigo-500/20 transition-colors"
                  @click="accessFor = d"
                >
                  {{ t('orbit.drives.assign') }}
                </button>
              </template>
              <span v-else>{{ t('orbit.drives.notAssignable') }}</span>
            </div>
          </div>
        </div>
      </template>

      <template v-else>
        <FileBrowser
          :folders="folders"
          :files="files"
          :view-mode="viewMode"
          :parent-folder-id="parentPath"
          :uploadable="!!can.add"
          :selection="selection"
          @open-folder="navigate"
          @rename-folder="onRename"
          @rename-folder-request="renaming = $event"
          @delete-folder="deleting = [{ type: 'folder', item: $event }]"
          @move-folder="moving = [{ type: 'folder', item: $event }]"
          @rename-file="onRename"
          @rename-file-request="renaming = $event"
          @delete-file="deleting = [{ type: 'file', item: $event }]"
          @preview-file="previewFile = $event"
          @move-file="moving = [{ type: 'file', item: $event }]"
          @move-to="onDropOnFolder"
          @upload="upload"
          @toggle-select="toggleSelect"
          @to-orbit="(type, item, move) => { toOrbit = { list: [{ type, item }], move } }"
        />
        <p v-if="!can.add && !folders.length && !files.length" class="py-10 text-center text-sm text-slate-400 dark:text-slate-500">{{ t('orbit.drives.emptyFolder') }}</p>
      </template>
    </main>

    <SelectionToolbar
      :show="selection.length > 0"
      :count="selection.length"
      :label="t('orbit.selection.count', { count: selection.length })"
      :actions="selectionActions"
      :clear-title="t('orbit.selection.clear')"
      @action="onSelectionAction"
      @clear="selection = []"
    />
    <UploadProgress :uploads="[...uploads, ...copies]" @dismiss="id => { dismiss(id); dismissCopy(id) }" />

    <CreateFolderModal
      :show="creatingFolder"
      :title="t('orbit.folder.newTitle')"
      :confirm-label="t('orbit.folder.create')"
      @create="onCreateFolder"
      @cancel="creatingFolder = false"
    />
    <CreateFolderModal
      :show="!!renaming"
      :title="t('orbit.rename.title', { name: renaming?.filename || renaming?.name })"
      :initial-value="renaming?.filename || renaming?.name"
      :confirm-label="t('orbit.action.rename')"
      @create="onRenameSubmit"
      @cancel="renaming = null"
    />
    <DriveMoveModal :items="moving" :drive="drive" :from="path" @move="onMove" @cancel="moving = []" />
    <TemplateModal
      :show="!!deleting.length"
      :title="t('orbit.trash.deleteTitle')"
      :message="deleting.length > 1
        ? t('orbit.drives.deleteManyMsg', { count: deleting.length })
        : (deleting.length ? t('orbit.drives.deleteMsg', { name: nameOf(deleting[0]) }) : '')"
      :confirm-label="t('orbit.trash.deleteForever')"
      :cancel-label="t('core.button.cancel')"
      @confirm="onDelete"
      @cancel="deleting = []"
    />
    <FilePreviewModal :file="previewFile" @close="previewFile = null" />
    <MoveModal
      :show="!!toOrbit"
      :item="toOrbit ? { name: toOrbit.list.map(nameOf).join(', ') } : null"
      current-folder-id="none"
      :title="toOrbit?.move ? t('orbit.drives.moveToOrbit') : t('orbit.drives.copyToOrbit')"
      :confirm-label="toOrbit?.move ? t('orbit.move.here') : t('orbit.drives.copyHere')"
      @move="onToOrbit"
      @cancel="toOrbit = null"
    />
    <AccessModal
      :show="!!accessFor"
      pick
      :title="t('orbit.access.title', { name: accessFor?.name })"
      :description="t('orbit.drives.accessDesc')"
      :load="async () => ({ people: await api.getDrivePeople(), members: accessFor.members })"
      :save="members => api.setDriveMembers(accessFor.id, members)"
      @close="accessFor = null; load(true)"
    />
  </div>
</template>
