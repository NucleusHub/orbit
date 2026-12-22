<script setup>
import { ref, computed, watch } from 'vue'
import TemplateModal from '@core/TemplateModal.vue'
import { useI18n } from '@core/useI18n.js'
import { Icon, Spinner } from '@core/icons'
import { api } from '../api/orbit.js'
import { getFileTypeInfo, formatSize } from '../utils/fileType.js'

const { t } = useI18n()

const props = defineProps({ show: { type: Boolean, default: false } })
const emit = defineEmits(['close', 'restored'])

const items = ref([])
const days = ref(30)
const loading = ref(false)
const busy = ref(null)
const error = ref('')
// What to delete for good once confirmed: one item, or 'all'.
const confirming = ref(null)

const totalSize = computed(() => items.value.reduce((sum, i) => sum + i.size, 0))
const daysLeft = (item) => Math.max(0, Math.ceil((new Date(item.expiresAt) - Date.now()) / 86_400_000))

async function load() {
  loading.value = true
  error.value = ''
  try {
    const data = await api.getTrash()
    items.value = data.items
    days.value = data.days
  } catch (e) {
    error.value = e.message
  } finally {
    loading.value = false
  }
}
watch(() => props.show, (v) => { if (v) { items.value = []; load() } }, { immediate: true })

async function restore(item) {
  busy.value = item._id
  error.value = ''
  try {
    await api.restoreFromTrash(item.type, item._id)
    items.value = items.value.filter((i) => i._id !== item._id)
    emit('restored')
  } catch (e) {
    error.value = e.message
  } finally {
    busy.value = null
  }
}

async function deleteForGood() {
  const target = confirming.value
  confirming.value = null
  busy.value = target === 'all' ? 'all' : target._id
  error.value = ''
  let problem = ''
  try {
    if (target === 'all') await api.emptyTrash()
    else await api.deleteFromTrash(target.type, target._id)
  } catch (e) {
    problem = e.message
  }
  await load()
  error.value = error.value || problem
  busy.value = null
}
</script>

<template>
  <TemplateModal
    :show="show"
    header
    footer
    hide-cancel
    size="md"
    :title="t('orbit.trash.title')"
    :description="t('orbit.trash.description', { days })"
    body-class="px-3 py-2"
    @cancel="emit('close')"
  >
    <div v-if="loading && !items.length" class="flex items-center justify-center py-14">
      <Spinner class="w-6 h-6 text-indigo-500 animate-spin" />
    </div>

    <p v-if="error" class="px-3 py-2 text-sm text-red-500">{{ error }}</p>

    <p v-if="!loading && !items.length && !error" class="py-14 text-center text-sm text-slate-400 dark:text-slate-500">{{ t('orbit.trash.empty') }}</p>

    <div v-for="item in items" :key="item._id" class="flex items-center gap-3 px-2 py-2 rounded-xl hover:bg-black/[0.03] dark:hover:bg-white/5 transition-colors">
      <div class="w-9 h-9 shrink-0 rounded-lg flex items-center justify-center" :class="item.type === 'folder' ? 'bg-indigo-500/10 dark:bg-indigo-500/15' : getFileTypeInfo(item.mimeType).bg">
        <Icon v-if="item.type === 'folder'" name="folder" class="w-5 h-5 text-indigo-400" :sw="1.5" />
        <svg v-else class="w-5 h-5" :class="getFileTypeInfo(item.mimeType).color" fill="none" stroke="currentColor" stroke-width="1.5" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" :d="getFileTypeInfo(item.mimeType).icon" />
        </svg>
      </div>
      <div class="min-w-0 flex-1">
        <p class="truncate text-sm font-medium text-slate-800 dark:text-slate-200" :title="item.name">{{ item.name }}</p>
        <p class="truncate text-xs text-slate-400 dark:text-slate-500">
          <template v-if="item.type === 'folder'">{{ t('orbit.trash.files', { count: item.files }) }} · </template>{{ formatSize(item.size) }} · {{ t('orbit.trash.daysLeft', { count: daysLeft(item) }) }}
        </p>
      </div>
      <Spinner v-if="busy === item._id" class="w-4 h-4 mr-2 text-indigo-500 animate-spin" />
      <template v-else>
        <button
          :disabled="!!busy"
          class="cursor-pointer shrink-0 px-3 py-1.5 text-xs font-medium rounded-lg text-indigo-600 dark:text-indigo-300 bg-indigo-500/10 hover:bg-indigo-500/20 disabled:opacity-50 transition-colors"
          @click="restore(item)"
        >
          {{ t('orbit.trash.restore') }}
        </button>
        <button
          :disabled="!!busy"
          class="cursor-pointer shrink-0 p-1.5 rounded-lg text-slate-400 hover:text-red-500 hover:bg-red-500/10 disabled:opacity-50 transition-colors"
          :title="t('orbit.trash.deleteForever')"
          :aria-label="t('orbit.trash.deleteForever')"
          @click="confirming = item"
        >
          <Icon name="close" class="w-4 h-4" :sw="2" />
        </button>
      </template>
    </div>

    <template #footer>
      <span class="text-sm text-slate-400 dark:text-slate-500">{{ formatSize(totalSize) }}</span>
      <button
        :disabled="!items.length || !!busy"
        class="cursor-pointer ml-auto inline-flex items-center gap-2 px-4 py-2 text-sm font-medium rounded-lg text-red-600 dark:text-red-400 bg-red-500/10 hover:bg-red-500/20 disabled:opacity-40 disabled:cursor-default transition-colors"
        @click="confirming = 'all'"
      >
        <Spinner v-if="busy === 'all'" class="w-4 h-4 animate-spin" />
        {{ t('orbit.trash.emptyTrash') }}
      </button>
    </template>
  </TemplateModal>

  <TemplateModal
    :show="show && !!confirming"
    z="z-[210]"
    :title="confirming === 'all' ? t('orbit.trash.emptyTitle') : t('orbit.trash.deleteTitle')"
    :message="confirming === 'all' ? t('orbit.trash.emptyMsg', { count: items.length }) : t('orbit.trash.deleteMsg', { name: confirming?.name })"
    :confirm-label="t('orbit.trash.deleteForever')"
    :cancel-label="t('core.button.cancel')"
    @confirm="deleteForGood"
    @cancel="confirming = null"
  />
</template>
