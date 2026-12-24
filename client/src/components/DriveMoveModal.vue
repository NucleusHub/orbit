<script setup>
import { ref, computed, watch } from 'vue'
import TemplateModal from '@core/TemplateModal.vue'
import { useI18n } from '@core/useI18n.js'
import { Icon, Spinner } from '@core/icons'
import { api } from '../api/orbit.js'

const { t } = useI18n()

const props = defineProps({
  // What to move, as { type, item }; the dialog is open while there is something.
  items: { type: Array, default: () => [] },
  drive: { type: Object, default: null },
  from: { type: String, default: '' },
})
const emit = defineEmits(['move', 'cancel'])

const path = ref('')
const folders = ref([])
const loading = ref(false)
const error = ref('')

// A folder can't go into itself.
const choices = computed(() => {
  const moving = new Set(props.items.filter((i) => i.type === 'folder').map((i) => i.item._id))
  return folders.value.filter((f) => !moving.has(f._id))
})

let request = 0
async function open(target) {
  const mine = ++request
  loading.value = true
  error.value = ''
  try {
    const found = await api.browseDrive(props.drive.id, target)
    if (mine !== request) return
    path.value = found.path
    folders.value = found.folders
  } catch (e) {
    if (mine === request) error.value = e.message
  } finally {
    if (mine === request) loading.value = false
  }
}
watch(() => props.items, (items) => {
  if (!items.length) return
  folders.value = []
  open(props.from)
})
</script>

<template>
  <TemplateModal
    :show="!!items.length"
    header
    footer
    size="sm"
    :title="t('orbit.move.title')"
    :description="[drive?.name, ...path.split('/').filter(Boolean)].join(' / ')"
    :confirm-label="t('orbit.move.here')"
    :cancel-label="t('core.button.cancel')"
    :confirm-disabled="loading || path === from"
    body-class="px-3 py-2"
    @confirm="emit('move', path)"
    @cancel="emit('cancel')"
  >
    <p v-if="error" class="px-3 py-2 text-sm text-red-500">{{ error }}</p>
    <button
      v-if="path"
      class="cursor-pointer w-full flex items-center gap-2 px-3 py-2 rounded-lg text-sm text-slate-500 dark:text-slate-400 hover:bg-black/[0.03] dark:hover:bg-white/5 transition-colors"
      @click="open(path.split('/').slice(0, -1).join('/'))"
    >
      <Icon name="arrowLeft" class="w-4 h-4 shrink-0" /> ..
    </button>
    <button
      v-for="folder in choices"
      :key="folder._id"
      class="cursor-pointer w-full flex items-center gap-2 px-3 py-2 rounded-lg text-sm text-left text-slate-700 dark:text-slate-300 hover:bg-black/[0.03] dark:hover:bg-white/5 transition-colors"
      @click="open(folder._id)"
    >
      <Icon name="folder" class="w-4 h-4 shrink-0 text-indigo-400" :sw="1.5" />
      <span class="min-w-0 flex-1 truncate">{{ folder.name }}</span>
      <Icon name="chevronRight" class="w-3 h-3 shrink-0 text-slate-400" />
    </button>
    <div v-if="loading && !folders.length" class="flex items-center justify-center py-8">
      <Spinner class="w-5 h-5 text-indigo-500 animate-spin" />
    </div>
    <p v-else-if="!choices.length && !error" class="px-3 py-4 text-sm text-slate-400 dark:text-slate-500">{{ t('orbit.move.noFolders') }}</p>
  </TemplateModal>
</template>
