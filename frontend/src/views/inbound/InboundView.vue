<template>
  <div class="page-wrap">
    <div class="page-header">
      <div>
        <h1 class="page-title">入库管理</h1>
        <div class="page-subtitle">到货先登记入收货暂存区（暂不计入可售），确认上架落位后即时更新可售库存与成本</div>
      </div>
      <div style="display: flex; gap: 8px; flex-wrap: wrap">
        <el-button type="primary" @click="openReceive('RK')">采购批量入库</el-button>
        <el-button plain @click="openReceive('RS')">散货零星入库</el-button>
        <el-button plain @click="openReceive('RT')">客户退货入库</el-button>
      </div>
    </div>

    <div class="panel-card">
      <div style="display: flex; gap: 10px; flex-wrap: wrap; margin-bottom: 12px">
        <el-radio-group v-model="filterType" size="small" @change="loadOrders">
          <el-radio-button value="">全部单据</el-radio-button>
          <el-radio-button value="RK">采购大批量 (RK)</el-radio-button>
          <el-radio-button value="RS">散货混款 (RS)</el-radio-button>
          <el-radio-button value="RT">逆向退货 (RT)</el-radio-button>
        </el-radio-group>
        <el-input v-model="keyword" placeholder="搜单号 / 供应商 / 箱码 / 关联退货单" style="width: 250px" size="small" clearable @keyup.enter="loadOrders" />
        <el-button size="small" @click="loadOrders">刷新</el-button>
      </div>

      <el-table :data="orders" border size="small" v-loading="loading" row-key="doc_no">
        <el-table-column type="expand">
          <template #default="{ row }">
            <div style="padding: 8px 18px; background: #f8fafc">
              <div style="font-weight: 700; margin-bottom: 6px; font-size: 12.5px">单据明细行：</div>
              <el-table :data="row.lines" size="small" border>
                <el-table-column prop="sku_code" label="SKU 编码" width="165" />
                <el-table-column prop="cn_name" label="品名" show-overflow-tooltip />
                <el-table-column prop="received_qty" label="已收货" width="80" align="center" />
                <el-table-column prop="putaway_qty" label="已上架" width="80" align="center" />
                <el-table-column label="单价" width="85" align="right">
                  <template #default="s">¥{{ Number(s.row.unit_price).toFixed(2) }}</template>
                </el-table-column>
                <el-table-column prop="suggested_location" label="系统推荐库位" width="135" />
                <el-table-column prop="target_location" label="实际落位" width="135" />
                <el-table-column v-if="row.doc_type === 'RT'" prop="qc_grade" label="质检分级" width="115">
                  <template #default="s">
                    <el-tag v-if="s.row.qc_grade" size="small" :type="s.row.qc_grade === 'GOOD' ? 'success' : 'danger'">
                      {{ s.row.qc_grade === 'GOOD' ? '良品返架' : s.row.qc_grade === 'DEFECTIVE' ? '不良品(待复检)' : '待销毁' }}
                    </el-tag>
                  </template>
                </el-table-column>
                <el-table-column prop="override_reason" label="改位原因" show-overflow-tooltip />
              </el-table>
            </div>
          </template>
        </el-table-column>
        <el-table-column prop="doc_no" label="入库单号" width="165">
          <template #default="{ row }"><span class="mono" style="font-weight: 700">{{ row.doc_no }}</span></template>
        </el-table-column>
        <el-table-column label="模式" width="125">
          <template #default="{ row }">
            <el-tag :type="row.doc_type === 'RK' ? 'primary' : row.doc_type === 'RS' ? 'success' : 'warning'" size="small">
              {{ row.doc_type === 'RK' ? 'RK 大批量' : row.doc_type === 'RS' ? 'RS 散货' : 'RT 逆向退货' }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="supplier_name" label="供应商 / 退货来源" min-width="150" show-overflow-tooltip />
        <el-table-column label="收货 / 上架进度" width="140" align="center">
          <template #default="{ row }">
            <strong>{{ row.putaway_qty }}</strong> / {{ row.received_qty }} 件
          </template>
        </el-table-column>
        <el-table-column label="状态" width="110" align="center">
          <template #default="{ row }"><StatusBadge :status="row.status" /></template>
        </el-table-column>
        <el-table-column prop="operator" label="操作人" width="90" />
        <el-table-column prop="created_at" label="创建时间" width="155" />
        <el-table-column label="操作" width="145" fixed="right">
          <template #default="{ row }">
            <el-button
              v-if="row.status !== 'COMPLETED' && row.status !== 'CANCELLED'"
              type="primary"
              size="small"
              @click="openPutaway(row)"
            >
              {{ row.doc_type === 'RT' ? '质检分级上架' : '确认上架' }}
            </el-button>
            <span v-else style="color: #94a3b8; font-size: 12px">已完结</span>
          </template>
        </el-table-column>
      </el-table>
    </div>

    <!-- 新建收货登记弹窗 -->
    <el-dialog v-model="receiveDialog" :title="receiveTitle" width="760px">
      <el-alert
        type="info"
        :closable="false"
        title="规则提醒：收货确认后库存记入暂存区（在途/暂存），明确不计入可售量；完成上架后自动计入在仓库存并重算移动加权成本。"
        style="margin-bottom: 14px"
      />
      <el-form :model="recForm" label-width="110px" size="small">
        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 10px">
          <el-form-item :label="recForm.docType === 'RT' ? '退货来源' : '供应商名称'">
            <el-input v-model="recForm.supplierName" />
          </el-form-item>
          <el-form-item :label="recForm.docType === 'RT' ? '原订单/退货号' : '箱码/批次号'">
            <el-input v-model="recForm.boxCode" placeholder="如 BOX-2026-01 或 拼多多退货单号" />
          </el-form-item>
        </div>
        <el-form-item label="备注">
          <el-input v-model="recForm.remark" />
        </el-form-item>
      </el-form>

      <div style="display: flex; justify-content: space-between; align-items: center; margin: 10px 0 6px">
        <strong>收货商品明细</strong>
        <el-button size="small" type="primary" plain @click="addRecLine">+ 添加商品行</el-button>
      </div>
      <el-table :data="recForm.lines" border size="small">
        <el-table-column label="SKU（表 3-1）" min-width="240">
          <template #default="{ row }">
            <el-select v-model="row.skuCode" filterable style="width: 100%" @change="onSkuPicked(row)">
              <el-option v-for="s in skus" :key="s.sku_code" :label="`${s.sku_code} · ${s.cn_name}`" :value="s.sku_code" />
            </el-select>
          </template>
        </el-table-column>
        <el-table-column label="收货数量" width="120">
          <template #default="{ row }"><el-input-number v-model="row.qty" :min="1" size="small" style="width: 100%" /></template>
        </el-table-column>
        <el-table-column label="采购/参考单价(¥)" width="135">
          <template #default="{ row }"><el-input-number v-model="row.unitPrice" :min="0" :precision="2" size="small" style="width: 100%" /></template>
        </el-table-column>
        <el-table-column label="操作" width="70" align="center">
          <template #default="{ $index }">
            <el-button link type="danger" size="small" @click="recForm.lines.splice($index, 1)">删</el-button>
          </template>
        </el-table-column>
      </el-table>

      <template #footer>
        <el-button @click="receiveDialog = false">取消</el-button>
        <el-button type="primary" @click="submitReceive">登记收货至暂存区</el-button>
      </template>
    </el-dialog>

    <!-- 上架确认 / 退货质检分级弹窗 -->
    <el-dialog v-model="putawayDialog" :title="`${currentOrder?.doc_type === 'RT' ? '逆向退货质检分级上架' : '确认上架落位'}：${currentOrder?.doc_no}`" width="880px">
      <el-table :data="putawayLines" border size="small">
        <el-table-column prop="sku_code" label="SKU" width="160" />
        <el-table-column prop="remain" label="待上架" width="75" align="center" />
        <el-table-column v-if="currentOrder?.doc_type === 'RT'" label="质检分级 (QC)" width="150">
          <template #default="{ row }">
            <el-select v-model="row.qcGrade" size="small" @change="onQcGradeChange(row)">
              <el-option value="GOOD" label="良品 → 良品区" />
              <el-option value="DEFECTIVE" label="不良品 → 不良品区" />
              <el-option value="SCRAP_PENDING" label="严重破损 → 销毁区" />
            </el-select>
          </template>
        </el-table-column>
        <el-table-column label="本次上架数" width="115">
          <template #default="{ row }"><el-input-number v-model="row.qty" :min="1" :max="row.remain" size="small" style="width: 100%" /></template>
        </el-table-column>
        <el-table-column label="目标库位（系统已智能推荐）" min-width="180">
          <template #default="{ row }">
            <el-select v-model="row.targetLocation" filterable size="small" style="width: 100%">
              <el-option
                v-for="l in eligibleLocations(row)"
                :key="l.location_code"
                :label="`${l.location_code} (${l.zone_name} · 余${l.capacity - l.used_qty}件)`"
                :value="l.location_code"
              />
            </el-select>
          </template>
        </el-table-column>
        <el-table-column label="改位/质检说明" min-width="150">
          <template #default="{ row }">
            <el-input
              v-model="row.overrideReason"
              size="small"
              :placeholder="row.targetLocation !== row.suggested_location && currentOrder?.doc_type !== 'RT' ? '改位原因必填' : '可选说明'"
            />
          </template>
        </el-table-column>
      </el-table>
      <template #footer>
        <el-button @click="putawayDialog = false">取消</el-button>
        <el-button type="primary" @click="submitPutaway">确认上架并写入台账</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { useRoute } from 'vue-router'
import { ElMessage } from 'element-plus'
import http from '../../api/http'
import StatusBadge from '../../components/StatusBadge.vue'

const route = useRoute()
const loading = ref(false)
const orders = ref<any[]>([])
const skus = ref<any[]>([])
const locations = ref<any[]>([])
const filterType = ref('')
const filterStatus = ref('')
const keyword = ref('')

const receiveDialog = ref(false)
const recForm = reactive<any>({ docType: 'RK', supplierName: '', boxCode: '', remark: '', lines: [] })
const receiveTitle = computed(() =>
  recForm.docType === 'RK' ? '正向大批量采购收货 (RK)' : recForm.docType === 'RS' ? '散货混款收货 (RS)' : '逆向客户退货收货 (RT)'
)

const putawayDialog = ref(false)
const currentOrder = ref<any>(null)
const putawayLines = ref<any[]>([])

async function loadOrders() {
  loading.value = true
  try {
    const res: any = await http.get('/inbound', { params: { docType: filterType.value, status: filterStatus.value, keyword: keyword.value } })
    orders.value = res.data || []
  } finally {
    loading.value = false
  }
}

async function loadRefs() {
  const [sRes, lRes]: any = await Promise.all([http.get('/skus'), http.get('/locations')])
  skus.value = sRes.data || []
  locations.value = lRes.data || []
}

function openReceive(docType: 'RK' | 'RS' | 'RT', prefillSku?: string, prefillQty?: number) {
  const matched = prefillSku ? skus.value.find((s) => s.sku_code === prefillSku) : skus.value[0]
  Object.assign(recForm, {
    docType,
    supplierName: docType === 'RT' ? '拼多多退货回仓' : '东莞骏达手机壳注塑厂',
    boxCode: '',
    remark: prefillSku ? `快捷补货采购：${prefillSku}` : '',
    lines: [
      {
        skuCode: matched?.sku_code || '',
        qty: prefillQty && prefillQty > 0 ? prefillQty : docType === 'RK' ? 50 : 10,
        unitPrice: Number(matched?.avg_cost || 5)
      }
    ]
  })
  receiveDialog.value = true
}

function addRecLine() {
  recForm.lines.push({ skuCode: '', qty: 10, unitPrice: 5 })
}

function onSkuPicked(row: any) {
  const s = skus.value.find((x) => x.sku_code === row.skuCode)
  if (s) row.unitPrice = Number(s.avg_cost || 5)
}

async function submitReceive() {
  const payload = {
    docType: recForm.docType,
    supplierName: recForm.supplierName,
    boxCode: recForm.docType === 'RT' ? '' : recForm.boxCode,
    sourceOrderNo: recForm.docType === 'RT' ? recForm.boxCode : '',
    remark: recForm.remark,
    lines: recForm.lines
  }
  const res: any = await http.post('/inbound/receive', payload)
  ElMessage.success(res.message)
  receiveDialog.value = false
  await Promise.all([loadOrders(), loadRefs()])
}

function openPutaway(order: any) {
  currentOrder.value = order
  putawayLines.value = order.lines
    .filter((l: any) => l.received_qty > l.putaway_qty)
    .map((l: any) => ({
      lineId: l.id,
      sku_code: l.sku_code,
      remain: l.received_qty - l.putaway_qty,
      qty: l.received_qty - l.putaway_qty,
      suggested_location: l.suggested_location,
      targetLocation: l.suggested_location || (order.doc_type === 'RT' ? 'D-01-01-1-01' : 'B-01-01-1-01'),
      qcGrade: order.doc_type === 'RT' ? 'DEFECTIVE' : 'GOOD',
      overrideReason: ''
    }))
  putawayDialog.value = true
}

function eligibleLocations(row: any) {
  const grade = currentOrder.value?.doc_type === 'RT' ? row.qcGrade : 'GOOD'
  if (grade === 'DEFECTIVE') return locations.value.filter((l) => l.zone_code === 'DEFECTIVE' && l.status === 'ACTIVE')
  if (grade === 'SCRAP_PENDING') return locations.value.filter((l) => l.zone_code === 'SCRAP' && l.status === 'ACTIVE')
  return locations.value.filter((l) => l.sellable_flag === 1 && l.status === 'ACTIVE' && !l.frozen)
}

function onQcGradeChange(row: any) {
  const list = eligibleLocations(row)
  row.targetLocation = list[0]?.location_code || ''
}

async function submitPutaway() {
  const items = putawayLines.value.map((l) => ({
    lineId: l.lineId,
    targetLocation: l.targetLocation,
    qty: l.qty,
    qcGrade: l.qcGrade,
    overrideReason: l.overrideReason,
    qcRemark: l.overrideReason
  }))
  const res: any = await http.post(`/inbound/${currentOrder.value.doc_no}/putaway`, { items })
  ElMessage.success(res.message)
  putawayDialog.value = false
  await Promise.all([loadOrders(), loadRefs()])
}

onMounted(async () => {
  if (route.query.status) filterStatus.value = String(route.query.status)
  await Promise.all([loadOrders(), loadRefs()])
  if (route.query.action === 'receive') {
    const dt = (['RK', 'RS', 'RT'].includes(String(route.query.docType)) ? String(route.query.docType) : 'RK') as 'RK' | 'RS' | 'RT'
    openReceive(dt, route.query.sku ? String(route.query.sku) : undefined, route.query.qty ? Number(route.query.qty) : undefined)
  }
})
</script>
