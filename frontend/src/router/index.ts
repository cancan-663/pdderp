import { createRouter, createWebHistory } from 'vue-router'
import { useAuthStore } from '../stores/auth'

const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/login', name: 'Login', component: () => import('../views/LoginView.vue') },
    {
      path: '/portal',
      component: () => import('../layouts/PortalLayout.vue'),
      meta: { requiresAuth: true },
      children: [
        { path: '', name: 'CustomerPortal', component: () => import('../views/portal/CustomerPortalView.vue') }
      ]
    },
    {
      path: '/',
      component: () => import('../layouts/AdminLayout.vue'),
      meta: { requiresAuth: true },
      children: [
        { path: '', redirect: '/dashboard' },
        { path: 'dashboard', name: 'Dashboard', component: () => import('../views/DashboardView.vue') },
        { path: 'analytics', name: 'BusinessAnalytics', component: () => import('../views/analytics/BusinessAnalyticsView.vue') },
        // 基础主数据
        { path: 'master/sku', name: 'SkuManage', component: () => import('../views/master/SkuManageView.vue') },
        { path: 'master/locations', name: 'LocationManage', component: () => import('../views/master/LocationManageView.vue') },
        { path: 'master/customers', name: 'CustomerPrice', component: () => import('../views/master/CustomerPriceView.vue') },
        // 五大业务板块
        { path: 'inbound', name: 'Inbound', component: () => import('../views/inbound/InboundView.vue') },
        { path: 'inventory/board', name: 'StockBoard', component: () => import('../views/inventory/StockBoardView.vue') },
        { path: 'inventory/sku', name: 'InventorySkuManage', component: () => import('../views/inventory/InventorySkuManageView.vue') },
        { path: 'inventory/moves', name: 'MoveOrder', component: () => import('../views/inventory/MoveOrderView.vue') },
        { path: 'inventory/counts', name: 'CountOrder', component: () => import('../views/inventory/CountOrderView.vue') },
        { path: 'inventory/reinspect', name: 'Reinspect', component: () => import('../views/inventory/ReinspectView.vue') },
        { path: 'orders', name: 'OrderManage', component: () => import('../views/orders/OrderManageView.vue') },
        { path: 'outbound/pick', name: 'OutboundPick', component: () => import('../views/outbound/OutboundPickView.vue') },
        { path: 'outbound/manual', name: 'ManualOut', component: () => import('../views/outbound/ManualOutView.vue') },
        { path: 'outbound/destroy', name: 'DestroyOrder', component: () => import('../views/outbound/DestroyOrderView.vue') },
        { path: 'finance', name: 'FinanceBill', component: () => import('../views/finance/FinanceBillView.vue') },
        // 外设接入与模拟器
        { path: 'devices/settings', name: 'DeviceSettings', component: () => import('../views/devices/DeviceSettingsView.vue') },
        { path: 'devices/ptl', name: 'PtlSimulator', component: () => import('../views/devices/PtlSimulatorView.vue') },
        { path: 'devices/pda', name: 'PdaSimulator', component: () => import('../views/devices/PdaSimulatorView.vue') },
        // 系统与审计
        { path: 'system/audit', name: 'AuditSystem', component: () => import('../views/system/AuditSystemView.vue') }
      ]
    }
  ]
})

router.beforeEach(async (to, _from, next) => {
  const auth = useAuthStore()
  if (to.meta.requiresAuth && !auth.isLoggedIn) {
    next('/login')
    return
  }
  if (auth.isLoggedIn && to.path === '/login') {
    next(auth.isCustomer ? '/portal' : '/dashboard')
    return
  }
  if (auth.isCustomer && !to.path.startsWith('/portal')) {
    next('/portal')
    return
  }
  next()
})

export default router
