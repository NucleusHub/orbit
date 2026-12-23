import { defineConfig, mergeConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import vueDevTools from 'vite-plugin-vue-devtools'
import tailwindcss from '@tailwindcss/vite'
import svgLoader from 'vite-svg-loader'
import { shared, svg } from './core/vite.js'

export default defineConfig(({ mode }) => mergeConfig(shared(import.meta.url), {
  base: '/orbit/',
  plugins: [vue(), mode !== 'production' && vueDevTools(), tailwindcss(), svgLoader(svg)].filter(Boolean),
  server: {
    port: 5177,
    proxy: {
      '/api/orbit': {
        target: process.env.API_TARGET || 'http://localhost:3003',
        changeOrigin: true,
      },
      '/api/pulse': {
        target: process.env.PULSE_TARGET || 'http://localhost:3004',
        changeOrigin: true,
      },
    },
  },
}))
