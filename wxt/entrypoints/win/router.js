import { createRouter, createMemoryHistory } from 'vue-router'

const routes = [
  { path: '/', redirect: '/product' },
  {
    path: '/product',
    name: 'product',
    component: () => import('./pages/product/comment.vue'),
  },
  {
    path: '/supplier',
    redirect: '/product',
  },
  {
    path: '/supplier-products',
    name: 'supplierProducts',
    component: () => import('./pages/supplier/products.vue'),
  },
  {
    path: '/supplier-chat',
    name: 'supplierChat',
    component: () => import('./pages/supplier/chat.vue'),
  },
  {
    path: '/supplier-info',
    name: 'supplierInfo',
    component: () => import('./pages/supplier/info.vue'),
  },
  {
    path: '/analysis',
    name: 'analysis',
    component: () => import('./pages/analysis/index.vue'),
  },
]

const router = createRouter({
  history: createMemoryHistory(),
  routes,
})

export default router
