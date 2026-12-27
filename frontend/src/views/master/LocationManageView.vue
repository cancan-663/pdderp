<template>
  <div class="page-wrap">
    <div class="page-header">
      <div>
        <h2 class="page-title">7 大标准库区与五段式库位管理</h2>
        <div class="page-subtitle">分区受控混放：拣货区默认一库位一 SKU（适配声光标签亮灯），存储/暂存区按 sku_limit 与 capacity 校验</div>
      </div>
      <div style="display: flex; gap: 8px">
        <el-button type="primary" @click="openCreateLoc">新增五段式库位</el-button>
        <el-button @click="openPrintLocs">打印库位条码</el-button>
      </div>
    </div>

    <div class="zone-strip">
      <div
        v-for="z in zones"
        :key="z.zone_code"
        class="zone-pill"
        :class="{ active: zoneFilter === z.zone_code }"
        @click="zoneFilter = zoneFilter === z.zone_code ? '' : z.zone_code"
      >
        <div class="z-top">
          <span class="z-name">{{ z.zone_name }}</span>
          <el-tag size="small" :type="z.sellable_flag ? 'success' : 'info'">{{ z.sellable_flag ? '计入在仓可售' : '不计可售' }}</el-tag>
        </div>
        <div class="z-desc">{{ z.purpose }}</div>
        <div class="z-meta">库位数：{{ z.location_count }} · 默认混放上限：{{ z.default_sku_limit }} SKU</div>
      </div>
    </div>

    <div class="panel-card">
      <div style="display: flex; gap: 10px; margin-bottom: 12px">
        <el-input v-model="keyword" placeholder="搜索库位编码或电子标签地址" style="width: 260px" clearable />
        <el-button @click="loadData">刷新</el-button>
      </div>

      <el-table :data="filteredLocations" border stripe size="small" v-loading="loading">
        <el-table-column prop="location_code" label="五段式库位编码" width="165">
          <template #default="{ row }"><span class="mono" style="font-weight: 700">{{ row.location_code }}</span></template>
        </el-table-column>
        <el-table-column prop="zone_name" label="所属库区" width="140" />
        <el-table-column label="可售口径" width="110" align="center">
          <template #default="{ row }">
            <el-tag size="small" :type="row.sellable_flag ? 'success' : 'info'">{{ row.sellable_flag ? '计入在仓' : '隔离非可售' }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="tag_address" label="绑定电子标签" width="130">
          <template #default="{ row }">
            <el-tag v-if="row.tag_address" type="warning" size="small" class="mono">{{ row.tag_address }}</el-tag>
            <span v-else style="color: #94a3b8">未绑定</span>
          </template>
        </el-table-column>
        <el-table-column label="混放控制（已放/上限）" width="160" align="center">
          <template #default="{ row }">
            <el-tag size="small" :type="row.sku_limit === 1 ? 'primary' : 'info'">
              {{ row.sku_count }} / {{ row.sku_limit }} SKU{{ row.sku_limit === 1 ? ' (一品一位)' : '' }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column label="件数容量" width="180">
          <template #default="{ row }">
            <el-progress :percentage="Math.min(100, Math.round((row.used_qty / Math.max(1, row.capacity)) * 100))" :stroke-width="10" />
            <div style="font-size: 11px; color: #64748b">{{ row.used_qty }} / {{ row.capacity }} 件</div>
          </template>
        </el-table-column>
        <el-table-column label="冻结/状态" width="130">
          <template #default="{ row }">
            <el-tag v-if="row.frozen" type="danger" size="small" effect="dark">盘点冻结中</el-tag>
            <StatusBadge v-else :status="row.status" />
          </template>
        </el-table-column>
        <el-table-column label="操作" width="140" fixed="right">
          <template #default="{ row }">
            <el-button size="small" link type="primary" @click="openEdit(row)">配置容量</el-button>
            <el-button size="small" link @click="printOne(row)">条码</el-button>
          </template>
        </el-table-column>
      </el-table>
    </div>

    <el-dialog v-model="createDialog" title="新增五段式库位（区-巷道-货架-层-位）" width="480px">
      <el-form :model="createForm" label-width="115px">
        <el-form-item label="库位编码" required>
          <el-input v-model="createForm.locationCode" placeholder="例：A-01-02-1-01" />
        </el-form-item>
        <el-form-item label="所属库区" required>
          <el-select v-model="createForm.zoneCode" style="width: 100%" @change="onZoneSelect">
            <el-option v-for="z in zones" :key="z.zone_code" :label="`${z.zone_name} (${z.zone_code})`" :value="z.zone_code" />
          </el-select>
        </el-form-item>
        <el-form-item label="最大容量(件)">
          <el-input-number v-model="createForm.capacity" :min="10" :step="50" />
        </el-form-item>
        <el-form-item label="混放 SKU 上限">
          <el-input-number v-model="createForm.skuLimit" :min="1" :max="100" />
        </el-form-item>
        <el-form-item label="电子标签地址">
          <el-input v-model="createForm.tagAddress" placeholder="可选，如 PTL-A01-07" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="createDialog = false">取消</el-button>
        <el-button type="primary" @click="submitCreate">确认创建</el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="editDialog" :title="`调整库位配置：${editForm.locationCode}`" width="440px">
      <el-form :model="editForm" label-width="115px">
        <el-form-item label="最大容量(件)">
          <el-input-number v-model="editForm.capacity" :min="10" :step="50" />
        </el-form-item>
        <el-form-item label="混放 SKU 上限">
          <el-input-number v-model="editForm.skuLimit" :min="1" :max="100" />
        </el-form-item>
        <el-form-item label="标签地址">
          <el-input v-model="editForm.tagAddress" />
        </el-form-item>
        <el-form-item label="启停状态">
          <el-radio-group v-model="editForm.status">
            <el-radio value="ACTIVE">启用</el-radio>
            <el-radio value="DISABLED">停用</el-radio>
          </el-radio-group>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="editDialog = false">取消</el-button>
        <el-button type="primary" @click="submitEdit">保存配置</el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="printDialog" title="库位条码标签打印预览" width="720px">
      <div class="print-area" style="display: flex; flex-wrap: wrap; gap: 12px">
        <BarcodeLabel
          v-for="l in printList"
          :key="l.location_code"
          badge="库位"
          :code="l.location_code"
          :title="l.zone_name"
          :subtitle="`容量:${l.capacity}件 | SKU上限:${l.sku_limit} | 标签:${l.tag_address || '无'}`"
        />
      </div>
      <template #footer>
        <el-button @click="printDialog = false">关闭</el-button>
        <el-button type="primary" @click="doPrint">立即打印</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { ElMessage } from 'element-plus'
import http from '../../api/http'
import StatusBadge from '../../components/StatusBadge.vue'
import BarcodeLabel from '../../components/BarcodeLabel.vue'

const loading = ref(false)
const zones = ref<any[]>([])
const locations = ref<any[]>([])
const zoneFilter = ref('')
const keyword = ref('')

const createDialog = ref(false)
const createForm = reactive({ locationCode: '', zoneCode: 'PICK', capacity: 300, skuLimit: 1, tagAddress: '' })

const editDialog = ref(false)
const editForm = reactive({ locationCode: '', capacity: 300, skuLimit: 1, tagAddress: '', status: 'ACTIVE' })

const printDialog = ref(false)
const printList = ref<any[]>([])

const filteredLocations = computed(() =>
  locations.value.filter((l) => {
    if (zoneFilter.value && l.zone_code !== zoneFilter.value) return false
    if (keyword.value && !l.location_code.includes(keyword.value.toUpperCase()) && !(l.tag_address || '').includes(keyword.value.toUpperCase())) return false
    return true
  })
)

async function loadData() {
  loading.value = true
  try {
    const [zRes, lRes]: any = await Promise.all([http.get('/zones'), http.get('/locations')])
    zones.value = zRes.data || []
    locations.value = lRes.data || []
  } finally {
    loading.value = false
  }
}

function openCreateLoc() {
  Object.assign(createForm, { locationCode: '', zoneCode: 'PICK', capacity: 300, skuLimit: 1, tagAddress: '' })
  createDialog.value = true
}

function onZoneSelect(code: string) {
  const z = zones.value.find((x) => x.zone_code === code)
  if (z) createForm.skuLimit = z.default_sku_limit
}

async function submitCreate() {
  const res: any = await http.post('/locations', createForm)
  ElMessage.success(res.message)
  createDialog.value = false
  await loadData()
}

function openEdit(row: any) {
  Object.assign(editForm, { locationCode: row.location_code, capacity: row.capacity, skuLimit: row.sku_limit, tagAddress: row.tag_address || '', status: row.status })
  editDialog.value = true
}

async function submitEdit() {
  const res: any = await http.put(`/locations/${editForm.locationCode}`, editForm)
  ElMessage.success(res.message)
  editDialog.value = false
  await loadData()
}

function printOne(row: any) {
  printList.value = [row]
  printDialog.value = true
}

function openPrintLocs() {
  printList.value = filteredLocations.value.slice(0, 12)
  printDialog.value = true
}

function doPrint() {
  window.print()
}

onMounted(loadData)
</script>

<style scoped>
.zone-strip {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(210px, 1fr));
  gap: 10px;
}

.zone-pill {
  background: #fff;
  border: 1.5px solid #e2e8f0;
  border-radius: 9px;
  padding: 11px 13px;
  cursor: pointer;
  transition: all 0.15s;
}

.zone-pill:hover,
.zone-pill.active {
  border-color: #2563eb;
  background: #eff6ff;
}

.z-top {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 6px;
}

.z-name {
  font-weight: 700;
  font-size: 13.5px;
}

.z-desc {
  font-size: 11.5px;
  color: #64748b;
  margin-top: 4px;
}

.z-meta {
  font-size: 11px;
  color: #475569;
  margin-top: 6px;
  font-weight: 600;
}
</style>
