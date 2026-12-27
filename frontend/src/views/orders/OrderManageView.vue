<template>
  <div class="page-wrap">
    <div class="page-header">
      <div>
        <h1 class="page-title">订单管理</h1>
        <div class="page-subtitle">汇总客户自助下单与拼多多导入订单；下单或导入后立刻占用库存转入「待出库」，审核后自动生成拣货单</div>
      </div>
      <div style="display: flex; gap: 8px; flex-wrap: wrap">
        <el-button type="primary" @click="openPddDialog">导入拼多多订单</el-button>
        <el-button plain @click="openManualOrder">后台代客录单</el-button>
      </div>
    </div>

    <div class="panel-card">
      <div class="toolbar-row">
        <div class="filter-pills">
          <button class="filter-pill" :class="{ active: filter.status === '' }" @click="setStatusFilter('')">全部订单</button>
          <button class="filter-pill" :class="{ active: filter.status === 'PENDING_REVIEW' }" @click="setStatusFilter('PENDING_REVIEW')">待审核</button>
          <button class="filter-pill" :class="{ active: filter.status === 'CONFIRMED' }" @click="setStatusFilter('CONFIRMED')">待拣货</button>
          <button class="filter-pill" :class="{ active: filter.status === 'PICKING' }" @click="setStatusFilter('PICKING')">拣货中</button>
          <button class="filter-pill" :class="{ active: filter.status === 'COMPLETED' }" @click="setStatusFilter('COMPLETED')">已出库</button>
          <button class="filter-pill" :class="{ active: filter.status === 'CANCELLED' }" @click="setStatusFilter('CANCELLED')">已取消</button>
        </div>

        <div style="display: flex; gap: 8px; align-items: center; flex-wrap: wrap">
          <el-select v-model="filter.source" placeholder="全部渠道" clearable size="small" style="width: 125px" @change="loadOrders">
            <el-option value="PDD_IMPORT" label="拼多多导入" />
            <el-option value="PORTAL" label="客户下单端" />
            <el-option value="MANUAL" label="后台录单" />
          </el-select>
          <el-input
            v-model="filter.keyword"
            placeholder="搜系统单号 / 拼多多单号 / 客户"
            size="small"
            style="width: 225px"
            clearable
            prefix-icon="Search"
            @keyup.enter="loadOrders"
            @clear="loadOrders"
          />
          <el-button size="small" plain @click="loadOrders">查询</el-button>
        </div>
      </div>

      <el-table :data="orders" class="clean-table" v-loading="loading" row-key="order_no">
        <el-table-column label="订单号 / 渠道" min-width="195">
          <template #default="{ row }">
            <div class="mono" style="font-weight: 700; color: #0f172a">{{ row.order_no }}</div>
            <div style="font-size: 12px; color: #64748b; margin-top: 2px">
              <span>{{ row.source === 'PDD_IMPORT' ? '拼多多' : row.source === 'PORTAL' ? '客户下单端' : '后台录单' }}</span>
              <span v-if="row.external_order_no" class="mono"> · {{ row.external_order_no }}</span>
            </div>
          </template>
        </el-table-column>

        <el-table-column label="客户 / 收件人" min-width="165">
          <template #default="{ row }">
            <div style="font-weight: 500; color: #0f172a">{{ row.customer_name }}</div>
            <div style="font-size: 12px; color: #64748b">{{ row.receiver_name || '自提' }} {{ row.receiver_phone }}</div>
          </template>
        </el-table-column>

        <el-table-column label="件数 / 库存占用" width="130" align="right">
          <template #default="{ row }">
            <div class="num-cell">{{ row.total_qty }} 件</div>
            <div style="font-size: 11.5px; margin-top: 2px">
              <span v-if="['PENDING_REVIEW','CONFIRMED','PICKING'].includes(row.status)" style="color: #b45309">待出库占用</span>
              <span v-else-if="row.status === 'COMPLETED'" style="color: #047857">已出库核减</span>
              <span v-else style="color: #94a3b8">已释放回可售</span>
            </div>
          </template>
        </el-table-column>

        <el-table-column label="订单金额" width="110" align="right">
          <template #default="{ row }"><strong class="num-cell">¥{{ Number(row.total_amount).toFixed(2) }}</strong></template>
        </el-table-column>

        <el-table-column label="状态 / 拣货单" width="155" align="center">
          <template #default="{ row }">
            <StatusBadge :status="row.status" />
            <div v-if="row.outboundTask" class="mono" style="font-size: 11px; color: #2563eb; margin-top: 3px">
              {{ row.outboundTask.task_no }}
            </div>
          </template>
        </el-table-column>

        <el-table-column prop="created_at" label="下单时间" width="150" />

        <el-table-column label="操作" width="230" align="right" fixed="right">
          <template #default="{ row }">
            <el-button v-if="row.status === 'PENDING_REVIEW'" type="primary" size="small" @click="confirmOrder(row.order_no)">
              审核并生成拣货单
            </el-button>
            <el-button
              v-if="['PENDING_REVIEW','CONFIRMED','PICKING'].includes(row.status)"
              link
              type="danger"
              size="small"
              @click="cancelOrder(row)"
            >
              取消订单
            </el-button>
            <el-button link type="primary" size="small" @click="openOrderDetail(row)">查看详情</el-button>
          </template>
        </el-table-column>
      </el-table>
    </div>

    <!-- 历史/当前订单完整详情抽屉（替代原本不可点击的“已终态”） -->
    <el-drawer v-model="detailDrawer" :title="`订单详情 · ${detailOrder?.order_no || ''}`" size="560px">
      <template v-if="detailOrder">
        <div class="order-detail-meta">
          <div><strong>客户 / 渠道：</strong>{{ detailOrder.customer_name }}（{{ detailOrder.source === 'PDD_IMPORT' ? '拼多多导入' : detailOrder.source === 'PORTAL' ? '客户下单端' : '后台录单' }}）</div>
          <div v-if="detailOrder.external_order_no"><strong>拼多多订单号：</strong><span class="mono">{{ detailOrder.external_order_no }}</span></div>
          <div><strong>收货信息：</strong>{{ detailOrder.receiver_name || '—' }} {{ detailOrder.receiver_phone }} · {{ detailOrder.receiver_address || '自提' }}</div>
          <div><strong>订单状态：</strong><StatusBadge :status="detailOrder.status" /> <span v-if="detailOrder.outboundTask" class="mono" style="margin-left: 8px; color: #2563eb">拣货单 {{ detailOrder.outboundTask.task_no }}</span></div>
          <div v-if="detailOrder.remark"><strong>备注：</strong>{{ detailOrder.remark }}</div>
        </div>

        <el-table :data="detailOrder.lines || []" class="clean-table" size="small">
          <el-table-column label="商品 / SKU" min-width="190">
            <template #default="{ row }">
              <div style="font-weight: 600">{{ row.series_label }} · {{ row.model_label }} · {{ row.color_label }}</div>
              <div class="mono" style="font-size: 11.5px; color: #64748b">{{ row.sku_code }}</div>
            </template>
          </el-table-column>
          <el-table-column prop="qty" label="件数" width="65" align="right" />
          <el-table-column label="单价" width="80" align="right"><template #default="{ row }">¥{{ Number(row.price_snapshot).toFixed(2) }}</template></el-table-column>
          <el-table-column label="小计" width="85" align="right"><template #default="{ row }"><strong>¥{{ Number(row.line_amount).toFixed(2) }}</strong></template></el-table-column>
        </el-table>
      </template>
    </el-drawer>

    <!-- 拼多多导入预检查弹窗（严格对齐改版原型：先展示匹配/待处理/重复/库存不足，有阻塞禁用导入，默认不自动推单！） -->
    <el-dialog v-model="pddDialog" title="导入拼多多订单" width="880px" top="5vh">
      <div class="pdd-upload-bar">
        <div style="display: flex; align-items: center; gap: 10px; flex-wrap: wrap">
          <input ref="fileInputRef" type="file" accept=".csv,.xlsx,.xls" style="display: none" @change="onFileSelected" />
          <el-button type="primary" @click="fileInputRef?.click()">选择拼多多导出表格 (.csv / .xlsx)</el-button>
          <el-button plain @click="downloadTemplate">下载标准模板</el-button>
        </div>
        <span v-if="pddFileName" style="font-size: 13px; color: #1e40af; font-weight: 600">
          {{ pddFileName }} · {{ pddRows.length }} 行 / 共 {{ pddImportQty }} 件
        </span>
      </div>

      <div v-if="pddRows.length === 0" class="pdd-empty-hint">
        请上传拼多多商家后台导出的订单 CSV / Excel 表格（可直接使用项目内 <code class="mono">sample-data/pdd_orders_sample.csv</code> 体验完整预检查）。
      </div>

      <template v-else>
        <!-- 4 格清晰预检查状态 -->
        <div class="precheck-grid">
          <div class="pc-card">
            <div class="pc-label">已匹配</div>
            <div class="pc-num num-success">{{ precheck.matched }} 行</div>
          </div>
          <div class="pc-card">
            <div class="pc-label">待匹配</div>
            <div class="pc-num" :class="precheck.unmapped > 0 ? 'num-warn' : 'num-zero'">{{ precheck.unmapped }} 行</div>
          </div>
          <div class="pc-card">
            <div class="pc-label">重复订单(跳过)</div>
            <div class="pc-num" :class="precheck.duplicate > 0 ? '' : 'num-zero'">{{ precheck.duplicate }} 单</div>
          </div>
          <div class="pc-card">
            <div class="pc-label">库存不足</div>
            <div class="pc-num" :class="precheck.insufficient > 0 ? 'num-danger' : 'num-zero'">{{ precheck.insufficient }} 行</div>
          </div>
        </div>

        <!-- 异常待核实行单独突出卡片，帮助操作者快速处理 -->
        <div v-if="problemRows.length > 0" class="problem-list">
          <div v-for="row in problemRows" :key="row.rowIndex" class="problem-card">
            <div class="problem-head">
              <strong>第 {{ row.rowIndex }} 行 · {{ row.externalOrderNo }}</strong>
              <span v-if="!row.matchedSku" class="problem-badge warn">待匹配商品</span>
              <span v-else-if="row.stockInsufficient" class="problem-badge danger">
                库存不足（需 {{ row.batchDemand }} 件，当前可售 {{ row.availableQty }} 件）
              </span>
            </div>
            <div class="problem-desc">
              {{ row.goodsName || row.merchantCode }} · {{ row.specText }} · {{ row.qty }} 件（商家编码：<span class="mono">{{ row.merchantCode || '无' }}</span>）
            </div>
            <div class="problem-fix">
              <el-select
                v-model="row.matchedSku"
                filterable
                size="small"
                placeholder="请核对后选择对应系统商品 SKU"
                style="width: 340px"
                @change="recomputePrecheck(row)"
              >
                <el-option
                  v-for="s in skus"
                  :key="s.sku_code"
                  :label="`${s.sku_code} · ${s.cn_name}`"
                  :value="s.sku_code"
                />
              </el-select>
              <el-checkbox v-model="row.saveMapping">记住此映射（下次自动识别）</el-checkbox>
            </div>
          </div>
        </div>

        <!-- 全量预览折叠表 -->
        <el-table :data="pddRows" class="clean-table" size="small" max-height="260">
          <el-table-column prop="externalOrderNo" label="拼多多订单号" width="145" />
          <el-table-column label="表格商品 / 商家编码" min-width="180">
            <template #default="{ row }">
              <div>{{ row.goodsName || row.specText }}</div>
              <div class="mono" style="font-size: 11px; color: #64748b">{{ row.merchantCode }}</div>
            </template>
          </el-table-column>
          <el-table-column label="匹配系统商品" min-width="210">
            <template #default="{ row }">
              <el-select v-model="row.matchedSku" filterable size="small" style="width: 100%" placeholder="待匹配" @change="recomputePrecheck(row)">
                <el-option v-for="s in skus" :key="s.sku_code" :label="`${s.sku_code} · ${s.cn_name}`" :value="s.sku_code" />
              </el-select>
            </template>
          </el-table-column>
          <el-table-column label="预检结果" width="115" align="center">
            <template #default="{ row }">
              <span v-if="row.alreadyImportedOrderNo" class="num-zero">重复跳过</span>
              <span v-else-if="!row.matchedSku" class="num-warn">待匹配</span>
              <span v-else-if="row.stockInsufficient" class="num-danger">库存不足</span>
              <span v-else class="num-success">可导入</span>
            </template>
          </el-table-column>
          <el-table-column prop="qty" label="数量" width="60" align="right" />
          <el-table-column label="实收" width="75" align="right"><template #default="{ row }">¥{{ row.paidAmount }}</template></el-table-column>
        </el-table>

        <div class="pdd-footer-bar">
          <div>
            <div v-if="!canConfirmImport" class="pdd-block-tip">
              <span v-if="precheck.unmapped > 0">有 {{ precheck.unmapped }} 行待核实匹配；</span>
              <span v-if="precheck.insufficient > 0">有 {{ precheck.insufficient }} 行库存不足；</span>
              <span v-if="validImportCount === 0">无新增可导入订单；</span>
              请先处理后再导入整批订单。
            </div>
            <el-checkbox v-model="pddAutoConfirm">导入后直接生成拣货单（默认不勾选，先进入待审核）</el-checkbox>
          </div>
          <div style="display: flex; gap: 8px">
            <el-button @click="pddDialog = false">返回</el-button>
            <el-button
              type="primary"
              :disabled="!canConfirmImport"
              :loading="pddImporting"
              @click="confirmPddImport"
            >
              导入 {{ validImportCount }} 单，{{ pddAutoConfirm ? '并生成拣货单' : '待审核' }}
            </el-button>
          </div>
        </div>
      </template>
    </el-dialog>

    <!-- 后台代客录单弹窗 -->
    <el-dialog v-model="manualDialog" title="后台代客录单" width="600px">
      <el-form :model="manualForm" label-width="95px" size="small">
        <el-form-item label="选择客户" required>
          <el-select v-model="manualForm.customerCode" style="width: 100%" @change="loadAvailForManual">
            <el-option v-for="c in customers" :key="c.customer_code" :label="`${c.customer_code} · ${c.customer_name} (${c.level})`" :value="c.customer_code" />
          </el-select>
        </el-form-item>
        <el-form-item label="选择商品" required>
          <el-select v-model="manualForm.selectedSku" filterable style="width: 100%">
            <el-option
              v-for="a in availItems"
              :key="a.sku_code"
              :label="`${a.cn_name} (${a.sku_code}) · 可售 ${a.available_qty} 件 · ¥${a.unit_price}`"
              :value="a.sku_code"
              :disabled="a.available_qty <= 0"
            />
          </el-select>
        </el-form-item>
        <el-form-item label="下单件数" required><el-input-number v-model="manualForm.qty" :min="1" /></el-form-item>
        <el-form-item label="收货地址"><el-input v-model="manualForm.receiverAddress" placeholder="可选" /></el-form-item>
        <el-form-item label="生成拣货单"><el-checkbox v-model="manualForm.autoConfirm">提交后直接生成拣货单</el-checkbox></el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="manualDialog = false">取消</el-button>
        <el-button type="primary" @click="submitManualOrder">提交订单</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import http from '../../api/http'
import StatusBadge from '../../components/StatusBadge.vue'

const route = useRoute()
const loading = ref(false)
const orders = ref<any[]>([])
const skus = ref<any[]>([])
const skuAvailMap = ref<Record<string, number>>({})
const customers = ref<any[]>([])
const filter = reactive({ source: '', status: '', keyword: '' })

const detailDrawer = ref(false)
const detailOrder = ref<any>(null)

const pddDialog = ref(false)
const fileInputRef = ref<HTMLInputElement | null>(null)
const pddFileName = ref('')
const pddRows = ref<any[]>([])
const pddAutoConfirm = ref(false) // 遵循评审建议：默认不勾选自动推送拣货，防止误操作！
const pddImporting = ref(false)

const manualDialog = ref(false)
const availItems = ref<any[]>([])
const manualForm = reactive({ customerCode: 'C0001', selectedSku: '', qty: 5, receiverAddress: '', autoConfirm: false })

const precheck = computed(() => {
  const active = pddRows.value.filter((r) => !r.alreadyImportedOrderNo)
  return {
    matched: active.filter((r) => Boolean(r.matchedSku)).length,
    unmapped: active.filter((r) => !r.matchedSku).length,
    duplicate: pddRows.value.filter((r) => Boolean(r.alreadyImportedOrderNo)).length,
    insufficient: active.filter((r) => Boolean(r.stockInsufficient)).length
  }
})

const validImportCount = computed(() => {
  const uniqueOrders = new Set(pddRows.value.filter((r) => !r.alreadyImportedOrderNo).map((r) => r.externalOrderNo))
  return uniqueOrders.size
})

const pddImportQty = computed(() =>
  pddRows.value.filter((r) => !r.alreadyImportedOrderNo).reduce((s, r) => s + Number(r.qty || 0), 0)
)

const problemRows = computed(() =>
  pddRows.value.filter((r) => !r.alreadyImportedOrderNo && (!r.matchedSku || r.stockInsufficient))
)

const canConfirmImport = computed(
  () => validImportCount.value > 0 && precheck.value.unmapped === 0 && precheck.value.insufficient === 0
)

function recomputePrecheck(changedRow?: any) {
  if (changedRow && changedRow.matchedSku) {
    changedRow.availableQty = skuAvailMap.value[changedRow.matchedSku] ?? changedRow.availableQty ?? 0
  }
  const demand: Record<string, number> = {}
  for (const r of pddRows.value) {
    if (!r.alreadyImportedOrderNo && r.matchedSku) {
      demand[r.matchedSku] = (demand[r.matchedSku] || 0) + Number(r.qty || 0)
    }
  }
  for (const r of pddRows.value) {
    if (!r.alreadyImportedOrderNo && r.matchedSku) {
      const avail = skuAvailMap.value[r.matchedSku] ?? r.availableQty ?? 0
      r.availableQty = avail
      r.batchDemand = demand[r.matchedSku] || r.qty
      r.stockInsufficient = r.batchDemand > avail
    } else {
      r.stockInsufficient = false
    }
  }
}

async function loadOrders() {
  loading.value = true
  try {
    const res: any = await http.get('/orders', { params: filter })
    orders.value = res.data || []
  } finally {
    loading.value = false
  }
}

async function loadRefs() {
  const [sRes, cRes, bRes]: any = await Promise.all([
    http.get('/skus', { params: { status: 'ACTIVE' } }),
    http.get('/customers'),
    http.get('/inventory/board', { params: { view: 'SKU' } })
  ])
  skus.value = sRes.data || []
  customers.value = (cRes.data || []).filter((c: any) => c.status === 'ACTIVE')
  const map: Record<string, number> = {}
  for (const it of bRes.data?.items || []) {
    map[it.sku_code] = Number(it.in_warehouse_qty || 0)
  }
  skuAvailMap.value = map
}

function setStatusFilter(st: string) {
  filter.status = st
  loadOrders()
}

function openOrderDetail(row: any) {
  detailOrder.value = row
  detailDrawer.value = true
}

async function confirmOrder(orderNo: string) {
  const res: any = await http.post(`/orders/${orderNo}/confirm`)
  ElMessage.success(res.message)
  await loadOrders()
}

async function cancelOrder(row: any) {
  const { value } = await ElMessageBox.prompt(
    `取消订单 ${row.order_no} 后，将立即释放 ${row.total_qty} 件待出库库存回到可售库存。请输入取消原因：`,
    '确认取消订单',
    {
      inputPlaceholder: '如：客户改款 / 拼多多买家申请退款',
      confirmButtonText: `确认取消并释放 ${row.total_qty} 件`,
      cancelButtonText: '返回'
    }
  )
  const res: any = await http.post(`/orders/${row.order_no}/cancel`, { reason: value || '客服取消' })
  ElMessage.success(res.message)
  await loadOrders()
}

function openPddDialog() {
  pddFileName.value = ''
  pddRows.value = []
  pddAutoConfirm.value = false
  pddDialog.value = true
}

function downloadTemplate() {
  const token = localStorage.getItem('erp_token') || ''
  fetch('/api/orders/pdd/template', { headers: { Authorization: `Bearer ${token}` } })
    .then((r) => r.blob())
    .then((blob) => {
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = 'pdd_orders_template.csv'
      a.click()
      URL.revokeObjectURL(url)
    })
}

async function onFileSelected(e: Event) {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return
  const fd = new FormData()
  fd.append('file', file)
  const res: any = await http.post('/orders/pdd/parse', fd, { headers: { 'Content-Type': 'multipart/form-data' } })
  pddFileName.value = res.data.fileName
  pddRows.value = res.data.rows || []
  recomputePrecheck()
  input.value = ''
}

async function confirmPddImport() {
  if (!canConfirmImport.value) return
  pddImporting.value = true
  try {
    const validRows = pddRows.value.filter((r) => !r.alreadyImportedOrderNo)
    const res: any = await http.post('/orders/pdd/import', { rows: validRows, autoConfirm: pddAutoConfirm.value })
    ElMessage.success(res.message)
    pddDialog.value = false
    await Promise.all([loadOrders(), loadRefs()])
  } finally {
    pddImporting.value = false
  }
}

async function openManualOrder() {
  manualDialog.value = true
  await loadAvailForManual()
}

async function loadAvailForManual() {
  const res: any = await http.get('/stock/available', { params: { customerCode: manualForm.customerCode } })
  availItems.value = res.data?.items || []
}

async function submitManualOrder() {
  const picked = availItems.value.find((x) => x.sku_code === manualForm.selectedSku)
  if (!picked) {
    ElMessage.warning('请选择商品')
    return
  }
  const res: any = await http.post('/order/create', {
    customerCode: manualForm.customerCode,
    receiverAddress: manualForm.receiverAddress,
    autoConfirm: manualForm.autoConfirm,
    items: [
      {
        seriesCode: picked.series_code,
        modelCode: picked.model_code,
        colorCode: picked.color_code,
        optionalSuffix: picked.optional_suffix,
        qty: manualForm.qty
      }
    ]
  })
  ElMessage.success(res.message)
  manualDialog.value = false
  await loadOrders()
}

function applyRouteQuery() {
  if (route.query.status !== undefined) filter.status = String(route.query.status || '')
  if (route.query.source !== undefined) filter.source = String(route.query.source || '')
  if (route.query.keyword !== undefined) filter.keyword = String(route.query.keyword || '')
  if (route.query.openImport === '1') openPddDialog()
}

watch(() => route.query, () => {
  applyRouteQuery()
  loadOrders()
})

onMounted(async () => {
  applyRouteQuery()
  await Promise.all([loadOrders(), loadRefs()])
})
</script>

<style scoped>
.toolbar-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px;
  margin-bottom: 14px;
}

.order-detail-meta {
  background: #f8fafc;
  border: 1px solid #e2e8f0;
  border-radius: 10px;
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  font-size: 13px;
  margin-bottom: 16px;
}

.pdd-upload-bar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  background: #eff6ff;
  border: 1px solid #dbeafe;
  border-radius: 10px;
  padding: 12px 14px;
  margin-bottom: 16px;
}

.pdd-empty-hint {
  padding: 36px 20px;
  text-align: center;
  color: #64748b;
  font-size: 13.5px;
  background: #f8fafc;
  border: 1px dashed #cbd5e1;
  border-radius: 10px;
}

.precheck-grid {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 12px;
  margin-bottom: 14px;
}

@media (max-width: 680px) {
  .precheck-grid {
    grid-template-columns: repeat(2, 1fr);
  }
}

.pc-card {
  background: #f8fafc;
  border: 1px solid #e2e8f0;
  border-radius: 10px;
  padding: 12px 14px;
}

.pc-label {
  font-size: 12px;
  color: #64748b;
}

.pc-num {
  font-size: 20px;
  font-weight: 800;
  margin-top: 4px;
}

.problem-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-bottom: 14px;
}

.problem-card {
  background: #ffffff;
  border: 1px solid #fde68a;
  border-radius: 10px;
  padding: 12px 14px;
}

.problem-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-size: 13.5px;
}

.problem-badge {
  font-size: 11.5px;
  font-weight: 600;
  padding: 2px 8px;
  border-radius: 999px;
}

.problem-badge.warn { background: #fef3c7; color: #b45309; }
.problem-badge.danger { background: #fee2e2; color: #b42332; }

.problem-desc {
  font-size: 12.5px;
  color: #475569;
  margin: 6px 0 10px;
}

.problem-fix {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}

.pdd-footer-bar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px;
  margin-top: 16px;
  padding-top: 14px;
  border-top: 1px solid #eef2f6;
}

.pdd-block-tip {
  font-size: 12.5px;
  color: #b45309;
  margin-bottom: 6px;
  font-weight: 500;
}
</style>
