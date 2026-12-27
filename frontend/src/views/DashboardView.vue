<template>
  <div class="page-wrap" v-loading="loading">
    <!-- 顶部标题 + 周期切换 + 高频主动作 -->
    <div class="page-header">
      <div>
        <h1 class="page-title">经营总览</h1>
        <div class="page-subtitle">{{ todayLabel }} · 更新于 {{ data.updatedAt || '--:--' }}</div>
      </div>
      <div class="header-actions">
        <div class="pill-switch">
          <button :class="{ active: range === 'today' }" @click="switchRange('today')">今天</button>
          <button :class="{ active: range === '7d' }" @click="switchRange('7d')">近 7 天</button>
        </div>
        <el-button plain @click="router.push('/inventory/board')">查库存</el-button>
        <el-button type="primary" @click="router.push('/orders?openImport=1')">
          <el-icon style="margin-right: 5px"><Upload /></el-icon>
          导入拼多多订单
        </el-button>
      </div>
    </div>

    <!-- 一体化 4 列核心经营指标（1366px 稳定 4 列，移动端 2×2） -->
    <div class="kpi-strip">
      <div class="kpi-cell" @click="router.push('/orders')">
        <div class="kpi-cell-head">
          <span>有效订单额</span>
          <span class="kpi-arrow">↗</span>
        </div>
        <div class="kpi-num is-brand">¥{{ fmtMoney(data.kpis.validOrderAmount) }}</div>
        <div class="kpi-foot">
          <span>{{ range === 'today' ? '今日' : '近 7 天' }} {{ data.kpis.validOrderCount }} 单 · 共 {{ data.kpis.validOrderQty }} 件</span>
        </div>
      </div>

      <div class="kpi-cell" @click="router.push('/outbound/pick')">
        <div class="kpi-cell-head">
          <span>销售出库额</span>
          <span class="kpi-arrow">↗</span>
        </div>
        <div class="kpi-num">¥{{ fmtMoney(data.kpis.salesRevenue) }}</div>
        <div class="kpi-foot">
          <span>已出库 {{ data.kpis.shippedTaskCount }} 单 · {{ data.kpis.shippedQty }} 件</span>
        </div>
      </div>

      <div class="kpi-cell" @click="router.push('/finance')">
        <div class="kpi-cell-head">
          <span>销售毛利</span>
          <span class="kpi-arrow">↗</span>
        </div>
        <div class="kpi-num">¥{{ fmtMoney(data.kpis.salesGrossProfit) }}</div>
        <div class="kpi-foot">
          <span class="positive">毛利率 {{ data.kpis.grossMargin }}%</span>
          <span v-if="data.financeStats.sample_cost > 0">· 样品费已单列</span>
        </div>
      </div>

      <div class="kpi-cell" @click="router.push('/orders?status=PENDING_REVIEW')">
        <div class="kpi-cell-head">
          <span>当前待出库</span>
          <span class="kpi-arrow">↗</span>
        </div>
        <div class="kpi-num">{{ data.kpis.pendingOutboundQty }}<span class="kpi-unit">件</span></div>
        <div class="kpi-foot">
          <span>{{ data.kpis.pendingOrderCount }} 单</span>
          <span v-if="data.kpis.pendingReviewCount > 0" class="warn">· 其中 {{ data.kpis.pendingReviewCount }} 单待审核</span>
        </div>
      </div>
    </div>

    <!-- 中部双栏：左「优先处理行动清单」 + 右「近 7 天销售出库额趋势」 -->
    <div class="mid-grid">
      <div class="panel-card">
        <div class="card-head">
          <span class="card-title">优先处理</span>
          <span v-if="data.todos.blockedPickCount > 0" class="status-pill warn">
            {{ data.todos.blockedPickCount }} 单拣货受阻
          </span>
          <span v-else-if="data.todos.lowStockTotalCount > 0" class="status-pill warn">
            {{ data.todos.lowStockTotalCount }} 款低于安全库存
          </span>
          <span v-else class="status-pill ok">当前无阻塞异常</span>
        </div>

        <div v-if="data.priorityActions.length === 0" class="empty-action">
          所有订单、上架与审批均已处理完毕，运营状态平稳。
        </div>

        <div v-else class="action-list">
          <div
            v-for="act in data.priorityActions.slice(0, 5)"
            :key="act.id"
            class="action-row"
            @click="router.push(act.route)"
          >
            <div class="action-icon" :class="`ic-${act.level}`">
              <el-icon><component :is="act.icon" /></el-icon>
            </div>
            <div class="action-body">
              <div class="action-title">{{ act.title }}</div>
              <div class="action-sub">{{ act.subtitle }}</div>
            </div>
            <div class="action-link">{{ act.actionLabel }} ›</div>
          </div>
        </div>
      </div>

      <div class="panel-card trend-card">
        <div class="card-head">
          <span class="card-title">销售出库额 / 元</span>
          <span class="card-sub">近 7 天真实出库趋势</span>
        </div>

        <div class="svg-chart-wrap">
          <svg viewBox="0 0 460 175" class="trend-svg" preserveAspectRatio="none">
            <defs>
              <linearGradient id="trendAreaGrad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stop-color="#2563eb" stop-opacity="0.16" />
                <stop offset="100%" stop-color="#2563eb" stop-opacity="0.01" />
              </linearGradient>
            </defs>
            <!-- 横向参考线与刻度 -->
            <g v-for="(tick, idx) in yTicks" :key="idx">
              <line x1="42" :y1="tick.y" x2="444" :y2="tick.y" stroke="#eef2f6" stroke-width="1" />
              <text x="36" :y="tick.y + 4" text-anchor="end" fill="#94a3b8" font-size="11">{{ tick.label }}</text>
            </g>
            <!-- 柔和填充区 -->
            <path v-if="chartAreaPath" :d="chartAreaPath" fill="url(#trendAreaGrad)" />
            <!-- 主折线 -->
            <polyline v-if="chartLinePoints" :points="chartLinePoints" fill="none" stroke="#2563eb" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round" />
            <!-- 数据点与 X 轴标签 -->
            <g v-for="(pt, i) in chartPoints" :key="pt.date">
              <circle
                :cx="pt.x"
                :cy="pt.y"
                :r="i === chartPoints.length - 1 ? 5 : 3.5"
                :fill="i === chartPoints.length - 1 ? '#2563eb' : '#ffffff'"
                stroke="#2563eb"
                stroke-width="2"
              >
                <title>{{ pt.date }}：销售出库 ¥{{ pt.revenue.toFixed(2) }}（毛利 ¥{{ pt.grossProfit.toFixed(2) }}，{{ pt.qty }} 件）</title>
              </circle>
              <text
                :x="pt.x"
                y="166"
                text-anchor="middle"
                :fill="i === chartPoints.length - 1 ? '#2563eb' : '#64748b'"
                :font-weight="i === chartPoints.length - 1 ? '700' : '400'"
                font-size="11"
              >
                {{ pt.label }}
              </text>
            </g>
          </svg>
        </div>

        <div class="trend-foot">
          <div>
            <span style="color: #64748b; margin-right: 8px">{{ shortToday }}</span>
            <strong style="font-size: 15px; color: #0f172a">¥{{ fmtMoney(todayTrendRevenue) }}</strong>
            <span style="color: #64748b; font-size: 12px; margin-left: 10px">
              库存占用资金 ¥{{ fmtMoney(data.stockSummary.total_capital_cost) }}
            </span>
          </div>
          <el-button link type="primary" size="small" @click="caliberDialog = true">查看口径 ›</el-button>
        </div>
      </div>
    </div>

    <!-- 全仓实物 6 状态比例条（安静清晰，可售 / 待出库 / 盘点冻结 / 暂存·在途 / 不良品 / 待销毁） -->
    <div class="panel-card">
      <div class="card-head" style="margin-bottom: 14px">
        <div style="display: flex; align-items: baseline; gap: 10px">
          <span class="card-title">全仓实物</span>
          <strong style="font-size: 18px; color: #0f172a">{{ data.stockSummary.total_physical_qty }} 件</strong>
        </div>
        <el-button link type="primary" @click="router.push('/inventory/board')">查库存 ›</el-button>
      </div>

      <div class="stacked-bar">
        <div
          v-for="seg in stockSegments"
          :key="seg.key"
          class="bar-seg"
          :style="{ width: seg.pct + '%', background: seg.color }"
          :title="`${seg.label}：${seg.val} 件 (${seg.pct.toFixed(1)}%)`"
        ></div>
      </div>

      <div class="stock-legend-grid">
        <div
          v-for="seg in stockSegments"
          :key="seg.key"
          class="legend-item"
          @click="router.push(seg.route)"
        >
          <div class="legend-label">
            <span class="dot" :style="{ background: seg.color }"></span>
            <span>{{ seg.label }}</span>
          </div>
          <div class="legend-num" :class="{ 'is-warn': seg.key === 'frozen' && seg.val > 0 }">{{ seg.val }}</div>
        </div>
      </div>
    </div>

    <!-- 拼多多 48h 发货时效倒计时（有待发拼多多单时自动出现） -->
    <div v-if="data.pddUrgentOrders.length > 0" class="panel-card">
      <div class="card-head" style="margin-bottom: 12px">
        <div>
          <span class="card-title">拼多多待发货时效监控</span>
          <span class="card-sub" style="margin-left: 8px">按 48 小时揽收红线倒计时，防延迟发货罚款</span>
        </div>
        <el-button link type="primary" @click="router.push('/orders?source=PDD_IMPORT')">全部拼多多单 ›</el-button>
      </div>
      <el-table :data="data.pddUrgentOrders" class="clean-table" size="small">
        <el-table-column label="拼多多订单号" min-width="175">
          <template #default="{ row }">
            <div class="mono" style="font-weight: 600">{{ row.external_order_no || row.order_no }}</div>
            <div style="font-size: 11.5px; color: #64748b">{{ row.order_no }} · {{ row.receiver_name || '买家' }}</div>
          </template>
        </el-table-column>
        <el-table-column prop="total_qty" label="件数" width="80" align="right" />
        <el-table-column label="金额" width="100" align="right">
          <template #default="{ row }">¥{{ fmtMoney(row.total_amount) }}</template>
        </el-table-column>
        <el-table-column label="当前状态" width="110" align="center">
          <template #default="{ row }"><StatusBadge :status="row.status" /></template>
        </el-table-column>
        <el-table-column label="剩余发货时间" width="145" align="right">
          <template #default="{ row }">
            <span :class="row.urgency === 'OVERDUE' ? 'num-danger' : row.urgency === 'URGENT' ? 'num-warn' : 'num-success'">
              {{ row.remainHours <= 0 ? '已超时 ' + Math.abs(row.remainHours) + 'h' : '剩 ' + row.remainHours + ' 小时' }}
            </span>
          </template>
        </el-table-column>
        <el-table-column label="操作" width="110" align="right">
          <template #default="{ row }">
            <el-button link type="primary" size="small" @click="router.push(`/orders?keyword=${encodeURIComponent(row.order_no)}`)">
              去处理
            </el-button>
          </template>
        </el-table-column>
      </el-table>
    </div>

    <!-- 底部安静的账务核对状态栏 -->
    <div class="reconcile-footer">
      <div class="rec-left" @click="router.push('/finance?tab=reconcile')">
        <span class="rec-dot" :class="data.latestReconcile?.status === 'PASS' ? 'ok' : 'err'"></span>
        <span>
          {{ data.latestReconcile?.status === 'PASS' ? '账务核对通过 · 6 项检查全部一致' : '发现账务核对异常，请及时排查' }} ›
        </span>
      </div>
      <div class="rec-right" @click="caliberDialog = true">查看数据口径说明 ›</div>
    </div>

    <!-- 经营口径透明说明弹窗 -->
    <el-dialog v-model="caliberDialog" title="经营数据统计口径说明" width="520px">
      <ul class="caliber-list">
        <li><strong>可售库存</strong>：仅统计良品存储区与拣货区中<strong>未被订单占用且未盘点冻结</strong>的良品数量，与客户下单端实时可售 100% 一致。</li>
        <li><strong>待出库</strong>：客户下单或拼多多导入后立刻锁定，在员工完成复核出库前归为待出库，不计入可售库存。</li>
        <li><strong>盘点冻结</strong>：正在盲盘中的库位良品独立列示，盘点审批完成后自动解冻恢复可售。</li>
        <li><strong>销售毛利</strong>：严格按销售出库单（销售收入 − 移动加权商品成本）核算；<strong>样品领用、售后补发、内部调拨与报废销毁</strong>均独立核算，绝不混入销售毛利。</li>
      </ul>
      <template #footer>
        <el-button type="primary" @click="caliberDialog = false">我知道了</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { useRouter } from 'vue-router'
import http from '../api/http'
import StatusBadge from '../components/StatusBadge.vue'

const router = useRouter()
const loading = ref(false)
const range = ref<'today' | '7d'>('today')
const caliberDialog = ref(false)

const data = reactive<any>({
  updatedAt: '',
  kpis: {
    validOrderAmount: 0,
    validOrderCount: 0,
    validOrderQty: 0,
    salesRevenue: 0,
    shippedTaskCount: 0,
    shippedQty: 0,
    salesGrossProfit: 0,
    grossMargin: 0,
    pendingOutboundQty: 0,
    pendingOrderCount: 0,
    pendingReviewCount: 0
  },
  stockSummary: {
    in_warehouse_qty: 0,
    pending_outbound_qty: 0,
    frozen_qty: 0,
    in_transit_staging_qty: 0,
    defective_qty: 0,
    scrap_pending_qty: 0,
    total_physical_qty: 0,
    total_capital_cost: 0
  },
  financeStats: {},
  todos: { blockedPickCount: 0, lowStockTotalCount: 0 },
  priorityActions: [],
  salesTrend7d: [],
  pddUrgentOrders: [],
  latestReconcile: null
})

const todayLabel = computed(() => {
  const d = new Date()
  const weeks = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六']
  return `${d.getMonth() + 1} 月 ${d.getDate()} 日 · ${weeks[d.getDay()]}`
})

const shortToday = computed(() => {
  const d = new Date()
  return `${d.getMonth() + 1} 月 ${d.getDate()} 日`
})

const fmtMoney = (v: any) => Number(v || 0).toFixed(2)

// 6 状态全仓实物比例段
const stockSegments = computed(() => {
  const s = data.stockSummary
  const total = Math.max(1, Number(s.total_physical_qty || 0))
  const raw = [
    { key: 'sellable', label: '可售', val: Number(s.in_warehouse_qty || 0), color: '#2563eb', route: '/inventory/board?tab=SELLABLE' },
    { key: 'pending', label: '待出库', val: Number(s.pending_outbound_qty || 0), color: '#60a5fa', route: '/inventory/board?tab=PENDING_OUT' },
    { key: 'frozen', label: '盘点冻结', val: Number(s.frozen_qty || 0), color: '#d97706', route: '/inventory/board?tab=FROZEN' },
    { key: 'transit', label: '暂存 / 在途', val: Number(s.in_transit_staging_qty || 0), color: '#14b8a6', route: '/inventory/board?tab=TRANSIT' },
    { key: 'defective', label: '不良品', val: Number(s.defective_qty || 0), color: '#64748b', route: '/inventory/board?tab=DEFECTIVE' },
    { key: 'scrap', label: '待销毁', val: Number(s.scrap_pending_qty || 0), color: '#be123c', route: '/inventory/board?tab=SCRAP' }
  ]
  return raw.map((item) => ({
    ...item,
    pct: item.val > 0 ? Math.max(1.2, (item.val / total) * 100) : 0
  }))
})

// 干净的 SVG 近 7 天销售出库额折线计算
const maxTrendVal = computed(() => {
  const vals = (data.salesTrend7d || []).map((d: any) => Number(d.revenue || 0))
  const m = Math.max(100, ...vals)
  return Math.ceil(m / 100) * 100
})

const yTicks = computed(() => {
  const max = maxTrendVal.value
  return [
    { label: String(max), y: 20 },
    { label: String(Math.round(max * 0.66)), y: 62 },
    { label: String(Math.round(max * 0.33)), y: 104 },
    { label: '0', y: 146 }
  ]
})

const chartPoints = computed(() => {
  const list = data.salesTrend7d || []
  if (list.length === 0) return []
  const max = maxTrendVal.value
  const left = 54
  const right = 438
  const step = list.length > 1 ? (right - left) / (list.length - 1) : 0
  return list.map((item: any, idx: number) => {
    const rev = Number(item.revenue || 0)
    const x = Math.round(left + idx * step)
    const y = Math.round(146 - (rev / max) * 126)
    return { ...item, x, y }
  })
})

const chartLinePoints = computed(() => chartPoints.value.map((p: any) => `${p.x},${p.y}`).join(' '))

const chartAreaPath = computed(() => {
  const pts = chartPoints.value
  if (pts.length === 0) return ''
  const first = pts[0]
  const last = pts[pts.length - 1]
  const line = pts.map((p: any) => `L ${p.x} ${p.y}`).join(' ')
  return `M ${first.x} 146 ${line} L ${last.x} 146 Z`
})

const todayTrendRevenue = computed(() => {
  const list = data.salesTrend7d || []
  return list.length ? Number(list[list.length - 1].revenue || 0) : 0
})

async function loadData() {
  loading.value = true
  try {
    const res: any = await http.get('/dashboard/overview', { params: { range: range.value } })
    Object.assign(data, res.data)
  } finally {
    loading.value = false
  }
}

async function switchRange(next: 'today' | '7d') {
  if (range.value === next) return
  range.value = next
  await loadData()
}

onMounted(loadData)
</script>

<style scoped>
.header-actions {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.mid-grid {
  display: grid;
  grid-template-columns: 1.35fr 1fr;
  gap: 18px;
}

@media (max-width: 1080px) {
  .mid-grid {
    grid-template-columns: 1fr;
  }
}

.card-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 14px;
}

.card-title {
  font-size: 16px;
  font-weight: 700;
  color: #0f172a;
}

.card-sub {
  font-size: 12.5px;
  color: #94a3b8;
}

.status-pill {
  font-size: 12px;
  font-weight: 600;
  padding: 3px 10px;
  border-radius: 999px;
}

.status-pill.warn {
  background: #fef3c7;
  color: #b45309;
}

.status-pill.ok {
  background: #ecfdf5;
  color: #047857;
}

.action-list {
  display: flex;
  flex-direction: column;
}

.action-row {
  display: flex;
  align-items: center;
  gap: 13px;
  padding: 12px 10px;
  border-radius: 10px;
  cursor: pointer;
  transition: background-color 150ms ease;
}

.action-row:hover {
  background: #f8fafc;
}

.action-icon {
  width: 36px;
  height: 36px;
  border-radius: 10px;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 17px;
  flex-shrink: 0;
}

.ic-warning { background: #fef3c7; color: #b45309; }
.ic-danger { background: #fee2e2; color: #b42332; }
.ic-primary { background: #eff6ff; color: #2563eb; }
.ic-info { background: #f1f5f9; color: #475569; }

.action-body {
  flex: 1;
  min-width: 0;
}

.action-title {
  font-size: 14px;
  font-weight: 600;
  color: #0f172a;
}

.action-sub {
  font-size: 12.5px;
  color: #64748b;
  margin-top: 2px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.action-link {
  font-size: 13px;
  font-weight: 600;
  color: #2563eb;
  flex-shrink: 0;
}

.empty-action {
  padding: 28px 12px;
  text-align: center;
  color: #64748b;
  font-size: 13.5px;
}

.trend-card {
  display: flex;
  flex-direction: column;
}

.svg-chart-wrap {
  flex: 1;
  min-height: 175px;
}

.trend-svg {
  width: 100%;
  height: 185px;
  display: block;
}

.trend-foot {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding-top: 12px;
  margin-top: 8px;
  border-top: 1px solid #eef2f6;
}

.stacked-bar {
  display: flex;
  height: 9px;
  border-radius: 999px;
  overflow: hidden;
  background: #f1f5f9;
  gap: 2px;
  margin-bottom: 18px;
}

.bar-seg {
  height: 100%;
  transition: width 260ms ease;
}

.stock-legend-grid {
  display: grid;
  grid-template-columns: repeat(6, 1fr);
  gap: 12px;
}

@media (max-width: 900px) {
  .stock-legend-grid {
    grid-template-columns: repeat(3, 1fr);
  }
}

.legend-item {
  cursor: pointer;
  padding: 6px 8px;
  border-radius: 8px;
  transition: background 150ms ease;
}

.legend-item:hover {
  background: #f8fafc;
}

.legend-label {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12.5px;
  color: #64748b;
}

.dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex-shrink: 0;
}

.legend-num {
  font-size: 22px;
  font-weight: 800;
  color: #0f172a;
  margin-top: 5px;
  font-variant-numeric: tabular-nums;
}

.legend-num.is-warn {
  color: #b45309;
}

.reconcile-footer {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 2px 4px;
  font-size: 12.5px;
  color: #64748b;
}

.rec-left {
  display: flex;
  align-items: center;
  gap: 7px;
  cursor: pointer;
}

.rec-left:hover,
.rec-right:hover {
  color: #2563eb;
}

.rec-right {
  cursor: pointer;
}

.rec-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
}

.rec-dot.ok { background: #047857; }
.rec-dot.err { background: #b42332; }

.caliber-list {
  margin: 0;
  padding-left: 18px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  line-height: 1.65;
  color: #334155;
}
</style>
