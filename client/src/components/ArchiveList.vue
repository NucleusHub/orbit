<script setup>
import { computed } from 'vue'
import { useI18n } from '@core/useI18n.js'
import { formatSize } from '../utils/fileType.js'

const MAX_SHOWN = 2000

const props = defineProps({ listing: { type: Object, required: true } })
const { t } = useI18n()
const files = computed(() => props.listing.entries.filter((e) => !e.dir).sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true })))
const shown = computed(() => files.value.slice(0, MAX_SHOWN))
const cut = computed(() => props.listing.cut || files.value.length > MAX_SHOWN)
</script>

<template>
  <div class="w-full max-w-3xl max-h-full flex flex-col rounded-lg overflow-hidden shadow-2xl bg-slate-900">
    <p class="px-4 py-2.5 text-xs text-slate-400 bg-slate-800 border-b border-white/10 shrink-0">
      {{ cut ? t('orbit.preview.archiveCut', { count: shown.length }) : t('orbit.preview.archiveCount', { count: shown.length }) }}
    </p>
    <p v-if="!files.length" class="p-6 text-sm text-slate-400">{{ t('orbit.preview.archiveEmpty') }}</p>
    <ul v-else class="overflow-y-auto divide-y divide-white/5">
      <li v-for="(f, i) in shown" :key="i" class="flex items-baseline gap-4 px-4 py-2 text-sm">
        <span class="flex-1 min-w-0 break-words text-slate-200">{{ f.path }}</span>
        <span class="shrink-0 text-xs text-slate-400 tabular-nums">{{ formatSize(f.size) }}</span>
      </li>
    </ul>
  </div>
</template>
