<template>
  <div class="page-wrap">
    <div class="page-header">
      <div>
        <h2 class="page-title">工业无线 PDA 扫码模拟器（支持断网离线队列 + 幂等补传）</h2>
        <div class="page-subtitle">
          对接表 6-1 全套 <code>/api/pda/*</code> 接口；可开启「模拟仓内断网」体验本地缓存续扫，恢复联网后按时间戳携带唯一幂等键补传，服务端自动去重！
        </div>
      </div>
      <div style="display: flex; gap: 10px; align-items: center">
        <el-switch v-model="offlineMode" active-text="模拟仓内断网" inactive-text="Wi-Fi 在线" active-color="#ef4444" />
        <el-button type="warning" :disabled="offlineQueue.length === 0 || offlineMode" @click="syncOfflineQueue">
          一键按时间戳幂等补传 ({{ offlineQueue.length }})
        </el-button>
      </div>
    </div>

    <div class="pda-layout">
      <!-- 左侧工业 PDA 掌机仿真 -->
      <div class="pda-device">
        <div class="pda-status-bar">
          <span>PDA-SIM-01 · Android WMS</span>
          <span :style="{ color: offlineMode ? '#fca5a5' : '#86efac', fontWeight: 700 }">
            {{ offlineMode ? '● 离线缓存中' : '● Wi-Fi 5G 已连' }}
          </span>
        </div>

        <el-tabs v-model="pdaTab" stretch class="pda-tabs">
          <el-tab-pane label="扫码收货" name="receive">
            <el-form label-position="top" size="small">
              <el-form-item label="扫描 SKU 条码">
                <el-select v-model="fReceive.skuCode" filterable style="width: 100%" placeholder="扫码或点选 SKU">
                  <el-option v-for="s in skus" :key="s.sku_code" :label="`${s.sku_code} · ${s.cn_name}`" :value="s.sku_code" />
                </el-select>
              </el-form-item>
              <el-form-item label="收货件数"><el-input-number v-model="fReceive.qty" :min="1" style="width: 100%" /></el-form-item>
              <el-form-item label="箱码(可选)"><el-input v-model="fReceive.boxCode" placeholder="BOX-SCAN-001" /></el-form-item>
              <el-button type="primary" style="width: 100%" @click="execPda('/pda/receive', { ...fReceive })">确认扫码收货</el-button>
            </el-form>
          </el-tab-pane>

          <el-tab-pane label="扫码上架" name="putaway">
            <el-form label-position="top" size="small">
              <el-form-item label="1. 扫 SKU 码">
                <el-select v-model="fPutaway.skuCode" filterable style="width: 100%">
                  <el-option v-for="s in skus" :key="s.sku_code" :label="`${s.sku_code} · ${s.cn_name}`" :value="s.sku_code" />
                </el-select>
              </el-form-item>
              <el-form-item label="2. 扫目标库位码">
                <el-select v-model="fPutaway.locationCode" filterable style="width: 100%">
                  <el-option v-for="l in sellableLocs" :key="l.location_code" :label="`${l.location_code} (${l.zone_name})`" :value="l.location_code" />
                </el-select>
              </el-form-item>
              <el-form-item label="3. 件数"><el-input-number v-model="fPutaway.qty" :min="1" style="width: 100%" /></el-form-item>
              <el-button type="success" style="width: 100%" @click="execPda('/pda/putaway', { ...fPutaway })">确认扫码上架</el-button>
            </el-form>
          </el-tab-pane>

          <el-tab-pane label="扫码移库" name="move">
            <el-form label-position="top" size="small">
              <el-form-item label="源库位">
                <el-select v-model="fMove.fromLocation" filterable style="width: 100%">
                  <el-option v-for="l in sellableLocs" :key="l.location_code" :label="l.location_code" :value="l.location_code" />
                </el-select>
              </el-form-item>
              <el-form-item label="SKU 条码">
                <el-select v-model="fMove.skuCode" filterable style="width: 100%">
                  <el-option v-for="s in skus" :key="s.sku_code" :label="s.sku_code" :value="s.sku_code" />
                </el-select>
              </el-form-item>
              <el-form-item label="目的库位">
                <el-select v-model="fMove.toLocation" filterable style="width: 100%">
                  <el-option v-for="l in sellableLocs" :key="l.location_code" :label="l.location_code" :value="l.location_code" />
                </el-select>
              </el-form-item>
              <el-form-item label="移库数"><el-input-number v-model="fMove.qty" :min="1" style="width: 100%" /></el-form-item>
              <el-button type="primary" style="width: 100%" @click="execPda('/pda/move', { ...fMove })">确认扫码移库</el-button>
            </el-form>
          </el-tab-pane>

          <el-tab-pane label="扫码拣货" name="pick">
            <el-form label-position="top" size="small">
              <el-form-item label="出库任务号">
                <el-select v-model="fPick.taskNo" style="width: 100%">
                  <el-option v-for="t in activeTasks" :key="t.task_no" :label="`${t.task_no} (${t.picked_qty}/${t.total_qty})`" :value="t.task_no" />
                </el-select>
              </el-form-item>
              <el-form-item label="库位码"><el-input v-model="fPick.locationCode" placeholder="扫库位码如 A-01-01-1-01" /></el-form-item>
              <el-form-item label="SKU 码"><el-input v-model="fPick.skuCode" placeholder="扫 SKU 码如 XD-IF18-BLUE" /></el-form-item>
              <el-form-item label="拣货数"><el-input-number v-model="fPick.qty" :min="1" style="width: 100%" /></el-form-item>
              <el-button type="warning" style="width: 100%" @click="execPda('/pda/pick', { ...fPick })">扫码核对拣货</el-button>
            </el-form>
          </el-tab-pane>
        </el-tabs>
      </div>

      <!-- 右侧：本地离线续扫队列 & 补传回报日志 -->
      <div style="display: flex; flex-direction: column; gap: 14px">
        <div class="panel-card">
          <div style="font-weight: 700; margin-bottom: 8px">PDA 本地离线缓存队列（断网续扫）</div>
          <el-table :data="offlineQueue" border size="small" empty-text="当前无离线积压数据（开启上方「模拟仓内断网」后再扫码即可测试离线续扫）">
            <el-table-column prop="idemKey" label="幂等唯一键" width="170" />
            <el-table-column prop="endpoint" label="接口" width="130" />
            <el-table-column label="扫码载荷" show-overflow-tooltip>
              <template #default="{ row }"><code class="mono" style="font-size: 11px">{{ JSON.stringify(row.payload) }}</code></template>
            </el-table-column>
            <el-table-column prop="createdAt" label="扫码时间" width="150" />
          </el-table>
        </div>

        <div class="panel-card">
          <div style="font-weight: 700; margin-bottom: 8px">PDA 实时交互与幂等去重回报</div>
          <el-table :data="pdaLogs" border size="small" max-height="260">
            <el-table-column prop="time" label="时间" width="90" />
            <el-table-column prop="endpoint" label="操作" width="120" />
            <el-table-column prop="result" label="服务端响应" />
          </el-table>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { ElMessage } from 'element-plus'
import http from '../../api/http'

const STORAGE_KEY = 'pda_offline_queue_v1'
const pdaTab = ref('receive')
const offlineMode = ref(false)
const skus = ref<any[]>([])
const locations = ref<any[]>([])
const activeTasks = ref<any[]>([])
const offlineQueue = ref<any[]>(JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]'))
const pdaLogs = ref<any[]>([])

const sellableLocs = computed(() => locations.value.filter((l) => l.sellable_flag === 1 && !l.frozen))

const fReceive = reactive({ skuCode: '', qty: 5, boxCode: '' })
const fPutaway = reactive({ skuCode: '', locationCode: '', qty: 5 })
const fMove = reactive({ fromLocation: '', skuCode: '', toLocation: '', qty: 5 })
const fPick = reactive({ taskNo: '', locationCode: '', skuCode: '', qty: 1 })

function saveQueue() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(offlineQueue.value))
}

function pushLog(endpoint: string, result: string) {
  const t = new Date().toTimeString().slice(0, 8)
  pdaLogs.value.unshift({ time: t, endpoint, result })
}

async function execPda(endpoint: string, payload: Record<string, any>) {
  const idemKey = `PDA-${Date.now()}-${Math.random().toString(36).slice(2, 7).toUpperCase()}`
  if (offlineMode.value) {
    offlineQueue.value.push({ idemKey, endpoint, payload, createdAt: new Date().toLocaleTimeString() })
    saveQueue()
    ElMessage.warning(`当前处于断网模式：已写入 PDA 本地离线队列（幂等键 ${idemKey}），恢复联网后可补传`)
    pushLog(endpoint, `[离线缓存] 已暂存本地，idemKey=${idemKey}`)
    return
  }

  const res: any = await http.post(endpoint, { ...payload, idemKey }, { headers: { 'x-terminal': 'PDA', 'x-idempotency-key': idemKey } })
  ElMessage.success(res.message)
  pushLog(endpoint, res.message)
  await loadRefs()
}

async function syncOfflineQueue() {
  if (offlineMode.value) {
    ElMessage.error('请先关闭「模拟仓内断网」恢复联网后再补传')
    return
  }
  const remaining: any[] = []
  let okCount = 0
  for (const item of offlineQueue.value) {
    try {
      const res: any = await http.post(
        item.endpoint,
        { ...item.payload, idemKey: item.idemKey },
        { headers: { 'x-terminal': 'PDA', 'x-idempotency-key': item.idemKey } }
      )
      okCount++
      pushLog(item.endpoint, `[离线补传成功] ${res.message}${res.idempotentReplay ? ' (命中服务端幂等去重)' : ''}`)
    } catch (err: any) {
      remaining.push(item)
      pushLog(item.endpoint, `[补传失败保留] ${err?.response?.data?.message || err.message}`)
    }
  }
  offlineQueue.value = remaining
  saveQueue()
  ElMessage.success(`补传完成：成功 ${okCount} 条，剩余 ${remaining.length} 条`)
  await loadRefs()
}

async function loadRefs() {
  const [sRes, lRes, tRes]: any = await Promise.all([
    http.get('/skus', { params: { status: 'ACTIVE' } }),
    http.get('/locations'),
    http.get('/outbound/tasks', { params: { sourceType: 'ORDER' } })
  ])
  skus.value = sRes.data || []
  locations.value = lRes.data || []
  activeTasks.value = (tRes.data || []).filter((t: any) => ['PENDING', 'PICKING'].includes(t.status))
  if (!fReceive.skuCode && skus.value[0]) {
    fReceive.skuCode = skus.value[0].sku_code
    fPutaway.skuCode = skus.value[0].sku_code
    fMove.skuCode = skus.value[0].sku_code
  }
}

onMounted(loadRefs)
</script>

<style scoped>
.pda-layout {
  display: grid;
  grid-template-columns: 360px 1fr;
  gap: 16px;
  align-items: start;
}

@media (max-width: 900px) {
  .pda-layout {
    grid-template-columns: 1fr;
  }
}

.pda-device {
  background: #1e293b;
  border: 6px solid #0f172a;
  border-radius: 22px;
  padding: 14px;
  box-shadow: 0 14px 36px rgba(15, 23, 42, 0.25);
}

.pda-status-bar {
  display: flex;
  justify-content: space-between;
  font-size: 11.5px;
  color: #cbd5e1;
  margin-bottom: 10px;
  padding: 0 4px;
}

.pda-tabs {
  background: #ffffff;
  border-radius: 12px;
  padding: 10px 12px 14px;
}
</style>
