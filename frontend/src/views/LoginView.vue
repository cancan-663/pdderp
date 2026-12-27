<template>
  <div class="login-page">
    <div class="login-container">
      <div class="login-hero">
        <div class="hero-badge">店仓合一 · 拼多多 &amp; 批发双通道</div>
        <h1>手机壳店仓 ERP</h1>
        <p class="hero-desc">
          专为手机壳批发档口与拼多多卖家打造的店仓一体经营工作台，实时掌控可售库存、待出库履约、智能补货与真实经营利润。
        </p>
        <ul class="hero-list">
          <li><strong>一物一码规范</strong>：按系列、手机型号、颜色自动生成唯一编码，杜绝发错货</li>
          <li><strong>可售与待出库分离</strong>：客户下单与拼多多导入即刻锁货，绝不超卖</li>
          <li><strong>多视角库存与型号矩阵</strong>：按商品、库位、型号×颜色矩阵一眼看清缺货款</li>
          <li><strong>补货滞销与利润核算</strong>：自动测算补货件数，样品/损耗与销售毛利分开算清</li>
        </ul>
      </div>

      <div class="login-card">
        <h2>登录系统</h2>
        <p class="login-tip">所有演示账号默认密码均为 <code class="mono">123456</code></p>

        <el-form :model="form" label-position="top" @submit.prevent="onSubmit">
          <el-form-item label="用户名">
            <el-input v-model="form.username" placeholder="如 admin / sales / cust_sz01" size="large" />
          </el-form-item>
          <el-form-item label="密码">
            <el-input v-model="form.password" type="password" show-password placeholder="默认 123456" size="large" />
          </el-form-item>
          <el-button type="primary" size="large" :loading="loading" style="width: 100%" native-type="submit">
            登 录
          </el-button>
        </el-form>

        <div v-if="auth.demoAccounts.length" class="quick-box">
          <div class="quick-title">一键填入并登录演示角色：</div>
          <div class="quick-grid">
            <button
              v-for="acc in auth.demoAccounts"
              :key="acc.username"
              type="button"
              class="quick-btn"
              :class="{ 'is-customer': acc.role === 'CUSTOMER' }"
              @click="quickLogin(acc.username)"
            >
              <span class="q-role">{{ acc.roleLabel }}</span>
              <span class="q-user mono">{{ acc.username }}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import { useAuthStore } from '../stores/auth'

const auth = useAuthStore()
const router = useRouter()
const loading = ref(false)
const form = reactive({ username: 'admin', password: '123456' })

onMounted(() => {
  auth.loadMeta()
})

async function onSubmit() {
  loading.value = true
  try {
    const user = await auth.login(form.username, form.password)
    ElMessage.success(`欢迎回来，${user.displayName}`)
    router.push(user.role === 'CUSTOMER' ? '/portal' : '/dashboard')
  } finally {
    loading.value = false
  }
}

async function quickLogin(username: string) {
  form.username = username
  form.password = '123456'
  await onSubmit()
}
</script>

<style scoped>
.login-page {
  min-height: 100vh;
  background: linear-gradient(135deg, #0f172a 0%, #1e293b 55%, #0f172a 100%);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
}

.login-container {
  max-width: 980px;
  width: 100%;
  display: grid;
  grid-template-columns: 1.1fr 1fr;
  gap: 28px;
  align-items: stretch;
}

@media (max-width: 820px) {
  .login-container {
    grid-template-columns: 1fr;
  }
}

.login-hero {
  color: #f8fafc;
  display: flex;
  flex-direction: column;
  justify-content: center;
  padding: 16px;
}

.hero-badge {
  display: inline-block;
  align-self: flex-start;
  background: rgba(37, 99, 235, 0.25);
  border: 1px solid rgba(96, 165, 250, 0.4);
  color: #93c5fd;
  padding: 4px 12px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 600;
  margin-bottom: 14px;
}

.login-hero h1 {
  margin: 0 0 12px;
  font-size: 30px;
  line-height: 1.25;
}

.hero-desc {
  color: #cbd5e1;
  font-size: 14px;
  line-height: 1.65;
  margin: 0 0 18px;
}

.hero-list {
  list-style: none;
  padding: 0;
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
  font-size: 13.5px;
  color: #e2e8f0;
}

.hero-list li {
  background: rgba(255, 255, 255, 0.05);
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: 8px;
  padding: 9px 12px;
}

.login-card {
  background: #ffffff;
  border-radius: 14px;
  padding: 26px 28px;
  box-shadow: 0 20px 50px rgba(0, 0, 0, 0.35);
}

.login-card h2 {
  margin: 0 0 4px;
  font-size: 20px;
}

.login-tip {
  margin: 0 0 18px;
  font-size: 12.5px;
  color: #64748b;
}

.quick-box {
  margin-top: 18px;
  padding-top: 14px;
  border-top: 1px solid #e2e8f0;
}

.quick-title {
  font-size: 12px;
  color: #64748b;
  margin-bottom: 8px;
}

.quick-grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 7px;
}

.quick-btn {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 7px 10px;
  border: 1px solid #e2e8f0;
  background: #f8fafc;
  border-radius: 7px;
  cursor: pointer;
  font-size: 12px;
  transition: all 0.15s;
}

.quick-btn:hover {
  border-color: #2563eb;
  background: #eff6ff;
}

.quick-btn.is-customer {
  border-color: #a7f3d0;
  background: #ecfdf5;
}

.q-role {
  font-weight: 600;
  color: #0f172a;
}

.q-user {
  font-size: 11px;
  color: #64748b;
}
</style>
