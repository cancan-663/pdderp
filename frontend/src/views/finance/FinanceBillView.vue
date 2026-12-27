<template>
  <div class="page-wrap">
    <div class="page-header">
      <div>
        <h1 class="page-title">财务账单与经营利润</h1>
        <div class="page-subtitle">账单由已完成出入库与销毁单自动生成，按移动加权平均成本核算；样品领用、售后补发、调拨与损耗均独立分项核算</div>
      </div>
      <div style="display: flex; gap: 8px; flex-wrap: wrap">
        <el-button plain @click="exportCsv">导出账单 CSV</el-button>
        <el-button type="primary" @click="runReconcile">执行账务核对</el-button>
      </div>
    </div>

    <!-- 4 格一体化纯净财务 KPI（样品/补发绝不污染销售毛利） -->
    <div class="kpi-strip">
      <div class="kpi-cell" @click="setQuickType('OUT')">
        <div class="kpi-cell-head"><span>销售出库收入</span><span class="kpi-arrow">↗</span></div>
        <div class="kpi-num is-brand">¥{{ fmtMoney(summary.out_revenue) }}</div>
        <div class="kpi-foot"><span>销售出库 {{ summary.out_qty || 0 }} 件 · 商品成本 ¥{{ fmtMoney(summary.out_cost) }}</span></div>
      </div>

      <div class="kpi-cell" @click="activeTab = 'profit'">
        <div class="kpi-cell-head"><span>纯净销售毛利</span><span class="kpi-arrow">↗</span></div>
        <div class="kpi-num">¥{{ fmtMoney(summary.out_gross_profit) }}</div>
        <div class="kpi-foot"><span class="positive">销售毛利率 {{ grossMargin }}%（不含样品/损耗）</span></div>
      </div>

      <div class="kpi-cell" @click="setQuickType('IN')">
        <div class="kpi-cell-head"><span>入库采购总额</span><span class="kpi-arrow">↗</span></div>
        <div class="kpi-num">¥{{ fmtMoney(summary.in_amount) }}</div>
        <div class="kpi-foot"><span>共 {{ summary.in_qty || 0 }} 件入库归集</span></div>
      </div>

      <div class="kpi-cell" @click="activeTab = 'profit'">
        <div class="kpi-cell-head"><span>非销售费用与损耗</span><span class="kpi-arrow">↗</span></div>
        <div class="kpi-num" :class="nonSalesTotal > 0 ? 'num-danger' : ''">¥{{ fmtMoney(nonSalesTotal) }}</div>
        <div class="kpi-foot">
          <span>样品 ¥{{ fmtMoney(summary.sample_cost) }} · 补发 ¥{{ fmtMoney(summary.reship_cost) }} · 报废 ¥{{ fmtMoney(summary.loss_amount) }}</span>
        </div>
      </div>
    </div>

    <div class="panel-card">
      <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 16px; flex-wrap: wrap; gap: 10px">
        <div class="pill-switch">
          <button :class="{ active: activeTab === 'bills' }" @click="activeTab = 'bills'">账单流水明细</button>
          <button :class="{ active: activeTab === 'profit' }" @click="activeTab = 'profit'">经营利润与拼多多费用核算</button>
          <button :class="{ active: activeTab === 'reconcile' }" @click="activeTab = 'reconcile'">每日账务核对</button>
        </div>

        <div class="quick-dates" v-if="activeTab !== 'reconcile'">
          <button class="filter-pill" :class="{ active: dateShortcut === 'TODAY' }" @click="applyDateShortcut('TODAY')">今天</button>
          <button class="filter-pill" :class="{ active: dateShortcut === '7D' }" @click="applyDateShortcut('7D')">近 7 天</button>
          <button class="filter-pill" :class="{ active: dateShortcut === 'MONTH' }" @click="applyDateShortcut('MONTH')">本月</button>
          <button class="filter-pill" :class="{ active: dateShortcut === 'YEAR' }" @click="applyDateShortcut('YEAR')">今年</button>
        </div>
      </div>

      <!-- Tab 1：账单流水明细 -->
      <template v-if="activeTab === 'bills'">
        <div style="display: flex; gap: 10px; flex-wrap: wrap; align-items: center; margin-bottom: 14px">
          <div class="filter-pills">
            <button class="filter-pill" :class="{ active: query.billType === '' }" @click="setQuickType('')">全部流水</button>
            <button class="filter-pill" :class="{ active: query.billType === 'OUT' }" @click="setQuickType('OUT')">出库账单</button>
            <button class="filter-pill" :class="{ active: query.billType === 'IN' }" @click="setQuickType('IN')">入库账单</button>
            <button class="filter-pill" :class="{ active: query.billType === 'LOSS' }" @click="setQuickType('LOSS')">报废损耗账单</button>
          </div>

          <el-input v-model="query.startDate" size="small" placeholder="起 YYYY-MM-DD" style="width: 120px" />
          <span style="color: #94a3b8">~</span>
          <el-input v-model="query.endDate" size="small" placeholder="止 YYYY-MM-DD" style="width: 120px" />
          <el-input v-model="query.skuCode" size="small" placeholder="按 SKU 筛选" style="width: 145px" clearable />
          <el-button size="small" type="primary" plain @click="manualQueryBills">查询账单</el-button>
        </div>

        <el-table :data="entries" class="clean-table" size="small" v-loading="loading">
          <el-table-column label="科目与单据" min-width="200">
            <template #default="{ row }">
              <div style="font-weight: 600; color: #0f172a">{{ row.subject }}</div>
              <div class="mono" style="font-size: 11.5px; color: #64748b">{{ row.doc_no }} · {{ row.sku_code }}</div>
            </template>
          </el-table-column>
          <el-table-column prop="qty" label="数量" width="70" align="right" />
          <el-table-column label="业务单价" width="85" align="right"><template #default="{ row }">¥{{ fmtMoney(row.unit_price) }}</template></el-table-column>
          <el-table-column label="移动均价" width="85" align="right"><template #default="{ row }">¥{{ fmtMoney(row.cost_price) }}</template></el-table-column>
          <el-table-column label="发生金额" width="95" align="right"><template #default="{ row }"><strong class="num-cell">¥{{ fmtMoney(row.amount) }}</strong></template></el-table-column>
          <el-table-column label="销售毛利" width="95" align="right">
            <template #default="{ row }">
              <span v-if="row.bill_type === 'OUT' && row.doc_type === 'CK'" :class="row.gross_profit >= 0 ? 'num-success' : 'num-danger'">
                ¥{{ fmtMoney(row.gross_profit) }}
              </span>
              <span v-else class="num-zero">—</span>
            </template>
          </el-table-column>
          <el-table-column prop="partner_name" label="客户 / 供应商" width="135" show-overflow-tooltip />
          <el-table-column prop="occurred_at" label="发生时间" width="148" />
          <el-table-column label="财务审核" width="105" align="right">
            <template #default="{ row }">
              <el-button v-if="row.audit_status === 'PENDING'" size="small" type="primary" link @click="auditBill(row.id)">审核通过</el-button>
              <span v-else class="num-success" style="font-size: 12px">已审核</span>
            </template>
          </el-table-column>
        </el-table>
      </template>

      <!-- Tab 2：真实经营利润与拼多多费用拆解 -->
      <template v-else-if="activeTab === 'profit'">
        <div class="profit-grid">
          <div class="profit-breakdown">
            <div class="sec-h">经营利润结构拆解（销售毛利与各项费用独立核算）</div>
            <div class="pf-row"><span>销售出库收入（{{ summary.shipped_order_count || 0 }} 笔订单）</span><strong>¥{{ fmtMoney(summary.out_revenue) }}</strong></div>
            <div class="pf-row sub"><span>减：销售商品移动加权成本</span><span>− ¥{{ fmtMoney(summary.out_cost) }}</span></div>
            <div class="pf-row total-line"><span>= 纯净销售毛利（毛利率 {{ grossMargin }}%）</span><strong class="num-success">¥{{ fmtMoney(summary.out_gross_profit) }}</strong></div>

            <div class="pf-divider">仓内非销售费用与损耗（不再混入销售毛利）</div>
            <div class="pf-row sub"><span>减：样品领用成本（{{ summary.sample_qty || 0 }} 件）</span><span>− ¥{{ fmtMoney(summary.sample_cost) }}</span></div>
            <div class="pf-row sub"><span>减：售后补发成本（{{ summary.reship_qty || 0 }} 件）</span><span>− ¥{{ fmtMoney(summary.reship_cost) }}</span></div>
            <div class="pf-row sub"><span>减：内部调拨成本</span><span>− ¥{{ fmtMoney(summary.transfer_cost) }}</span></div>
            <div class="pf-row sub"><span>减：报废销毁与盘亏损耗（{{ summary.loss_qty || 0 }} 件）</span><span class="num-danger">− ¥{{ fmtMoney(summary.loss_amount) }}</span></div>

            <div class="pf-divider">拼多多 / 发货履约费用估算（按右侧费率实时测算）</div>
            <div class="pf-row sub"><span>减：快递与包材费用（{{ summary.shipped_order_count || 0 }} 单 × ¥{{ feeCfg.expressPerOrder }}）</span><span>− ¥{{ fmtMoney(estimatedFees.express) }}</span></div>
            <div class="pf-row sub"><span>减：平台技术服务费（{{ feeCfg.platformRate }}%）</span><span>− ¥{{ fmtMoney(estimatedFees.platform) }}</span></div>
            <div class="pf-row sub"><span>减：直通车 / 推广投流费用（{{ feeCfg.adRate }}%）</span><span>− ¥{{ fmtMoney(estimatedFees.ad) }}</span></div>

            <div class="pf-row net-line">
              <span>= 预估经营净利润（净利率 {{ netProfitMargin }}%）</span>
              <strong :class="estimatedNetProfit >= 0 ? 'num-success' : 'num-danger'" style="font-size: 20px">
                ¥{{ fmtMoney(estimatedNetProfit) }}
              </strong>
            </div>
          </div>

          <div class="fee-config-box">
            <div class="sec-h">履约与平台费用参数</div>
            <p style="font-size: 12.5px; color: #64748b; margin: 0 0 14px">
              根据你的快递合同价、包装盒成本、拼多多技术服务费和推广占比调整，实时测算真实赚钱情况：
            </p>
            <el-form label-position="top" size="small">
              <el-form-item label="单均快递 + 包装成本（元 / 单）">
                <el-input-number v-model="feeCfg.expressPerOrder" :min="0" :max="50" :step="0.5" :precision="2" style="width: 100%" />
              </el-form-item>
              <el-form-item label="拼多多平台技术服务费率（%）">
                <el-input-number v-model="feeCfg.platformRate" :min="0" :max="30" :step="0.2" :precision="1" style="width: 100%" />
              </el-form-item>
              <el-form-item label="推广投流费用占比（占销售额 %）">
                <el-input-number v-model="feeCfg.adRate" :min="0" :max="60" :step="1" :precision="1" style="width: 100%" />
              </el-form-item>
            </el-form>
          </div>
        </div>
      </template>

      <!-- Tab 3：每日账务核对 -->
      <template v-else>
        <div style="margin-bottom: 12px; font-size: 13px; color: #64748b">
          系统每日自动执行 6 项一致性核对（订单与出库单、台账实物与流水、待出库锁定量、销售金额、销毁损耗金额、不良品闭合），发现异常只告警不自动改数。
        </div>
        <el-table :data="reconcileRuns" class="clean-table" size="small" style="margin-bottom: 18px">
          <el-table-column prop="biz_date" label="核对日期" width="115" />
          <el-table-column label="核对结果" width="120" align="center"><template #default="{ row }"><StatusBadge :status="row.status" /></template></el-table-column>
          <el-table-column prop="summary" label="核对结论" />
          <el-table-column prop="created_by" label="执行人" width="115" />
          <el-table-column prop="created_at" label="时间" width="150" />
        </el-table>

        <div style="font-weight: 700; font-size: 14px; margin-bottom: 8px">核对异常记录</div>
        <el-table :data="reconcileDiffs" class="clean-table" size="small" empty-text="当前零差异，全部单据、库存与财务账目完全一致">
          <el-table-column prop="biz_date" label="日期" width="110" />
          <el-table-column prop="check_type" label="异常项" width="175" />
          <el-table-column prop="diff_detail" label="差异详情" />
        </el-table>
      </template>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { useRoute } from 'vue-router'
import { ElMessage } from 'element-plus'
import http from '../../api/http'
import StatusBadge from '../../components/StatusBadge.vue'

const route = useRoute()
const activeTab = ref<'bills' | 'profit' | 'reconcile'>('bills')
const loading = ref(false)
const dateShortcut = ref<'TODAY' | '7D' | 'MONTH' | 'YEAR' | 'CUSTOM'>('MONTH')

function fmtDate(d: Date) {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

const now = new Date()
const curYear = String(now.getFullYear())
const curMonth = `${curYear}-${String(now.getMonth() + 1).padStart(2, '0')}`

const query = reactive({ billType: '', periodMode: 'MONTH', startDate: '', endDate: '', month: curMonth, year: curYear, skuCode: '' })
const summary = reactive<any>({})
const entries = ref<any[]>([])
const reconcileRuns = ref<any[]>([])
const reconcileDiffs = ref<any[]>([])

const feeCfg = reactive({ expressPerOrder: 3.5, platformRate: 0.6, adRate: 8.0 })

const fmtMoney = (v: any) => Number(v || 0).toFixed(2)

const grossMargin = computed(() => {
  const rev = Number(summary.out_revenue || 0)
  if (rev <= 0) return '0.0'
  return ((Number(summary.out_gross_profit || 0) / rev) * 100).toFixed(1)
})

const nonSalesTotal = computed(
  () =>
    Number(summary.sample_cost || 0) +
    Number(summary.reship_cost || 0) +
    Number(summary.transfer_cost || 0) +
    Number(summary.loss_amount || 0)
)

const estimatedFees = computed(() => {
  const rev = Number(summary.out_revenue || 0)
  const orders = Number(summary.shipped_order_count || 0)
  return {
    express: Number((orders * feeCfg.expressPerOrder).toFixed(2)),
    platform: Number(((rev * feeCfg.platformRate) / 100).toFixed(2)),
    ad: Number(((rev * feeCfg.adRate) / 100).toFixed(2))
  }
})

const estimatedNetProfit = computed(() => {
  return Number(
    (
      Number(summary.out_gross_profit || 0) -
      nonSalesTotal.value -
      estimatedFees.value.express -
      estimatedFees.value.platform -
      estimatedFees.value.ad
    ).toFixed(2)
  )
})

const netProfitMargin = computed(() => {
  const rev = Number(summary.out_revenue || 0)
  if (rev <= 0) return '0.0'
  return ((estimatedNetProfit.value / rev) * 100).toFixed(1)
})

function applyDateShortcut(sc: 'TODAY' | '7D' | 'MONTH' | 'YEAR') {
  dateShortcut.value = sc
  const today = new Date()
  if (sc === 'TODAY') {
    query.periodMode = 'DAY'
    query.startDate = fmtDate(today)
    query.endDate = fmtDate(today)
  } else if (sc === '7D') {
    const start = new Date()
    start.setDate(today.getDate() - 6)
    query.periodMode = 'DAY'
    query.startDate = fmtDate(start)
    query.endDate = fmtDate(today)
  } else if (sc === 'MONTH') {
    query.periodMode = 'MONTH'
    query.month = curMonth
    query.startDate = ''
    query.endDate = ''
  } else {
    query.periodMode = 'YEAR'
    query.year = curYear
    query.startDate = ''
    query.endDate = ''
  }
  loadBills()
}

function setQuickType(t: string) {
  query.billType = t
  activeTab.value = 'bills'
  loadBills()
}

function manualQueryBills() {
  if (query.startDate || query.endDate) {
    query.periodMode = 'DAY'
    dateShortcut.value = 'CUSTOM'
  }
  loadBills()
}

async function loadBills() {
  loading.value = true
  try {
    const res: any = await http.get('/bill/query', { params: query })
    Object.assign(summary, res.data?.summary || {})
    entries.value = res.data?.entries || []
  } finally {
    loading.value = false
  }
}

async function loadReconcile() {
  const res: any = await http.get('/finance/reconcile')
  reconcileRuns.value = res.data?.runs || []
  reconcileDiffs.value = res.data?.diffs || []
}

async function auditBill(id: number) {
  const res: any = await http.post(`/bill/${id}/audit`)
  ElMessage.success(res.message)
  await loadBills()
}

async function runReconcile() {
  const res: any = await http.post('/finance/reconcile/run')
  ElMessage[res.data?.status === 'PASS' ? 'success' : 'warning'](res.message)
  await loadReconcile()
  activeTab.value = 'reconcile'
}

function exportCsv() {
  const token = localStorage.getItem('erp_token') || ''
  const qs = new URLSearchParams(query as any).toString()
  fetch(`/api/bill/export?${qs}`, { headers: { Authorization: `Bearer ${token}` } })
    .then((r) => r.blob())
    .then((blob) => {
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `erp_bills_${Date.now()}.csv`
      a.click()
      URL.revokeObjectURL(url)
      ElMessage.success('账单 CSV 已导出')
    })
}

onMounted(async () => {
  if (route.query.tab === 'reconcile') activeTab.value = 'reconcile'
  if (route.query.tab === 'profit') activeTab.value = 'profit'
  await Promise.all([loadBills(), loadReconcile()])
})
</script>

<style scoped>
.quick-dates {
  display: flex;
  gap: 6px;
}

.profit-grid {
  display: grid;
  grid-template-columns: 1.5fr 1fr;
  gap: 20px;
  align-items: start;
}

@media (max-width: 900px) {
  .profit-grid {
    grid-template-columns: 1fr;
  }
}

.sec-h {
  font-size: 14.5px;
  font-weight: 700;
  color: #0f172a;
  margin-bottom: 12px;
}

.profit-breakdown {
  background: #f8fafc;
  border: 1px solid #e2e8f0;
  border-radius: 12px;
  padding: 16px 18px;
}

.pf-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 7px 0;
  font-size: 13.5px;
  color: #0f172a;
  font-variant-numeric: tabular-nums;
}

.pf-row.sub {
  color: #475569;
  font-size: 13px;
}

.pf-row.total-line {
  border-top: 1px dashed #cbd5e1;
  margin-top: 6px;
  padding-top: 10px;
  font-weight: 700;
}

.pf-divider {
  font-size: 12px;
  font-weight: 600;
  color: #64748b;
  margin: 14px 0 6px;
  padding-top: 10px;
  border-top: 1px solid #e2e8f0;
}

.pf-row.net-line {
  border-top: 2px solid #cbd5e1;
  margin-top: 10px;
  padding-top: 12px;
  font-weight: 800;
  font-size: 15px;
}

.fee-config-box {
  background: #ffffff;
  border: 1px solid #e2e8f0;
  border-radius: 12px;
  padding: 16px 18px;
}
</style>
