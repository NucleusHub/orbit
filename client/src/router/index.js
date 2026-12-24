import { createRouter, createWebHistory } from 'vue-router'
import FilesView from '@/views/FilesView.vue'
import DrivesView from '@/views/DrivesView.vue'

export default createRouter({
  history: createWebHistory('/orbit/'),
  routes: [
    { path: '/', component: FilesView },
    { path: '/drives/:id?', component: DrivesView },
  ],
})
