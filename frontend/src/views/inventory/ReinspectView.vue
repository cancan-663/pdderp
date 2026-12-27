<template>
  <div class="page-wrap">
    <div class="page-header">
      <div>
        <h1 class="page-title">不良品复检与返良</h1>
        <div class="page-subtitle">退货及异常不良品经人工复检并审批后分流：可返良直接回良品区销售（不计损耗），确认报废转入销毁审批流程</div>
      </div>
    </div>

    <div class="panel-card">
      <div style="font-weight: 700; margin-bottom: 10px">当前不良品区待复检库存（不计入可售）</div>
      <el-table :data="defectiveStock" border size="small" empty-text="当前不良品区已清空">
        <el-table-column prop="location_code" label="不良品库位" width="150" />
        <el-table-column prop="sku_code" label="SKU 编码" width="170"><template #default="{ row }"><span class="mono" style="font-weight: 700">{{ row.sku_code }}</span></template></el-table-column>
        <el-table-column prop="cn_name" label="商品名称" />
        <el-table-column prop="qty" label="待复检数量" width="110" align="center">
          <template #default="{ row }"><span class="stock-chip chip-defective">{{ row.qty }}</span></template>
        </el-table-column>
        <el-table-column label="操作" width="170">
          <template #default="{ row }">
            <el-button type="primary" size="small" @click="openReinspect(row)">登记人工复检判定</el-button>
          </template>
        </el-table-column>
      </el-table>
    </div>

    <div class="panel-card">
      <div style="font-weight: 700; margin-bottom: 10px">不良品复检单记录（FJ）</div>
      <el-table :data="orders" border stripe size="small" v-loading="loading">
        <el-table-column prop="doc_no" label="复检单号" width="160"><template #default="{ row }"><span class="mono" style="font-weight: 700">{{ row.doc_no }}</span></template></el-table-column>
        <el-table-column prop="sku_code" label="SKU" width="155" />
        <el-table-column prop="qty" label="数量" width="75" align="center" />
        <el-table-column label="判定结论" width="130" align="center">
          <template #default="{ row }">
            <el-tag :type="row.result === 'RETURN_GOOD' ? 'success' : 'danger'" size="small">
              {{ row.result === 'RETURN_GOOD' ? '可返良上架' : '判定报废销毁' }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="reason" label="判定原因" show-overflow-tooltip />
        <el-table-column prop="linked_doc_no" label="生成下游单号" width="160">
          <template #default="{ row }"><span class="mono">{{ row.linked_doc_no || '待审批生成' }}</span></template>
        </el-table-column>
        <el-table-column label="状态" width="120" align="center"><template #default="{ row }"><StatusBadge :status="row.status" /></template></el-table-column>
        <el-table-column prop="inspector" label="复检员" width="90" />
        <el-table-column label="操作" width="170" fixed="right">
          <template #default="{ row }">
            <template v-if="row.status === 'PENDING_APPROVAL'">
              <el-button type="success" size="small" @click="approveOrder(row, true)">主管通过</el-button>
              <el-button type="danger" size="small" plain @click="approveOrder(row, false)">驳回</el-button>
            </template>
            <span v-else style="color: #94a3b8; font-size: 12px">{{ row.approve_by ? `已由 ${row.approve_by} 审批` : '已完结' }}</span>
          </template>
        </el-table-column>
      </el-table>
    </div>

    <el-dialog v-model="dialog" title="登记不良品人工复检单（FJ）" width="520px">
      <el-form :model="form" label-width="115px">
        <el-form-item label="SKU / 来源库位">
          <span class="mono">{{ form.skuCode }} · {{ form.fromLocation }}</span>
        </el-form-item>
        <el-form-item label="本次复检数量" required>
          <el-input-number v-model="form.qty" :min="1" :max="form.maxQty" />
        </el-form-item>
        <el-form-item label="人工复检结论" required>
          <el-radio-group v-model="form.result">
            <el-radio value="RETURN_GOOD">可返良上架（换包/误判，回良品区不计损耗）</el-radio>
            <el-radio value="SCRAP">判定报废（移至销毁区生成销毁单 XH）</el-radio>
          </el-radio-group>
        </el-form-item>
        <el-form-item v-if="form.result === 'RETURN_GOOD'" label="返良目标库位">
          <el-select v-model="form.targetLocation" filterable clearable placeholder="留空由系统自动推荐良品库位" style="width: 100%">
            <el-option v-for="l in sellableLocs" :key="l.location_code" :label="`${l.location_code} (${l.zone_name})`" :value="l.location_code" />
          </el-select>
        </el-form-item>
        <el-form-item label="判定原因(留痕)" required>
          <el-input v-model="form.reason" type="textarea" :rows="2" placeholder="例：仅外袋压皱，更换新包装袋后商品完好可返良" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="dialog = false">取消</el-button>
        <el-button type="primary" @click="submitReinspect">提交主管审批</el-button>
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
const orders = ref<any[]>([])
const defectiveStock = ref<any[]>([])
const locations = ref<any[]>([])
const sellableLocs = computed(() => locations.value.filter((l) => l.sellable_flag === 1 && l.status === 'ACTIVE' && !l.frozen))

const dialog = ref(false)
const form = reactive({ skuCode: '', fromLocation: '', targetLocation: '', qty: 1, maxQty: 1, result: 'RETURN_GOOD', reason: '' })

async function loadAll() {
  loading.value = true
  try {
    const [rRes, lRes]: any = await Promise.all([http.get('/reinspect'), http.get('/locations')])
    orders.value = rRes.data?.orders || []
    defectiveStock.value = rRes.data?.defectiveStock || []
    locations.value = lRes.data || []
  } finally {
    loading.value = false
  }
}

function openReinspect(row: any) {
  Object.assign(form, { skuCode: row.sku_code, fromLocation: row.location_code, targetLocation: '', qty: Math.min(row.qty, 3), maxQty: row.qty, result: 'RETURN_GOOD', reason: '' })
  dialog.value = true
}

async function submitReinspect() {
  const res: any = await http.post('/reinspect/submit', form)
  ElMessage.success(res.message)
  dialog.value = false
  await loadAll()
}

async function approveOrder(row: any, approve: boolean) {
  const res: any = await http.post(`/reinspect/${row.doc_no}/approve`, { approve, remark: approve ? '复检属实，同意分流' : '判定依据不足驳回' })
  ElMessage.success(res.message)
  await loadAll()
}

onMounted(loadAll)
</script>
