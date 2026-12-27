<template>
  <div class="page-wrap">
    <div class="page-header">
      <div>
        <h1 class="page-title">订单拣货出库</h1>
        <div class="page-subtitle">按拣货单逐库位拣货并复核打包交接，出库完成后自动扣减待出库并生成销售出库账单</div>
      </div>
      <div style="display: flex; gap: 8px">
        <el-button plain @click="router.push('/devices/ptl')">亮灯货架模拟</el-button>
        <el-button @click="loadTasks">刷新任务</el-button>
      </div>
    </div>

    <div class="panel-card">
      <el-table :data="tasks" border stripe size="small" v-loading="loading" row-key="task_no" default-expand-all>
        <el-table-column type="expand">
          <template #default="{ row }">
            <div style="padding: 8px 18px; background: #f8fafc">
              <el-table :data="row.lines" border size="small">
                <el-table-column prop="location_code" label="目标拣货库位" width="150">
                  <template #default="s">
                    <span class="mono" style="font-weight: 700">{{ s.row.location_code }}</span>
                    <el-tag v-if="s.row.loc_frozen" type="danger" size="small" style="margin-left: 4px">盘点冻结</el-tag>
                  </template>
                </el-table-column>
                <el-table-column prop="sku_code" label="SKU 编码" width="165" />
                <el-table-column prop="cn_name" label="商品名称" show-overflow-tooltip />
                <el-table-column label="拣货进度" width="110" align="center">
                  <template #default="s"><strong>{{ s.row.picked_qty }}</strong> / {{ s.row.qty }}</template>
                </el-table-column>
                <el-table-column label="声光标签状态" width="145" align="center">
                  <template #default="s">
                    <el-tag v-if="s.row.ptl_status === 'LIT'" type="warning" effect="dark" size="small">亮灯中 ({{ s.row.ptl_tag_address }})</el-tag>
                    <el-tag v-else-if="s.row.ptl_status === 'ALARM'" type="danger" effect="dark" size="small">声光报警异常</el-tag>
                    <el-tag v-else-if="s.row.ptl_status === 'CONFIRMED'" type="success" size="small">已确认拣出</el-tag>
                    <el-tag v-else-if="s.row.ptl_status === 'FALLBACK_WEB'" type="info" size="small">已回退 Web</el-tag>
                    <span v-else style="color: #94a3b8">Web 拣货</span>
                  </template>
                </el-table-column>
                <el-table-column label="Web 逐行拣货" width="130" align="center">
                  <template #default="s">
                    <el-button
                      v-if="['PENDING','PICKING'].includes(row.status) && s.row.picked_qty < s.row.qty"
                      size="small"
                      type="primary"
                      plain
                      @click="pickLine(row.task_no, s.row.id, s.row.qty)"
                    >
                      确认拣出({{ s.row.qty }})
                    </el-button>
                    <span v-else style="color: #059669; font-size: 12px">已拣齐</span>
                  </template>
                </el-table-column>
              </el-table>
            </div>
          </template>
        </el-table-column>
        <el-table-column prop="task_no" label="出库单号 (CK)" width="160"><template #default="{ row }"><span class="mono" style="font-weight: 700">{{ row.task_no }}</span></template></el-table-column>
        <el-table-column prop="order_no" label="关联订单号" width="155" />
        <el-table-column prop="customer_name" label="客户 / 渠道" min-width="140" show-overflow-tooltip />
        <el-table-column label="执行模式" width="115" align="center">
          <template #default="{ row }">
            <el-tag :type="row.execution_mode === 'PTL' ? 'warning' : 'info'" effect="dark" size="small">
              {{ row.execution_mode === 'PTL' ? '声光亮灯 PTL' : 'Web 管理台' }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column label="拣货进度" width="105" align="center">
          <template #default="{ row }"><strong>{{ row.picked_qty }}</strong> / {{ row.total_qty }}</template>
        </el-table-column>
        <el-table-column label="状态" width="120" align="center"><template #default="{ row }"><StatusBadge :status="row.status" /></template></el-table-column>
        <el-table-column label="操作" width="250" fixed="right">
          <template #default="{ row }">
            <template v-if="['PENDING','PICKING'].includes(row.status)">
              <el-button size="small" type="primary" @click="pickAll(row.task_no)">确认整单已拣齐（共 {{ row.total_qty }} 件）</el-button>
              <el-button size="small" plain @click="triggerPtl(row.task_no)">下发亮灯</el-button>
            </template>
            <el-button v-else-if="row.status === 'PACKING'" size="small" type="success" @click="completeOutbound(row.task_no)">
              复核打包交接出库
            </el-button>
            <span v-else style="color: #94a3b8; font-size: 12px">{{ row.completed_at || '已结束' }}</span>
          </template>
        </el-table-column>
      </el-table>
    </div>
  </div>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import http from '../../api/http'
import StatusBadge from '../../components/StatusBadge.vue'

const router = useRouter()
const loading = ref(false)
const tasks = ref<any[]>([])

async function loadTasks() {
  loading.value = true
  try {
    const res: any = await http.get('/outbound/tasks', { params: { sourceType: 'ORDER' } })
    tasks.value = res.data || []
  } finally {
    loading.value = false
  }
}

async function pickLine(taskNo: string, lineId: number, qty: number) {
  const res: any = await http.post(`/outbound/${taskNo}/pick`, { lineId, pickedQty: qty })
  ElMessage.success(res.message)
  await loadTasks()
}

async function pickAll(taskNo: string) {
  const res: any = await http.post(`/outbound/${taskNo}/pick`, { pickAll: true })
  ElMessage.success(res.message)
  await loadTasks()
}

async function triggerPtl(taskNo: string) {
  const res: any = await http.post(`/outbound/${taskNo}/dispatch-ptl`)
  ElMessage.info(res.message)
  await loadTasks()
}

async function completeOutbound(taskNo: string) {
  const res: any = await http.post(`/outbound/${taskNo}/complete`)
  ElMessage.success(res.message)
  await loadTasks()
}

onMounted(loadTasks)
</script>
