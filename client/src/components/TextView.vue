<script setup>
import { computed } from 'vue'
import { useI18n } from '@core/useI18n.js'
import { render, MAX_ROWS } from '../utils/textView.js'
import 'highlight.js/styles/github-dark.css'

// Loaded on demand: the highlighter is bigger than the rest of the preview.
const props = defineProps({
  text: { type: String, required: true },
  ext: { type: String, default: '' },
})
const { t } = useI18n()
const view = computed(() => render(props.text, props.ext))
</script>

<template>
  <!-- eslint-disable-next-line vue/no-v-html -->
  <div v-if="view.kind === 'markdown'" class="markdown max-w-3xl mx-auto p-6 text-sm text-slate-200 leading-relaxed break-words" v-html="view.html" />
  <div v-else-if="view.kind === 'table'" class="p-4">
    <table class="text-xs text-slate-200 border-collapse">
      <tr v-for="(row, r) in view.rows" :key="r" :class="r === 0 && 'font-semibold bg-slate-800'">
        <td v-for="(cell, c) in row" :key="c" class="px-3 py-1.5 border border-white/10 align-top whitespace-pre-wrap max-w-md">{{ cell }}</td>
      </tr>
    </table>
    <p v-if="view.cut" class="mt-3 text-xs text-slate-400">{{ t('orbit.preview.firstRows', { count: MAX_ROWS }) }}</p>
  </div>
  <!-- eslint-disable-next-line vue/no-v-html -->
  <pre v-else class="p-6 text-xs text-slate-300 font-mono leading-relaxed whitespace-pre-wrap break-words" v-html="view.html" />
</template>

<style scoped>
.markdown :deep(:is(h1, h2, h3, h4)) { font-weight: 600; color: #fff; margin: 1.4em 0 0.5em; line-height: 1.3; }
.markdown :deep(h1) { font-size: 1.6rem; }
.markdown :deep(h2) { font-size: 1.3rem; }
.markdown :deep(h3) { font-size: 1.1rem; }
.markdown :deep(:is(p, ul, ol, pre, blockquote, table)) { margin: 0.8em 0; }
.markdown :deep(ul) { list-style: disc; padding-left: 1.5em; }
.markdown :deep(ol) { list-style: decimal; padding-left: 1.5em; }
.markdown :deep(a) { color: #818cf8; text-decoration: underline; }
.markdown :deep(code) { font-family: ui-monospace, monospace; font-size: 0.85em; background: rgb(255 255 255 / 0.08); padding: 0.15em 0.35em; border-radius: 4px; }
.markdown :deep(pre) { background: rgb(255 255 255 / 0.05); padding: 1em; border-radius: 8px; overflow-x: auto; }
.markdown :deep(pre code) { background: none; padding: 0; }
.markdown :deep(blockquote) { border-left: 3px solid rgb(255 255 255 / 0.2); padding-left: 1em; color: #94a3b8; }
.markdown :deep(:is(th, td)) { border: 1px solid rgb(255 255 255 / 0.12); padding: 0.4em 0.8em; }
.markdown :deep(img) { max-width: 100%; }
.markdown :deep(hr) { border-color: rgb(255 255 255 / 0.15); margin: 1.5em 0; }
</style>
