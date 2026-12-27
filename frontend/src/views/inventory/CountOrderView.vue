<template>
  <div class="page-wrap">
    <div class="page-header">
      <div>
        <h1 class="page-title">库存盘点</h1>
        <div class="page-subtitle">盘点期间自动冻结目标库位并从可售库存中隔离；录入时隐藏账面数量，支持暂存进度，审批通过后自动解冻</div>
      </div>
      <el-button type="primary" @click="createDialog = true">开启新盘点</el-button>
    </div>

    <div class="panel-card">
      <el-table :data="counts" class="clean-table" v-loading="loading">
        <el-table-column label="盘点单号" width="170">
          <template #default="{ row }"><span class="mono" style="font-weight: 700">{{ row.doc_no }}</span></template>
        </el-table-column>
        <el-table-column label="盘点方式" width="120">
          <template #default="{ row }">{{ row.scope === 'FULL' ? '全仓全盘' : row.scope === 'ZONE' ? '按库区抽盘' : '指定库位盘点' }}</template>
        </el-table-column>
        <el-table-column prop="target_zones" label="涉及库区" width="140" />
        <el-table-column label="录入进度" width="130" align="center">
          <template #default="{ row }">
            <span class="num-cell">{{ countFilled(row.items) }} / {{ row.items?.length || 0 }} 项</span>
          </template>
        </el-table-column>
        <el-table-column label="状态" width="125" align="center"><template #default="{ row }"><StatusBadge :status="row.status" /></template></el-table-column>
        <el-table-column prop="operator" label="盘点人" width="95" />
        <el-table-column prop="approver" label="审批主管" width="95" />
        <el-table-column prop="created_at" label="创建时间" width="155" />
        <el-table-column label="操作" width="190" align="right" fixed="right">
          <template #default="{ row }">
            <el-button v-if="row.status === 'IN_PROGRESS'" type="primary" size="small" @click="openBlindInput(row)">录入实盘数</el-button>
            <el-button v-if="row.status === 'PENDING_APPROVAL'" type="warning" size="small" @click="openApprove(row)">主管审批差异</el-button>
            <el-button v-if="['COMPLETED','REJECTED'].includes(row.status)" link type="primary" size="small" @click="openApprove(row)">查看详情</el-button>
          </template>
        </el-table-column>
      </el-table>
    </div>

    <!-- 新建盘点单 -->
    <el-dialog v-model="createDialog" title="开启新盘点任务" width="480px">
      <el-alert type="info" :closable="false" title="开启盘点后，涉及库位的良品将自动转入「盘点冻结」，盘点结束自动解冻恢复可售。" style="margin-bottom: 14px" />
      <el-form :model="createForm" label-width="95px">
        <el-form-item label="盘点方式">
          <el-radio-group v-model="createForm.scope">
            <el-radio value="CYCLE">指定库位盘点</el-radio>
            <el-radio value="ZONE">按库区抽盘</el-radio>
            <el-radio value="FULL">全仓全盘</el-radio>
          </el-radio-group>
        </el-form-item>
        <el-form-item v-if="createForm.scope === 'ZONE'" label="选择库区">
          <el-checkbox-group v-model="createForm.zoneCodes">
            <el-checkbox value="PICK">拣货区（亮灯区）</el-checkbox>
            <el-checkbox value="GOOD_STORE">良品存储区</el-checkbox>
          </el-checkbox-group>
        </el-form-item>
        <el-form-item v-if="createForm.scope === 'CYCLE'" label="选择库位">
          <el-select v-model="createForm.locationCodes" multiple filterable style="width: 100%" placeholder="选择需要冻结盘点的库位">
            <el-option v-for="l in sellableLocs" :key="l.location_code" :label="`${l.location_code} (${l.zone_name})`" :value="l.location_code" />
          </el-select>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="createDialog = false">取消</el-button>
        <el-button type="primary" @click="submitCreate">冻结库位并开始盘点</el-button>
      </template>
    </el-dialog>

    <!-- 盲盘录入弹窗（默认留空绝不填 0，带录入进度条、未填检查与暂存草稿） -->
    <el-dialog v-model="blindDialog" :title="`录入实盘数 · ${activeCount?.doc_no}`" width="800px">
      <div class="blind-progress-bar">
        <div>
          <strong>盘点进度：已填 {{ blindFilledCount }} / {{ blindRows.length }} 项</strong>
          <span v-if="blindUnfilledCount > 0" style="color: #b45309; margin-left: 10px">
            尚有 {{ blindUnfilledCount }} 项未填（确认无货请显式输入 0）
          </span>
          <span v-else style="color: #047857; margin-left: 10px">全部盘点项已录入完成</span>
        </div>
        <el-progress
          :percentage="blindRows.length ? Math.round((blindFilledCount / blindRows.length) * 100) : 0"
          :stroke-width="8"
          style="width: 180px"
        />
      </div>

      <el-table :data="blindRows" class="clean-table" size="small" max-height="420">
        <el-table-column prop="location_code" label="冻结库位" width="145">
          <template #default="{ row }"><span class="mono" style="font-weight: 600">{{ row.location_code }}</span></template>
        </el-table-column>
        <el-table-column label="商品 / SKU" min-width="200">
          <template #default="{ row }">
            <div style="font-weight: 600">{{ row.cn_name }}</div>
            <div class="mono" style="font-size: 11.5px; color: #64748b">{{ row.sku_code }}</div>
          </template>
        </el-table-column>
        <el-table-column label="实盘数量（必填）" width="150">
          <template #default="{ row }">
            <el-input-number
              v-model="row.actualQty"
              :min="0"
              :step="1"
              :value-on-clear="null"
              controls-position="right"
              placeholder="请输入实盘数"
              size="small"
              style="width: 100%"
              :class="{ 'unfilled-input': showMissingHighlight && isBlankQty(row.actualQty) }"
            />
          </template>
        </el-table-column>
        <el-table-column label="现场备注（可选）" width="170">
          <template #default="{ row }"><el-input v-model="row.reason" size="small" placeholder="发现异常可备注" /></template>
        </el-table-column>
      </el-table>

      <template #footer>
        <div style="display: flex; justify-content: space-between; width: 100%">
          <el-button @click="saveBlindDraft">暂存进度</el-button>
          <div>
            <el-button @click="blindDialog = false">取消</el-button>
            <el-button type="primary" @click="submitBlind">提交实盘结果并核对差异</el-button>
          </div>
        </div>
      </template>
    </el-dialog>

    <!-- 主管审批差异 / 历史详情弹窗 -->
    <el-dialog v-model="approveDialog" :title="`盘点差异详情 · ${activeCount?.doc_no}`" width="840px">
      <el-table :data="activeCount?.items || []" class="clean-table" size="small">
        <el-table-column prop="location_code" label="库位" width="140" />
        <el-table-column label="商品 / SKU" min-width="190">
          <template #default="{ row }">
            <div style="font-weight: 600">{{ row.cn_name }}</div>
            <div class="mono" style="font-size: 11.5px; color: #64748b">{{ row.sku_code }}</div>
          </template>
        </el-table-column>
        <el-table-column prop="book_qty" label="账面数" width="80" align="right" />
        <el-table-column prop="actual_qty" label="实盘数" width="80" align="right" />
        <el-table-column label="盈亏差异" width="90" align="right">
          <template #default="{ row }">
            <span :class="row.diff_qty > 0 ? 'num-success' : row.diff_qty < 0 ? 'num-danger' : 'num-zero'">
              {{ row.diff_qty > 0 ? '+' + row.diff_qty : row.diff_qty }}
            </span>
          </template>
        </el-table-column>
        <el-table-column label="调整原因（有差异必填）" min-width="190">
          <template #default="{ row }">
            <el-input v-if="activeCount?.status === 'PENDING_APPROVAL' && row.diff_qty !== 0" v-model="row.reason" size="small" placeholder="请填写盈亏原因" />
            <span v-else>{{ row.reason || '—' }}</span>
          </template>
        </el-table-column>
      </el-table>
      <div v-if="activeCount?.status === 'PENDING_APPROVAL'" style="margin-top: 14px">
        <el-input v-model="approveRemark" placeholder="主管审批意见（审批通过后自动修正台账并解冻库位，盘亏计入损耗）" />
      </div>
      <template #footer>
        <el-button @click="approveDialog = false">关闭</el-button>
        <template v-if="activeCount?.status === 'PENDING_APPROVAL'">
          <el-button type="danger" plain @click="submitApprove(false)">驳回并解冻</el-button>
          <el-button type="primary" @click="submitApprove(true)">审批通过并调整库存</el-button>
        </template>
      </template>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { ElMessage } from 'element-plus'
import http from '../../api/http'
import StatusBadge from '../../components/StatusBadge.vue'

const loading = ref(false)
const counts = ref<any[]>([])
const locations = ref<any[]>([])
const sellableLocs = computed(() => locations.value.filter((l) => l.sellable_flag === 1 && !l.frozen))

const createDialog = ref(false)
const createForm = reactive<any>({ scope: 'CYCLE', zoneCodes: ['PICK'], locationCodes: [] })

const blindDialog = ref(false)
const approveDialog = ref(false)
const activeCount = ref<any>(null)
const blindRows = ref<any[]>([])
const showMissingHighlight = ref(false)
const approveRemark = ref('')

const isBlankQty = (v: any) => v === null || v === undefined || v === ''

const blindFilledCount = computed(() => blindRows.value.filter((r) => !isBlankQty(r.actualQty)).length)
const blindUnfilledCount = computed(() => blindRows.value.length - blindFilledCount.value)

function countFilled(items: any[] = []) {
  return items.filter((it) => !isBlankQty(it.actual_qty)).length
}

async function loadAll() {
  loading.value = true
  try {
    const [cRes, lRes]: any = await Promise.all([http.get('/inventory/counts'), http.get('/locations')])
    counts.value = cRes.data || []
    locations.value = lRes.data || []
  } finally {
    loading.value = false
  }
}

async function submitCreate() {
  const res: any = await http.post('/inventory/counts', createForm)
  ElMessage.success(res.message)
  createDialog.value = false
  await loadAll()
}

function openBlindInput(row: any) {
  activeCount.value = row
  showMissingHighlight.value = false
  // 严格默认留空（保留已暂存的数字，未填项绝不自动填 0！）
  blindRows.value = (row.items || []).map((it: any) => ({
    ...it,
    actualQty: isBlankQty(it.actual_qty) ? undefined : Number(it.actual_qty)
  }))
  blindDialog.value = true
}

async function saveBlindDraft() {
  const res: any = await http.post(`/inventory/counts/${activeCount.value.doc_no}/draft`, {
    entries: blindRows.value.map((r) => ({ id: r.id, actualQty: isBlankQty(r.actualQty) ? null : r.actualQty, reason: r.reason }))
  })
  ElMessage.success(res.message)
  await loadAll()
}

async function submitBlind() {
  if (blindUnfilledCount.value > 0) {
    showMissingHighlight.value = true
    ElMessage.warning(`尚有 ${blindUnfilledCount.value} 项未录入实盘数，请全部填写后再提交（确认无货请明确输入 0）`)
    return
  }
  const res: any = await http.post(`/inventory/counts/${activeCount.value.doc_no}/submit`, {
    entries: blindRows.value.map((r) => ({ id: r.id, actualQty: r.actualQty, reason: r.reason }))
  })
  ElMessage.success(res.message)
  blindDialog.value = false
  await loadAll()
}

function openApprove(row: any) {
  activeCount.value = row
  approveRemark.value = ''
  approveDialog.value = true
}

async function submitApprove(approve: boolean) {
  const reasons: Record<number, string> = {}
  for (const it of activeCount.value.items || []) {
    if (it.reason) reasons[it.id] = it.reason
  }
  const res: any = await http.post(`/inventory/counts/${activeCount.value.doc_no}/approve`, {
    approve,
    remark: approveRemark.value,
    reasons
  })
  ElMessage.success(res.message)
  approveDialog.value = false
  await loadAll()
}

onMounted(loadAll)
</script>

<style scoped>
.blind-progress-bar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  background: #f8fafc;
  border: 1px solid #e2e8f0;
  border-radius: 10px;
  padding: 12px 14px;
  margin-bottom: 14px;
  font-size: 13px;
}

:deep(.unfilled-input .el-input__wrapper) {
  box-shadow: 0 0 0 1px #b42332 inset !important;
  background: #fef2f2;
}
</style>
