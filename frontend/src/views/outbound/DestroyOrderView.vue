<template>
  <div class="page-wrap">
    <div class="page-header">
      <div>
        <h2 class="page-title">手动下架-销毁（XH · 严格审批 + 双人复核 + 影像留证）</h2>
        <div class="page-subtitle">
          完整闭环：复检判废进入销毁待处理区 → 销毁申请 → 主管审批 → 下架执行 → <strong>双人复核（不同账号）</strong> → 上传影像留证 → 物理销毁并计入损耗账单
        </div>
      </div>
      <el-button type="danger" plain @click="openApply">+ 发起销毁申请</el-button>
    </div>

    <div class="panel-card">
      <div style="font-weight: 700; margin-bottom: 10px">销毁待处理区当前存量（复检判废待销毁）</div>
      <el-table :data="scrapStock" border size="small" empty-text="当前销毁待处理区已清空">
        <el-table-column prop="location_code" label="销毁区库位" width="150" />
        <el-table-column prop="sku_code" label="SKU 编码" width="170" />
        <el-table-column prop="cn_name" label="商品品名" />
        <el-table-column prop="qty" label="待销毁数" width="100" align="center">
          <template #default="{ row }"><span class="stock-chip chip-scrap">{{ row.qty }}</span></template>
        </el-table-column>
        <el-table-column label="预计损耗成本" width="120" align="right">
          <template #default="{ row }">¥{{ (row.qty * Number(row.avg_cost || 0)).toFixed(2) }}</template>
        </el-table-column>
      </el-table>
    </div>

    <div class="panel-card">
      <div style="font-weight: 700; margin-bottom: 10px">销毁单全链路台账（XH）</div>
      <el-table :data="orders" border stripe size="small" v-loading="loading">
        <el-table-column prop="doc_no" label="销毁单号 (XH)" width="160">
          <template #default="{ row }">
            <div class="mono" style="font-weight: 700">{{ row.doc_no }}</div>
            <div v-if="row.reinspect_doc_no" style="font-size: 11px; color: #64748b">源自 {{ row.reinspect_doc_no }}</div>
          </template>
        </el-table-column>
        <el-table-column label="SKU / 数量 / 损失" width="200">
          <template #default="{ row }">
            <div class="mono">{{ row.sku_code }} × <strong>{{ row.qty }}</strong></div>
            <div style="font-size: 11.5px; color: #dc2626">成本损失：¥{{ Number(row.loss_amount).toFixed(2) }}</div>
          </template>
        </el-table-column>
        <el-table-column label="审批 / 下架 / 双人复核留痕" min-width="240">
          <template #default="{ row }">
            <div style="font-size: 12px">申请：{{ row.applicant }} | 审批：{{ row.approver || '待批' }}</div>
            <div style="font-size: 12px">下架：{{ row.taken_off_by || '—' }} | 复核：<strong>{{ row.reviewer || '待双人复核' }}</strong></div>
          </template>
        </el-table-column>
        <el-table-column label="现场影像留证" width="140" align="center">
          <template #default="{ row }">
            <div v-if="row.evidence_urls?.length > 0" style="display: flex; gap: 4px; justify-content: center; flex-wrap: wrap">
              <a v-for="(u, i) in row.evidence_urls" :key="i" :href="u" target="_blank" style="color: #2563eb; font-size: 12px">
                留证{{ i + 1 }}
              </a>
            </div>
            <el-tag v-else type="info" size="small">未上传</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="状态" width="145" align="center"><template #default="{ row }"><StatusBadge :status="row.status" /></template></el-table-column>
        <el-table-column label="流程推进操作" width="260" fixed="right">
          <template #default="{ row }">
            <template v-if="row.status === 'PENDING_APPROVAL'">
              <el-button size="small" type="primary" @click="approveDestroy(row.doc_no, true)">主管审批通过</el-button>
              <el-button size="small" type="danger" plain @click="approveDestroy(row.doc_no, false)">驳回</el-button>
            </template>
            <el-button v-else-if="row.status === 'APPROVED'" size="small" type="warning" @click="takeOff(row.doc_no)">确认下架执行</el-button>
            <el-button v-else-if="row.status === 'TAKEN_OFF'" size="small" type="primary" @click="doubleReview(row.doc_no)">
              双人复核确认
            </el-button>
            <template v-else-if="row.status === 'REVIEWED'">
              <el-button size="small" type="warning" plain @click="openEvidenceUpload(row)">上传影像留证</el-button>
              <el-button size="small" type="danger" @click="completeDestroy(row.doc_no)">确认物理销毁</el-button>
            </template>
            <span v-else style="color: #94a3b8; font-size: 12px">{{ row.destroyed_at || '已结束' }}</span>
          </template>
        </el-table-column>
      </el-table>
    </div>

    <!-- 隐藏文件选择器：真实上传影像文件 -->
    <input ref="evInputRef" type="file" accept="image/*,video/*" style="display: none" @change="onEvidenceFileChange" />

    <!-- 发起销毁申请弹窗 -->
    <el-dialog v-model="applyDialog" title="提交报废销毁申请（XH）" width="480px">
      <el-alert type="warning" :closable="false" title="仅可对销毁待处理区库存申请销毁；不良品区商品请先至「不良品复检」判定报废。" style="margin-bottom: 12px" />
      <el-form :model="applyForm" label-width="95px">
        <el-form-item label="待销毁商品" required>
          <el-select v-model="applyForm.skuCode" style="width: 100%" @change="onScrapPick">
            <el-option v-for="s in scrapStock" :key="s.sku_code" :label="`${s.sku_code} @ ${s.location_code}（余 ${s.qty} 件）`" :value="s.sku_code" />
          </el-select>
        </el-form-item>
        <el-form-item label="销毁数量" required><el-input-number v-model="applyForm.qty" :min="1" /></el-form-item>
        <el-form-item label="销毁原因" required><el-input v-model="applyForm.reason" type="textarea" :rows="2" /></el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="applyDialog = false">取消</el-button>
        <el-button type="danger" @click="submitApply">提交审批</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue'
import { ElMessage } from 'element-plus'
import http from '../../api/http'
import StatusBadge from '../../components/StatusBadge.vue'

const loading = ref(false)
const orders = ref<any[]>([])
const scrapStock = ref<any[]>([])
const applyDialog = ref(false)
const applyForm = reactive({ skuCode: '', locationCode: '', qty: 1, reason: '' })

const evInputRef = ref<HTMLInputElement | null>(null)
const uploadingDocNo = ref('')

async function loadAll() {
  loading.value = true
  try {
    const res: any = await http.get('/destroy')
    orders.value = res.data?.orders || []
    scrapStock.value = res.data?.scrapStock || []
  } finally {
    loading.value = false
  }
}

function openApply() {
  Object.assign(applyForm, { skuCode: '', locationCode: '', qty: 1, reason: '' })
  applyDialog.value = true
}

function onScrapPick(skuCode: string) {
  const s = scrapStock.value.find((x) => x.sku_code === skuCode)
  if (s) {
    applyForm.locationCode = s.location_code
    applyForm.qty = s.qty
  }
}

async function submitApply() {
  const res: any = await http.post('/destroy', applyForm)
  ElMessage.success(res.message)
  applyDialog.value = false
  await loadAll()
}

async function approveDestroy(docNo: string, approve: boolean) {
  const res: any = await http.post(`/destroy/${docNo}/approve`, { approve, remark: approve ? '同意下架销毁' : '驳回申请' })
  ElMessage.success(res.message)
  await loadAll()
}

async function takeOff(docNo: string) {
  const res: any = await http.post(`/destroy/${docNo}/take-off`)
  ElMessage.success(res.message)
  await loadAll()
}

async function doubleReview(docNo: string) {
  const res: any = await http.post(`/destroy/${docNo}/review`)
  ElMessage.success(res.message)
  await loadAll()
}

function openEvidenceUpload(row: any) {
  uploadingDocNo.value = row.doc_no
  evInputRef.value?.click()
}

async function onEvidenceFileChange(e: Event) {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file || !uploadingDocNo.value) return
  const fd = new FormData()
  fd.append('file', file)
  const res: any = await http.post(`/destroy/${uploadingDocNo.value}/evidence`, fd, { headers: { 'Content-Type': 'multipart/form-data' } })
  ElMessage.success(res.message)
  input.value = ''
  await loadAll()
}

async function completeDestroy(docNo: string) {
  const res: any = await http.post(`/destroy/${docNo}/complete`)
  ElMessage.success(res.message)
  await loadAll()
}

onMounted(loadAll)
</script>
