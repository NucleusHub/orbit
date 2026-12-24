<script setup>
import { ref, computed, watch, onMounted, onUnmounted, defineAsyncComponent } from 'vue'
import ArchiveList from './ArchiveList.vue'
import { getFileTypeInfo, canConvertMedia, formatEta, isEditableTextFile, textExtension, previewUrl } from '../utils/fileType.js'
import { api } from '../api/orbit.js'
import { useI18n } from '@core/useI18n.js'
import { Icon, Spinner } from '@core/icons'
import HelpCircleIcon from '@/assets/icons/help-circle.svg?component'

const { t } = useI18n()

const TextView = defineAsyncComponent(() => import('./TextView.vue'))

// Larger files open read-only, and only their beginning.
const MAX_EDIT_BYTES = 1_000_000

const props = defineProps({
  file: { type: Object, default: null },
  saving: { type: Boolean, default: false },
  saveError: { type: String, default: null },
})
const emit = defineEmits(['close', 'transcode', 'save'])

const converting = computed(() => ['pending', 'processing'].includes(props.file?.transcodeStatus))
const canConvert = computed(() => canConvertMedia(props.file))
const convertText = computed(() => {
  if (props.file?.transcodeStatus === 'pending') return t('orbit.transcode.queued')
  const p = props.file?.transcodeProgress
  const eta = formatEta(props.file?.transcodeEta)
  if (p == null) return t('orbit.transcode.converting')
  const base = `${t('orbit.transcode.converting')} ${p}%`
  return eta ? `${base} · ${eta}` : base
})

// What the text view shows; for an editable file, the draft the user is changing.
const textContent = ref(null)
const savedText = ref(null)
const editable = ref(false)
const textLoading = ref(false)
const textError = ref(false)
const textCut = ref(false)
const mediaError = ref(false)
const dirty = computed(() => editable.value && savedText.value !== null && textContent.value !== savedText.value)

// A preview the server makes: nothing until it's ready, then its address, or an archive's listing.
const made = ref(null)
const making = ref(false)
const makeError = ref(false)

const previewType = computed(() => {
  if (props.file?.preview) return props.file.preview
  if (textExtension(props.file?.filename)) return 'text'
  const mime = props.file?.mimeType || ''
  if (mime.startsWith('image/')) return 'image'
  if (mime.startsWith('video/')) return 'video'
  if (mime.startsWith('audio/')) return 'audio'
  if (mime === 'application/pdf') return 'pdf'
  if (
    mime.startsWith('text/') ||
    mime.includes('json') ||
    mime.includes('javascript') ||
    mime.includes('typescript') ||
    mime.includes('xml') ||
    mime.includes('yaml')
  ) return 'text'
  return 'other'
})

const view = computed(() => (mediaError.value || makeError.value ? 'other' : making.value ? 'making' : previewType.value))
const shownUrl = computed(() => (props.file?.preview ? made.value : props.file?.url))

const typeInfo = computed(() => getFileTypeInfo(props.file?.mimeType))

let loadToken = 0
async function loadMade(file) {
  const token = ++loadToken
  made.value = null
  makeError.value = false
  making.value = true
  try {
    const url = previewUrl(file)
    // HEAD: wait until it's ready, and let the image or PDF viewer do the download.
    const res = await fetch(url, { method: file.preview === 'archive' ? 'GET' : 'HEAD' })
    if (!res.ok) throw new Error(res.statusText)
    const result = file.preview === 'archive' ? await res.json() : url
    if (token === loadToken) made.value = result
  } catch {
    if (token === loadToken) makeError.value = true
  } finally {
    if (token === loadToken) making.value = false
  }
}

async function loadText(file) {
  const token = ++loadToken
  textContent.value = null
  savedText.value = null
  editable.value = false
  textError.value = false
  textCut.value = file.size > MAX_EDIT_BYTES
  textLoading.value = true
  try {
    const wantsEdit = isEditableTextFile(file)
    // Face ID locks live on the server and would be lost when the file is replaced, so check them first.
    const [res, settings] = await Promise.all([
      fetch(file.url, textCut.value ? { headers: { Range: `bytes=0-${MAX_EDIT_BYTES - 1}` } } : {}),
      wantsEdit ? api.getSettings().catch(() => null) : null,
    ])
    // An error page must never become the text that gets saved over the file.
    if (!res.ok) throw new Error(res.statusText)
    const bytes = await res.arrayBuffer()
    if (token !== loadToken) return
    let text
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes, { stream: textCut.value })
      editable.value = wantsEdit && !textCut.value && !settings?.faceIdLocks?.[file._id] && bytes.byteLength <= MAX_EDIT_BYTES
    } catch {
      // Not UTF-8: saving would rewrite its characters, so it stays read-only. Old Czech files use windows-1250.
      const utf16 = { 'fe,ff': 'utf-16be', 'ff,fe': 'utf-16le' }[[...new Uint8Array(bytes.slice(0, 2))].map((b) => b.toString(16)).join()]
      text = new TextDecoder(utf16 || 'windows-1250').decode(bytes)
    }
    textContent.value = text
    savedText.value = editable.value ? text : null
  } catch {
    if (token === loadToken) textError.value = true
  } finally {
    if (token === loadToken) textLoading.value = false
  }
}

watch(() => props.file, (file, prev) => {
  mediaError.value = false
  if (file?.preview) {
    if (file._id !== prev?._id || file.url !== prev?.url) loadMade(file)
    return
  }
  making.value = false
  makeError.value = false
  if (file && previewType.value === 'text') {
    // A refresh of the same file keeps unsaved edits.
    if (file._id === prev?._id && dirty.value) return
    loadText(file)
  } else {
    loadToken++
    textContent.value = null
    savedText.value = null
    editable.value = false
    textError.value = false
  }
}, { immediate: true })

function requestClose() {
  if (dirty.value && !window.confirm(t('orbit.preview.discardConfirm'))) return
  emit('close')
}

function save() {
  if (dirty.value && !props.saving) emit('save', { file: props.file, text: textContent.value })
}

function onKey(e) {
  if (e.key === 'Escape') requestClose()
}
onMounted(() => document.addEventListener('keydown', onKey))
onUnmounted(() => document.removeEventListener('keydown', onKey))
</script>

<template>
  <Teleport to="body">
    <Transition name="preview-fade">
      <div v-if="file" class="fixed inset-0 z-50 flex flex-col bg-black/85 backdrop-blur-sm">
        <div class="flex items-center gap-3 px-4 h-14 bg-black/40 border-b border-white/10 shrink-0">
          <button
            @click="requestClose"
            class="cursor-pointer p-2 rounded-xl text-white/60 hover:text-white hover:bg-white/10 transition-colors shrink-0"
            :title="t('orbit.preview.close')"
          >
            <Icon name="close" class="w-5 h-5" />
          </button>

          <span class="flex-1 text-sm font-medium text-white truncate">{{ file.filename }}</span>

          <span
            v-if="converting"
            class="flex items-center gap-1.5 px-3 py-1.5 text-sm text-white/80 bg-white/10 rounded-xl shrink-0"
            :title="t('orbit.transcode.tooltip')"
          >
            <Spinner class="w-4 h-4 animate-spin" />
            <span class="hidden sm:inline">{{ convertText }}</span>
          </span>
          <button
            v-else-if="canConvert"
            @click.stop="$emit('transcode', file)"
            class="cursor-pointer flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium text-white/80 hover:text-white bg-white/10 hover:bg-white/20 rounded-xl transition-colors shrink-0"
            :title="t('orbit.transcode.tooltip')"
          >
            <HelpCircleIcon class="w-4 h-4" />
            <span class="hidden sm:inline">{{ t('orbit.transcode.convert') }}</span>
          </button>

          <button
            v-if="dirty"
            @click.stop="save"
            :disabled="saving"
            class="cursor-pointer flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium text-white bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 rounded-xl transition-colors shrink-0"
          >
            {{ t('core.button.save') }}
          </button>

          <a
            :href="file.url"
            :download="file.filename"
            class="group cursor-pointer flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium text-white/80 hover:text-white bg-white/10 hover:bg-white/20 rounded-xl transition-colors shrink-0"
            @click.stop
          >
            <Icon name="download" class="w-4 h-4" />
            {{ t('orbit.action.download') }}
          </a>
        </div>

        <div class="flex-1 overflow-hidden flex items-center justify-center p-4" @click.self="requestClose">
          <div v-if="view === 'making'" class="flex flex-col items-center gap-4" @click.stop>
            <Spinner class="w-8 h-8 text-indigo-400 animate-spin" />
            <p class="text-sm text-white/60">{{ t('orbit.preview.making') }}</p>
          </div>

          <ArchiveList v-else-if="view === 'archive'" :listing="made" @click.stop />

          <img
            v-else-if="view === 'image'"
            :src="shownUrl"
            :alt="file.filename"
            class="max-h-full max-w-full object-contain rounded-lg shadow-2xl select-none"
            @error="mediaError = true"
            @click.stop
          />

          <video
            v-else-if="view === 'video'"
            :src="file.url"
            controls
            autoplay
            class="max-h-full max-w-full rounded-lg shadow-2xl"
            @error="mediaError = true"
            @click.stop
          />

          <div v-else-if="view === 'audio'" class="flex flex-col items-center gap-6 w-full max-w-md" @click.stop>
            <div class="w-24 h-24 rounded-2xl flex items-center justify-center" :class="typeInfo.bg">
              <svg class="w-12 h-12" :class="typeInfo.color" fill="none" stroke="currentColor" stroke-width="1.5" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" :d="typeInfo.icon" />
              </svg>
            </div>
            <p class="text-white font-medium text-center truncate w-full px-4">{{ file.filename }}</p>
            <audio :src="file.url" controls autoplay class="w-full" @error="mediaError = true" />
          </div>

          <iframe
            v-else-if="view === 'pdf'"
            :src="shownUrl"
            class="w-full h-full rounded-lg shadow-2xl bg-white"
            @click.stop
          />

          <div v-else-if="view === 'text'" class="w-full h-full flex flex-col rounded-lg overflow-hidden shadow-2xl" @click.stop>
            <div class="flex items-center gap-2 px-4 py-2.5 bg-slate-800 border-b border-white/10 shrink-0">
              <span class="text-xs font-mono text-slate-400">{{ file.filename }}</span>
              <span v-if="saveError" class="ml-auto text-xs text-red-400">{{ saveError }}</span>
            </div>
            <div class="flex-1 overflow-auto bg-slate-900">
              <div v-if="textLoading" class="flex items-center justify-center h-full">
                <Spinner class="w-6 h-6 text-indigo-400 animate-spin" />
              </div>
              <p v-else-if="textError" class="p-6 text-sm text-red-400">{{ t('orbit.preview.loadError') }}</p>
              <textarea
                v-else-if="editable"
                v-model="textContent"
                spellcheck="false"
                class="w-full h-full min-h-full p-6 text-xs text-slate-200 font-mono leading-relaxed bg-transparent resize-none focus:outline-none"
              />
              <template v-else-if="textContent !== null">
                <p v-if="textCut" class="px-6 pt-4 text-xs text-amber-300">{{ t('orbit.preview.textCut') }}</p>
                <TextView :text="textContent" :ext="textExtension(file.filename) || ''" />
              </template>
            </div>
          </div>

          <div v-else class="flex flex-col items-center gap-5 text-center" @click.stop>
            <div class="w-24 h-24 rounded-2xl flex items-center justify-center" :class="typeInfo.bg">
              <svg class="w-12 h-12" :class="typeInfo.color" fill="none" stroke="currentColor" stroke-width="1.5" viewBox="0 0 24 24">
                <path stroke-linecap="round" stroke-linejoin="round" :d="typeInfo.icon" />
              </svg>
            </div>
            <div>
              <p class="text-white font-medium">{{ file.filename }}</p>
              <p v-if="mediaError" class="mt-1 text-sm text-white/50">
                {{ t('orbit.preview.notPlayable') }}<br>{{ t('orbit.preview.downloadToOpen') }}
              </p>
              <p v-else class="mt-1 text-sm text-white/50">{{ t(makeError ? 'orbit.preview.makeError' : 'orbit.preview.noPreview') }}</p>
            </div>
            <a
              :href="file.url"
              :download="file.filename"
              class="group cursor-pointer flex items-center gap-2 px-5 py-2.5 text-sm font-medium text-white bg-indigo-600 hover:bg-indigo-500 rounded-xl transition-colors"
            >
              <Icon name="download" class="w-4 h-4" />
              {{ t('orbit.preview.downloadFile') }}
            </a>
          </div>

        </div>
      </div>
    </Transition>
  </Teleport>
</template>
<style scoped>
.preview-fade-enter-active, .preview-fade-leave-active { transition: opacity 0.15s ease; }
.preview-fade-enter-from, .preview-fade-leave-to { opacity: 0; }
</style>
