<template>
  <div class="admin-shell">
    <!-- 桌面端左侧深蓝导航栏 -->
    <aside class="sidebar desktop-only">
      <div class="brand" @click="router.push('/dashboard')">
        <div class="brand-logo">壳</div>
        <div class="brand-text">
          <div class="brand-name">手机壳店仓</div>
          <div class="brand-sub">ERP 经营工作台</div>
        </div>
      </div>

      <el-scrollbar class="menu-scroll">
        <el-menu
          :default-active="route.path"
          background-color="#0f172a"
          text-color="#cbd5e1"
          active-text-color="#ffffff"
          router
          class="erp-menu"
        >
          <div class="menu-group-label">日常经营</div>
          <el-menu-item index="/dashboard">
            <el-icon><Odometer /></el-icon>
            <span>经营总览</span>
          </el-menu-item>
          <el-menu-item index="/analytics">
            <el-icon><TrendCharts /></el-icon>
            <span>补货与滞销分析</span>
          </el-menu-item>
          <el-menu-item index="/orders">
            <el-icon><Tickets /></el-icon>
            <span>订单管理</span>
          </el-menu-item>
          <el-menu-item index="/inventory/board">
            <el-icon><Box /></el-icon>
            <span>库存看板</span>
          </el-menu-item>

          <div class="menu-group-label">仓库作业</div>
          <el-menu-item index="/inbound">
            <el-icon><Download /></el-icon>
            <span>入库管理</span>
          </el-menu-item>
          <el-sub-menu index="inv">
            <template #title>
              <el-icon><Grid /></el-icon>
              <span>库存管理</span>
            </template>
            <el-menu-item index="/inventory/board">库存看板</el-menu-item>
            <el-menu-item index="/inventory/sku">SKU 管理</el-menu-item>
            <el-menu-item index="/inventory/moves">库位移库</el-menu-item>
            <el-menu-item index="/inventory/counts">库存盘点</el-menu-item>
            <el-menu-item index="/inventory/reinspect">不良品复检</el-menu-item>
          </el-sub-menu>
          <el-sub-menu index="out">
            <template #title>
              <el-icon><Upload /></el-icon>
              <span>出库发货</span>
            </template>
            <el-menu-item index="/outbound/pick">订单拣货出库</el-menu-item>
            <el-menu-item index="/outbound/manual">样品 / 补发出库</el-menu-item>
            <el-menu-item index="/outbound/destroy">报废销毁审批</el-menu-item>
          </el-sub-menu>

          <div class="menu-group-label">财务与基础档案</div>
          <el-menu-item index="/finance">
            <el-icon><Money /></el-icon>
            <span>财务账单与利润</span>
          </el-menu-item>
          <el-menu-item index="/master/locations">
            <el-icon><Location /></el-icon>
            <span>库区与库位</span>
          </el-menu-item>
          <el-menu-item index="/master/customers">
            <el-icon><User /></el-icon>
            <span>客户价格与拼多多映射</span>
          </el-menu-item>
          <el-menu-item index="/master/sku">
            <el-icon><PriceTag /></el-icon>
            <span>商品编码与条码</span>
          </el-menu-item>

          <div class="menu-group-label">外设与系统</div>
          <el-sub-menu index="dev">
            <template #title>
              <el-icon><Cpu /></el-icon>
              <span>外设与扫码工具</span>
            </template>
            <el-menu-item index="/devices/settings">外设接入设置</el-menu-item>
            <el-menu-item index="/devices/ptl">亮灯货架模拟</el-menu-item>
            <el-menu-item index="/devices/pda">PDA 扫码工具</el-menu-item>
          </el-sub-menu>
          <el-menu-item index="/system/audit">
            <el-icon><Setting /></el-icon>
            <span>操作日志与系统设置</span>
          </el-menu-item>
        </el-menu>
      </el-scrollbar>

      <div class="sidebar-footer">
        <div class="avatar-circle">{{ (auth.user?.displayName || '管').slice(0, 1) }}</div>
        <div class="footer-user">
          <div class="footer-name">{{ auth.user?.displayName }}</div>
          <div class="footer-role">{{ auth.roleLabel }}</div>
        </div>
      </div>
    </aside>

    <!-- 移动端抽屉菜单 -->
    <el-drawer v-model="mobileMenuOpen" direction="ltr" size="250px" :with-header="false" class="mobile-nav-drawer">
      <div class="sidebar mobile-drawer-inner">
        <div class="brand" @click="goMobile('/dashboard')">
          <div class="brand-logo">壳</div>
          <div class="brand-text">
            <div class="brand-name">手机壳店仓</div>
            <div class="brand-sub">ERP 经营工作台</div>
          </div>
        </div>
        <el-scrollbar class="menu-scroll">
          <el-menu
            :default-active="route.path"
            background-color="#0f172a"
            text-color="#cbd5e1"
            active-text-color="#ffffff"
            class="erp-menu"
            @select="goMobile"
          >
            <el-menu-item index="/dashboard">经营总览</el-menu-item>
            <el-menu-item index="/analytics">补货与滞销分析</el-menu-item>
            <el-menu-item index="/inventory/board">库存看板</el-menu-item>
            <el-menu-item index="/inventory/sku">SKU 管理</el-menu-item>
            <el-menu-item index="/orders">订单管理</el-menu-item>
            <el-menu-item index="/inbound">入库管理</el-menu-item>
            <el-menu-item index="/outbound/pick">订单拣货出库</el-menu-item>
            <el-menu-item index="/inventory/counts">库存盘点</el-menu-item>
            <el-menu-item index="/inventory/reinspect">不良品复检</el-menu-item>
            <el-menu-item index="/outbound/destroy">报废销毁审批</el-menu-item>
            <el-menu-item index="/finance">财务账单与利润</el-menu-item>
            <el-menu-item index="/master/customers">客户价格与拼多多映射</el-menu-item>
            <el-menu-item index="/devices/settings">外设接入设置</el-menu-item>
            <el-menu-item index="/system/audit">操作日志与设置</el-menu-item>
          </el-menu>
        </el-scrollbar>
      </div>
    </el-drawer>

    <div class="main-col">
      <header class="topbar">
        <div class="topbar-left">
          <el-button class="mobile-only-btn" text @click="mobileMenuOpen = true" style="padding: 6px">
            <el-icon :size="20"><Menu /></el-icon>
          </el-button>
          <div class="crumb">
            <el-icon style="color: #64748b"><OfficeBuilding /></el-icon>
            <span class="crumb-main">华强北店仓</span>
            <span class="crumb-sep desktop-only">/</span>
            <span class="crumb-sub desktop-only">手机壳业务</span>
          </div>
        </div>

        <!-- 全局快捷搜索（桌面端显示，手机端点击按钮弹开） -->
        <div class="global-search-wrap desktop-only">
          <el-popover v-model:visible="searchOpen" placement="bottom-start" :width="440" trigger="manual">
            <template #reference>
              <el-input
                ref="searchInputRef"
                v-model="globalKeyword"
                placeholder="全局搜索订单号、SKU、商品名或库位（Ctrl+K）"
                size="small"
                clearable
                prefix-icon="Search"
                style="width: 320px"
                @input="onGlobalSearch"
                @focus="globalKeyword && (searchOpen = true)"
                @keydown.esc="searchOpen = false"
              />
            </template>

            <div class="search-pop" v-loading="searchLoading">
              <div v-if="!hasSearchResults" class="search-empty">未找到匹配结果，试试输入订单号、XD-IF18 或 A-01</div>
              <template v-else>
                <div v-if="searchRes.orders.length" class="s-group">
                  <div class="s-group-title">订单</div>
                  <div v-for="o in searchRes.orders" :key="o.order_no" class="s-item" @click="jumpSearch(`/orders?keyword=${encodeURIComponent(o.order_no)}`)">
                    <span class="mono" style="font-weight: 600">{{ o.order_no }}</span>
                    <span class="s-sub">{{ o.external_order_no || o.customer_name }} · ¥{{ Number(o.total_amount).toFixed(2) }}</span>
                  </div>
                </div>
                <div v-if="searchRes.skus.length" class="s-group">
                  <div class="s-group-title">商品 / SKU</div>
                  <div v-for="s in searchRes.skus" :key="s.sku_code" class="s-item" @click="jumpSearch(`/inventory/board?keyword=${encodeURIComponent(s.sku_code)}`)">
                    <span style="font-weight: 600">{{ s.cn_name }}</span>
                    <span class="mono s-sub">{{ s.sku_code }}</span>
                  </div>
                </div>
                <div v-if="searchRes.locations.length" class="s-group">
                  <div class="s-group-title">库位</div>
                  <div v-for="l in searchRes.locations" :key="l.location_code" class="s-item" @click="jumpSearch(`/inventory/board?view=LOCATION&keyword=${encodeURIComponent(l.location_code)}`)">
                    <span class="mono" style="font-weight: 600">{{ l.location_code }}</span>
                    <span class="s-sub">{{ l.zone_name }}{{ l.frozen ? ' · 盘点冻结' : '' }}</span>
                  </div>
                </div>
                <div v-if="searchRes.customers.length" class="s-group">
                  <div class="s-group-title">客户</div>
                  <div v-for="c in searchRes.customers" :key="c.customer_code" class="s-item" @click="jumpSearch('/master/customers')">
                    <span style="font-weight: 600">{{ c.customer_name }}</span>
                    <span class="s-sub">{{ c.customer_code }} · {{ c.level }}</span>
                  </div>
                </div>
              </template>
            </div>
          </el-popover>
        </div>

        <div class="topbar-right">
          <el-button class="desktop-only" size="small" plain @click="goCustomerPortal">
            客户下单端
          </el-button>

          <el-select
            v-if="auth.demoRoleSwitcherEnabled && auth.demoAccounts.length > 0"
            :model-value="auth.user?.username"
            size="small"
            class="role-select"
            @change="handleSwitchRole"
          >
            <el-option
              v-for="acc in auth.demoAccounts"
              :key="acc.username"
              :label="`${acc.roleLabel} · ${acc.username}`"
              :value="acc.username"
            />
          </el-select>

          <el-button size="small" text type="info" @click="handleLogout">退出</el-button>
        </div>
      </header>

      <main class="content-area">
        <router-view :key="viewKey" />
      </main>

      <!-- 手机端底部 4 栏高频导航（完全贴合改版手机原型） -->
      <nav class="mobile-bottom-nav">
        <button :class="{ active: route.path === '/dashboard' }" @click="router.push('/dashboard')">
          <el-icon :size="19"><Odometer /></el-icon>
          <span>经营总览</span>
        </button>
        <button :class="{ active: route.path.startsWith('/inventory') }" @click="router.push('/inventory/board')">
          <el-icon :size="19"><Box /></el-icon>
          <span>查库存</span>
        </button>
        <button :class="{ active: route.path.startsWith('/orders') }" @click="router.push('/orders')">
          <el-icon :size="19"><Tickets /></el-icon>
          <span>订单管理</span>
        </button>
        <button :class="{ active: route.path.startsWith('/analytics') }" @click="router.push('/analytics')">
          <el-icon :size="19"><TrendCharts /></el-icon>
          <span>补货分析</span>
        </button>
      </nav>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import http from '../api/http'
import { useAuthStore } from '../stores/auth'

const route = useRoute()
const router = useRouter()
const auth = useAuthStore()
const viewKey = ref(0)
const mobileMenuOpen = ref(false)

// 全局快捷搜索
const searchInputRef = ref<any>(null)
const globalKeyword = ref('')
const searchOpen = ref(false)
const searchLoading = ref(false)
const searchRes = reactive<{ skus: any[]; orders: any[]; locations: any[]; customers: any[] }>({
  skus: [],
  orders: [],
  locations: [],
  customers: []
})
let searchTimer: any = null

const hasSearchResults = computed(
  () => searchRes.skus.length + searchRes.orders.length + searchRes.locations.length + searchRes.customers.length > 0
)

function onGlobalSearch() {
  const q = globalKeyword.value.trim()
  if (!q) {
    searchOpen.value = false
    return
  }
  searchOpen.value = true
  clearTimeout(searchTimer)
  searchTimer = setTimeout(async () => {
    searchLoading.value = true
    try {
      const res: any = await http.get('/search/global', { params: { q } })
      Object.assign(searchRes, res.data || { skus: [], orders: [], locations: [], customers: [] })
    } finally {
      searchLoading.value = false
    }
  }, 180)
}

function jumpSearch(path: string) {
  searchOpen.value = false
  globalKeyword.value = ''
  router.push(path)
}

function onKeydown(e: KeyboardEvent) {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault()
    searchInputRef.value?.focus()
  }
}

onMounted(async () => {
  window.addEventListener('keydown', onKeydown)
  await Promise.all([auth.loadMeta(), auth.refreshMe()])
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
})

function goMobile(path: string) {
  mobileMenuOpen.value = false
  router.push(path)
}

async function handleSwitchRole(username: string) {
  try {
    const u = await auth.switchRole(username)
    ElMessage.success(`已切换为：${u.displayName}`)
    if (u.role === 'CUSTOMER') {
      router.push('/portal')
    } else {
      viewKey.value++
    }
  } catch {
    // handled by interceptor
  }
}

async function goCustomerPortal() {
  if (auth.demoRoleSwitcherEnabled) {
    try {
      await auth.switchRole('cust_sz01')
      ElMessage.info('已切换为 VIP 客户视角进入自助下单端')
      router.push('/portal')
      return
    } catch {
      // fall through
    }
  }
  router.push('/portal')
}

function handleLogout() {
  auth.logout()
  router.push('/login')
}
</script>

<style scoped>
.admin-shell {
  display: flex;
  height: 100vh;
  overflow: hidden;
  background: var(--bg-canvas);
}

.sidebar {
  width: 224px;
  flex-shrink: 0;
  background: #0f172a;
  color: #fff;
  display: flex;
  flex-direction: column;
  border-right: 1px solid #1e293b;
}

.mobile-drawer-inner {
  width: 100%;
  height: 100%;
}

.brand {
  height: 60px;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 0 16px;
  cursor: pointer;
}

.brand-logo {
  width: 34px;
  height: 34px;
  border-radius: 9px;
  background: #2563eb;
  display: flex;
  align-items: center;
  justify-content: center;
  font-weight: 800;
  font-size: 16px;
  color: #fff;
}

.brand-name {
  font-size: 15px;
  font-weight: 700;
  line-height: 1.2;
}

.brand-sub {
  font-size: 11px;
  color: #94a3b8;
  margin-top: 2px;
}

.menu-scroll {
  flex: 1;
}

.menu-group-label {
  font-size: 11px;
  color: #64748b;
  padding: 14px 18px 5px;
  letter-spacing: 0.3px;
}

.erp-menu {
  border-right: none;
}

:deep(.el-menu-item.is-active) {
  background: #2563eb !important;
  border-radius: 8px;
  margin: 2px 10px;
  font-weight: 600;
}

:deep(.el-menu-item) {
  height: 40px;
  line-height: 40px;
  margin: 1px 10px;
  border-radius: 8px;
  font-size: 13.5px;
}

:deep(.el-sub-menu__title) {
  height: 40px;
  line-height: 40px;
  margin: 1px 10px;
  border-radius: 8px;
  font-size: 13.5px;
}

.sidebar-footer {
  padding: 12px 16px;
  border-top: 1px solid #1e293b;
  display: flex;
  align-items: center;
  gap: 10px;
}

.avatar-circle {
  width: 32px;
  height: 32px;
  border-radius: 50%;
  background: #1e293b;
  border: 1px solid #334155;
  display: flex;
  align-items: center;
  justify-content: center;
  font-weight: 700;
  font-size: 13px;
  color: #e2e8f0;
  flex-shrink: 0;
}

.footer-name {
  font-size: 13px;
  font-weight: 600;
  color: #f8fafc;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 145px;
}

.footer-role {
  font-size: 11px;
  color: #94a3b8;
}

.main-col {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.topbar {
  height: 54px;
  background: #ffffff;
  border-bottom: 1px solid #e2e8f0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 24px;
  gap: 12px;
  flex-shrink: 0;
}

.topbar-left,
.topbar-right {
  display: flex;
  align-items: center;
  gap: 10px;
}

.crumb {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 13.5px;
}

.crumb-main {
  font-weight: 600;
  color: #0f172a;
}

.crumb-sep {
  color: #cbd5e1;
}

.crumb-sub {
  color: #64748b;
}

.role-select {
  width: 185px;
}

.content-area {
  flex: 1;
  overflow-y: auto;
  padding: 22px 26px 32px;
}

.search-pop {
  max-height: 360px;
  overflow-y: auto;
}

.search-empty {
  padding: 18px 8px;
  text-align: center;
  color: #94a3b8;
  font-size: 13px;
}

.s-group {
  margin-bottom: 10px;
}

.s-group-title {
  font-size: 11.5px;
  color: #64748b;
  font-weight: 600;
  padding: 4px 8px;
}

.s-item {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  border-radius: 7px;
  cursor: pointer;
  font-size: 13px;
}

.s-item:hover {
  background: #f1f5f9;
}

.s-sub {
  font-size: 12px;
  color: #64748b;
}

.mobile-only-btn {
  display: none;
}

.mobile-bottom-nav {
  display: none;
}

@media (max-width: 960px) {
  .desktop-only {
    display: none !important;
  }
  .mobile-only-btn {
    display: inline-flex;
  }
  .topbar {
    padding: 0 12px;
    height: 50px;
  }
  .role-select {
    width: 135px;
  }
  .content-area {
    padding: 14px 14px 76px;
  }
  .mobile-bottom-nav {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    position: fixed;
    left: 0;
    right: 0;
    bottom: 0;
    height: 58px;
    background: #ffffff;
    border-top: 1px solid #e2e8f0;
    z-index: 90;
    box-shadow: 0 -4px 12px rgba(15, 23, 42, 0.04);
  }
  .mobile-bottom-nav button {
    border: none;
    background: transparent;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 3px;
    font-size: 11px;
    color: #64748b;
    cursor: pointer;
  }
  .mobile-bottom-nav button.active {
    color: #2563eb;
    font-weight: 700;
  }
}

:deep(.mobile-nav-drawer .el-drawer__body) {
  padding: 0;
}
</style>
