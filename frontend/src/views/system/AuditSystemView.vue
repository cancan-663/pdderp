<template>
  <div class="page-wrap">
    <div class="page-header">
      <div>
        <h1 class="page-title">操作日志与系统设置</h1>
        <div class="page-subtitle">完整记录每一笔单据审批、库存变动与参数调整轨迹，支持重推异常出库任务及系统开关管理</div>
      </div>
      <div style="display: flex; gap: 8px">
        <el-button plain @click="resetWarehouse('DEMO')">重置为演示数据</el-button>
        <el-button type="danger" plain @click="resetWarehouse('EMPTY')">清空业务数据（正式启用）</el-button>
      </div>
    </div>

    <el-tabs v-model="tab" class="panel-card">
      <el-tab-pane label="全量操作审计日志" name="audit">
        <div style="display: flex; gap: 10px; margin-bottom: 12px; flex-wrap: wrap">
          <el-input v-model="q.module" placeholder="按模块筛选" size="small" style="width: 150px" clearable />
          <el-input v-model="q.operator" placeholder="按操作人筛选" size="small" style="width: 140px" clearable />
          <el-input v-model="q.docNo" placeholder="按单据号筛选" size="small" style="width: 170px" clearable />
          <el-button size="small" type="primary" plain @click="loadAudit">查询</el-button>
        </div>
        <el-table :data="logs" border stripe size="small" max-height="460">
          <el-table-column prop="created_at" label="时间" width="150" />
          <el-table-column prop="operator" label="操作人" width="95" />
          <el-table-column prop="role" label="角色" width="95" />
          <el-table-column prop="terminal" label="终端" width="80" align="center" />
          <el-table-column prop="module" label="模块" width="115" />
          <el-table-column prop="action" label="动作说明" min-width="200" />
          <el-table-column prop="doc_no" label="关联单号" width="150"><template #default="{ row }"><span class="mono">{{ row.doc_no }}</span></template></el-table-column>
          <el-table-column prop="after_value" label="变更详情" show-overflow-tooltip>
            <template #default="{ row }"><code class="mono" style="font-size: 11px">{{ row.after_value }}</code></template>
          </el-table-column>
        </el-table>
      </el-tab-pane>

      <el-tab-pane label="出库推送任务监控" name="mq">
        <el-table :data="mqEvents" border size="small">
          <el-table-column prop="event_id" label="事件ID" width="160" />
          <el-table-column prop="event_type" label="事件类型" width="155" />
          <el-table-column prop="biz_key" label="业务幂等键(订单号)" width="160" />
          <el-table-column label="状态" width="110" align="center">
            <template #default="{ row }">
              <el-tag :type="row.status === 'PROCESSED' ? 'success' : row.status === 'DLQ' ? 'danger' : 'warning'" size="small">{{ row.status }}</el-tag>
            </template>
          </el-table-column>
          <el-table-column prop="retry_count" label="重试次数" width="80" align="center" />
          <el-table-column prop="error_msg" label="失败原因" show-overflow-tooltip />
          <el-table-column prop="created_at" label="创建时间" width="150" />
          <el-table-column label="操作" width="110">
            <template #default="{ row }">
              <el-button v-if="row.status === 'DLQ'" size="small" type="warning" @click="retryMq(row.event_id)">重新推送出库任务</el-button>
              <span v-else style="color: #94a3b8; font-size: 12px">已消费</span>
            </template>
          </el-table-column>
        </el-table>
      </el-tab-pane>

      <el-tab-pane label="系统参数开关 &amp; 7 角色权限矩阵" name="settings">
        <div style="font-weight: 700; margin-bottom: 10px">全局运行参数（仅系统管理员可修改）</div>
        <el-table :data="settings" border size="small" style="margin-bottom: 20px">
          <el-table-column prop="setting_key" label="参数键" width="230" />
          <el-table-column prop="description" label="说明" />
          <el-table-column prop="setting_value" label="当前值" width="140" />
          <el-table-column label="操作" width="150">
            <template #default="{ row }">
              <el-button
                v-if="row.setting_key === 'demo_role_switcher_enabled'"
                size="small"
                type="primary"
                plain
                @click="toggleSetting(row)"
              >
                {{ row.setting_value === 'true' ? '关闭快捷切号' : '开启快捷切号' }}
              </el-button>
              <el-tag v-else-if="row.setting_key === 'costing_method'" size="small" type="info">已冻结不可改</el-tag>
            </template>
          </el-table-column>
        </el-table>

        <div style="font-weight: 700; margin-bottom: 10px">表 9-1 七类岗位权限边界</div>
        <el-table :data="roleMatrix" border size="small">
          <el-table-column prop="role" label="角色" width="140" />
          <el-table-column prop="account" label="演示账号(密码123456)" width="160" />
          <el-table-column prop="allow" label="可执行操作" />
          <el-table-column prop="deny" label="需审批 / 禁止红线" />
        </el-table>
      </el-tab-pane>
    </el-tabs>
  </div>
</template>

<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue'
import { useRoute } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import http from '../../api/http'
import { useAuthStore } from '../../stores/auth'

const route = useRoute()
const auth = useAuthStore()
const tab = ref('audit')
const q = reactive({ module: '', operator: '', docNo: '' })
const logs = ref<any[]>([])
const mqEvents = ref<any[]>([])
const settings = ref<any[]>([])

const roleMatrix = [
  { role: '收货/上架员', account: 'receiver', allow: 'RK/RS/RT 收货登记、上架确认、退货质检、发起复检/销毁申请、PDA 扫码', deny: '禁止修改 SKU 主数据、禁止直改库存、无审批权' },
  { role: '拣货员', account: 'picker', allow: 'Web/声光标签/PDA 拣货、复核打包交接、手动下架-出库 SC', deny: '禁止执行手动下架-销毁 XH 与审批' },
  { role: '盘点员', account: 'counter', allow: '盲盘建单与实盘录入、库位移库、销毁双人复核', deny: '盘点盈亏调整必须经主管审批后才修改台账' },
  { role: '仓库主管', account: 'supervisor', allow: '审批盘点盈亏、审批不良品复检、审批销毁单与物理销毁确认、主数据维护', deny: '销毁单强制双人复核（复核人 ≠ 下架人）+ 影像留证' },
  { role: '客服/订单', account: 'sales', allow: '订单审核确认推单、取消订单释放待出库、拼多多订单导入、客户与价格维护', deny: '价格修改强制留痕，不影响历史订单快照' },
  { role: '财务', account: 'finance', allow: '三类账单日/月/年查询审核导出、每日三方对账执行与异常处理、销毁双人复核', deny: '严格禁止手工录入或篡改账单金额' },
  { role: '系统管理员', account: 'admin', allow: '全模块管理、表 3-1 字典、外设注册测试启停、系统参数与空仓重置', deny: '同样禁止直接改库存数量，所有变动必须走单据与审计' }
]

async function loadAudit() {
  const res: any = await http.get('/system/audit-logs', { params: q })
  logs.value = res.data || []
}

async function loadAll() {
  const [aRes, mRes, sRes]: any = await Promise.all([
    http.get('/system/audit-logs', { params: q }),
    http.get('/system/mq-events'),
    http.get('/auth/settings')
  ])
  logs.value = aRes.data || []
  mqEvents.value = mRes.data || []
  settings.value = sRes.data || []
}

async function retryMq(eventId: string) {
  const res: any = await http.post(`/system/mq-events/${eventId}/retry`)
  ElMessage.success(res.message)
  await loadAll()
}

async function toggleSetting(row: any) {
  const nextVal = row.setting_value === 'true' ? 'false' : 'true'
  const res: any = await http.put(`/auth/settings/${row.setting_key}`, { value: nextVal })
  ElMessage.success(res.message)
  await Promise.all([loadAll(), auth.refreshMe()])
}

async function resetWarehouse(mode: 'EMPTY' | 'DEMO') {
  const msg =
    mode === 'EMPTY'
      ? '确认清空所有演示单据、台账、SKU 和字典，重置为空仓以便正式投入使用吗？（保留 7 大库区与系统账号）'
      : '确认重置数据库并重新载入全套手机壳行业演示数据吗？'
  await ElMessageBox.confirm(msg, '高风险系统重置确认', { type: 'warning' })
  const res: any = await http.post('/auth/reset-warehouse', { mode })
  ElMessage.success(res.message)
  await loadAll()
}

onMounted(() => {
  if (route.query.tab === 'mq') tab.value = 'mq'
  loadAll()
})
</script>
