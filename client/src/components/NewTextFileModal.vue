<script setup>
import { ref, watch, nextTick } from 'vue'
import TemplateModal from '@core/TemplateModal.vue'
import { useI18n } from '@core/useI18n.js'

const { t } = useI18n()

const props = defineProps({ show: { type: Boolean, default: false } })
const emit = defineEmits(['create', 'cancel'])

const name = ref('')
const text = ref('')
const input = ref(null)

watch(() => props.show, val => {
  if (val) {
    name.value = ''
    text.value = ''
    nextTick(() => input.value?.focus())
  }
})

// Adds .txt to the typed name, or uses "Untitled" when it is empty.
function filename() {
  const stem = name.value.trim() || t('orbit.text.untitled')
  return /\.txt$/i.test(stem) ? stem : `${stem}.txt`
}

function submit() {
  if (!text.value) return
  emit('create', { filename: filename(), text: text.value })
}
</script>

<template>
  <TemplateModal
    :show="show"
    header
    footer
    size="md"
    :title="t('orbit.menu.newTextFile')"
    :confirm-label="t('core.button.save')"
    :cancel-label="t('core.button.cancel')"
    :confirm-disabled="!text"
    body-class="px-6 py-4"
    @confirm="submit"
    @cancel="$emit('cancel')"
  >
    <input
      ref="input"
      v-model="name"
      type="text"
      :placeholder="t('orbit.text.untitled')"
      maxlength="255"
      class="w-full px-3.5 py-2.5 text-sm bg-black/5 dark:bg-white/8 text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 rounded-xl border border-slate-200 dark:border-white/10 focus:border-indigo-500 focus:outline-none transition-colors"
    />
    <textarea
      v-model="text"
      rows="14"
      spellcheck="false"
      :placeholder="t('orbit.text.contentPlaceholder')"
      class="mt-3 w-full px-3.5 py-2.5 text-sm font-mono bg-black/5 dark:bg-white/8 text-slate-900 dark:text-white placeholder:text-slate-400 dark:placeholder:text-slate-500 rounded-xl border border-slate-200 dark:border-white/10 focus:border-indigo-500 focus:outline-none transition-colors resize-y"
    />
  </TemplateModal>
</template>
