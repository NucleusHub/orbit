<script setup>
import { ref, watch } from 'vue'
import TemplateModal from '@core/TemplateModal.vue'
import { useI18n } from '@core/useI18n.js'
import { Spinner } from '@core/icons'

const { t } = useI18n()

const RIGHTS = ['add', 'change', 'delete']

const props = defineProps({
  show: { type: Boolean, default: false },
  title: { type: String, default: '' },
  description: { type: String, default: '' },
  // Whether access itself is chosen here; otherwise everyone listed has it.
  pick: { type: Boolean, default: false },
  // Both use { profileId: [what they may not do] }.
  load: { type: Function, required: true },
  save: { type: Function, required: true },
})
const emit = defineEmits(['close'])

const people = ref([])
const members = ref({})
const loading = ref(false)
const saving = ref(false)
const error = ref('')

watch(() => props.show, async (show) => {
  if (!show) return
  people.value = []
  members.value = {}
  error.value = ''
  loading.value = true
  try {
    const found = await props.load()
    people.value = found.people
    members.value = { ...found.members }
  } catch (e) {
    error.value = e.message
  } finally {
    loading.value = false
  }
})

const hasAccess = (id) => !props.pick || !!members.value[id]
function toggleAccess(id) {
  const { [id]: had, ...rest } = members.value
  members.value = had ? rest : { ...rest, [id]: [] }
}

const allowed = (id, right) => !members.value[id]?.includes(right)
function toggleRight(id, right) {
  const denied = members.value[id] || []
  members.value = { ...members.value, [id]: allowed(id, right) ? [...denied, right] : denied.filter((r) => r !== right) }
}

async function submit() {
  saving.value = true
  error.value = ''
  try {
    await props.save(members.value)
    emit('close')
  } catch (e) {
    error.value = e.message
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <TemplateModal
    :show="show"
    header
    footer
    size="md"
    z="z-[210]"
    :title="title"
    :description="description"
    :confirm-label="t('core.button.save')"
    :cancel-label="t('core.button.cancel')"
    :confirm-disabled="loading || saving || !people.length"
    body-class="px-3 py-2"
    @confirm="submit"
    @cancel="emit('close')"
  >
    <div v-if="loading" class="flex items-center justify-center py-10">
      <Spinner class="w-5 h-5 text-indigo-500 animate-spin" />
    </div>
    <p v-if="error" class="px-3 py-2 text-sm text-red-500">{{ error }}</p>
    <p v-if="!loading && !error && !people.length" class="px-3 py-8 text-center text-sm text-slate-400 dark:text-slate-500">{{ t('orbit.drives.noPeople') }}</p>
    <div v-for="person in people" :key="person._id" class="flex flex-wrap items-center gap-x-4 gap-y-2 px-3 py-2.5">
      <label class="flex items-center gap-3 min-w-0 flex-1" :class="pick && 'cursor-pointer'">
        <input v-if="pick" type="checkbox" :checked="hasAccess(person._id)" class="w-4 h-4 accent-indigo-600" @change="toggleAccess(person._id)" />
        <span v-if="person.emoji">{{ person.emoji }}</span>
        <span class="min-w-0 truncate text-sm font-medium text-slate-800 dark:text-slate-200">{{ person.name }}</span>
      </label>
      <div v-if="hasAccess(person._id)" class="flex gap-1.5">
        <button
          v-for="right in RIGHTS"
          :key="right"
          type="button"
          role="switch"
          :aria-checked="allowed(person._id, right)"
          :aria-label="`${person.name}: ${t(`orbit.access.${right}`)}`"
          class="cursor-pointer px-2.5 py-1 text-xs font-medium rounded-lg border transition-colors"
          :class="allowed(person._id, right)
            ? 'text-white bg-indigo-600 border-indigo-600'
            : 'text-slate-400 dark:text-slate-500 border-slate-300 dark:border-white/15 line-through'"
          @click="toggleRight(person._id, right)"
        >
          {{ t(`orbit.access.${right}`) }}
        </button>
      </div>
    </div>
  </TemplateModal>
</template>
