<template>
  <div class="portal-shell">
    <header class="portal-header">
      <div class="portal-brand">
        <div class="portal-logo">壳</div>
        <div>
          <div class="portal-title">手机壳客户自助下单门户</div>
          <div class="portal-sub">实时共享仓库在仓可售量 · 客户专属价格自动生效</div>
        </div>
      </div>

      <div class="portal-actions">
        <el-tag type="success" effect="dark">{{ auth.user?.displayName }}</el-tag>
        <el-button v-if="auth.demoRoleSwitcherEnabled" size="small" type="primary" plain @click="backToAdmin">
          切回管理后台
        </el-button>
        <el-button size="small" text type="danger" @click="logout">退出登录</el-button>
      </div>
    </header>

    <main class="portal-main">
      <router-view />
    </main>
  </div>
</template>

<script setup lang="ts">
import { onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import { useAuthStore } from '../stores/auth'

const auth = useAuthStore()
const router = useRouter()

onMounted(async () => {
  await auth.loadMeta()
})

async function backToAdmin() {
  try {
    await auth.switchRole('admin')
    ElMessage.success('已切换回系统管理员进入后台')
    router.push('/orders')
  } catch {
    router.push('/login')
  }
}

function logout() {
  auth.logout()
  router.push('/login')
}
</script>

<style scoped>
.portal-shell {
  min-height: 100vh;
  background: #f1f5f9;
  display: flex;
  flex-direction: column;
}

.portal-header {
  background: #0f172a;
  color: #fff;
  padding: 12px 20px;
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
}

.portal-brand {
  display: flex;
  align-items: center;
  gap: 10px;
}

.portal-logo {
  width: 36px;
  height: 36px;
  border-radius: 9px;
  background: linear-gradient(135deg, #2563eb, #10b981);
  display: flex;
  align-items: center;
  justify-content: center;
  font-weight: 800;
  font-size: 18px;
}

.portal-title {
  font-weight: 700;
  font-size: 15.5px;
}

.portal-sub {
  font-size: 11.5px;
  color: #94a3b8;
}

.portal-actions {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.portal-main {
  flex: 1;
  max-width: 1240px;
  width: 100%;
  margin: 0 auto;
  padding: 18px 16px 40px;
}
</style>
