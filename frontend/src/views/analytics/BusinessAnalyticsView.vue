<template>
  <div class="page-wrap" v-loading="loading">
    <div class="page-header">
      <div>
        <h1 class="page-title">补货与滞销分析</h1>
        <div class="page-subtitle">结合日均销量、到货周期与安全库存自动算出补货件数，同步识别手机型号资金占用与长期滞销积压</div>
      </div>
      <div style="display: flex; gap: 10px; align-items: center; flex-wrap: wrap">
        <span style="font-size: 13px; color: #475569">到货周期(天)</span>
        <el-input-number v-model="leadDays" :min="1" :max="30" size="small" style="width: 95px" @change="loadData" />
        <span style="font-size: 13px; color: #475569">参考销量窗口</span>
        <el-select v-model="salesWindowDays" size="small" style="width: 105px" @change="loadData">
          <el-option :value="7" label="近 7 天" />
          <el-option :value="14" label="近 14 天" />
          <el-option :value="30" label="近 30 天" />
        </el-select>
        <el-button type="primary" plain size="small" @click="loadData">重新测算</el-button>
      </div>
    </div>

    <!-- 4 列经营决策 KPI -->
    <div class="kpi-strip">
      <div class="kpi-cell" @click="activeTab = 'capital'">
        <div class="kpi-cell-head"><span>当前库存资金占用</span><span class="kpi-arrow">↗</span></div>
        <div class="kpi-num">¥{{ fmtMoney(summary.totalCapitalCost) }}</div>
        <div class="kpi-foot"><span>按移动加权成本实时折算</span></div>
      </div>
      <div class="kpi-cell" @click="activeTab = 'replenish'">
        <div class="kpi-cell-head"><span>建议补货商品</span><span class="kpi-arrow">↗</span></div>
        <div class="kpi-num is-brand">{{ summary.needReplenishCount }}<span class="kpi-unit">款</span></div>
        <div class="kpi-foot"><span class="warn">按 {{ leadDays }} 天到货周期测算</span></div>
      </div>
      <div class="kpi-cell" @click="activeTab = 'replenish'">
        <div class="kpi-cell-head"><span>建议采购总量</span><span class="kpi-arrow">↗</span></div>
        <div class="kpi-num">{{ summary.totalSuggestedQty }}<span class="kpi-unit">件</span></div>
        <div class="kpi-foot"><span>已自动扣减在途待上架数量</span></div>
      </div>
      <div class="kpi-cell" @click="activeTab = 'capital'">
        <div class="kpi-cell-head"><span>周转偏慢 / 滞销款</span><span class="kpi-arrow">↗</span></div>
        <div class="kpi-num">{{ summary.overstockCount }}<span class="kpi-unit">款</span></div>
        <div class="kpi-foot">
          <span>30天 {{ summary.slow30Count }} · 60天 {{ summary.slow60Count }} · 90天+ {{ summary.slow90Count }}</span>
        </div>
      </div>
    </div>

    <div class="panel-card">
      <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 16px; flex-wrap: wrap; gap: 10px">
        <div class="pill-switch">
          <button :class="{ active: activeTab === 'replenish' }" @click="activeTab = 'replenish'">智能补货建议</button>
          <button :class="{ active: activeTab === 'capital' }" @click="activeTab = 'capital'">型号资金占用与滞销评估</button>
        </div>
        <el-checkbox v-if="activeTab === 'replenish'" v-model="onlyNeedReplenish">只看需要补货的商品</el-checkbox>
      </div>

      <!-- Tab 1: 智能补货建议表 -->
      <el-table v-if="activeTab === 'replenish'" :data="replenishRows" class="clean-table">
        <el-table-column label="商品 / SKU" min-width="230">
          <template #default="{ row }">
            <div style="font-weight: 600; color: #0f172a">{{ row.cn_name }}</div>
            <div class="mono" style="font-size: 12px; color: #64748b">{{ row.sku_code }}</div>
          </template>
        </el-table-column>
        <el-table-column label="可售" width="85" align="right">
          <template #default="{ row }">
            <span class="num-cell" :class="row.in_warehouse_qty < row.safety_stock ? 'num-danger' : 'num-sellable'">
              {{ row.in_warehouse_qty }}
            </span>
          </template>
        </el-table-column>
        <el-table-column label="在途待上" width="85" align="right">
          <template #default="{ row }">
            <span class="num-cell" :class="row.incoming_qty > 0 ? '' : 'num-zero'">{{ row.incoming_qty }}</span>
          </template>
        </el-table-column>
        <el-table-column prop="safety_stock" label="安全库存" width="85" align="right" />
        <el-table-column label="日均销量" width="90" align="right">
          <template #default="{ row }">
            <span class="num-cell">{{ row.daily_avg_sales }}</span>
          </template>
        </el-table-column>
        <el-table-column label="预计可售天数" width="115" align="right">
          <template #default="{ row }">
            <span v-if="row.days_of_supply >= 999" class="num-zero">无动销</span>
            <span v-else :class="row.days_of_supply <= leadDays ? 'num-danger' : row.days_of_supply > 60 ? 'num-warn' : 'num-success'">
              {{ row.days_of_supply }} 天
            </span>
          </template>
        </el-table-column>
        <el-table-column label="建议补货" width="100" align="right">
          <template #default="{ row }">
            <span v-if="row.suggested_replenish > 0" class="num-cell num-sellable">{{ row.suggested_replenish }} 件</span>
            <span v-else class="num-zero">暂不补货</span>
          </template>
        </el-table-column>
        <el-table-column prop="advice" label="经营建议" min-width="190" show-overflow-tooltip />
        <el-table-column label="操作" width="110" align="right">
          <template #default="{ row }">
            <el-button
              v-if="row.suggested_replenish > 0"
              link
              type="primary"
              @click="goQuickPurchase(row)"
            >
              一键采购入库
            </el-button>
            <el-button v-else link type="info" @click="router.push(`/inventory/board?keyword=${encodeURIComponent(row.sku_code)}`)">
              查库存
            </el-button>
          </template>
        </el-table-column>
      </el-table>

      <!-- Tab 2: 手机型号资金占用 + 滞销积压清单 -->
      <div v-else>
        <div class="sec-title">各手机型号库存资金占用分布（防旧机型积压占压现金流）</div>
        <div class="model-cap-list">
          <div v-for="m in modelCapital" :key="m.model_code" class="cap-row">
            <div class="cap-name">
              <strong>{{ m.model_label }}</strong>
              <span class="mono" style="font-size: 11.5px; color: #94a3b8; margin-left: 6px">{{ m.model_code }}</span>
            </div>
            <div class="cap-bar-wrap">
              <div class="cap-bar-fill" :style="{ width: Math.max(2, m.ratio) + '%' }"></div>
            </div>
            <div class="cap-val">
              <strong>¥{{ fmtMoney(m.capital_cost) }}</strong>
              <span class="cap-meta">{{ m.ratio }}% · {{ m.total_qty }} 件</span>
            </div>
          </div>
        </div>

        <div class="sec-title" style="margin-top: 24px">单品资金占用与滞销清仓评估</div>
        <el-table :data="capitalRows" class="clean-table">
          <el-table-column label="商品 / SKU" min-width="225">
            <template #default="{ row }">
              <div style="font-weight: 600">{{ row.cn_name }}</div>
              <div class="mono" style="font-size: 12px; color: #64748b">{{ row.sku_code }}</div>
            </template>
          </el-table-column>
          <el-table-column prop="total_physical_qty" label="实物库存" width="90" align="right" />
          <el-table-column label="成本单价" width="90" align="right">
            <template #default="{ row }">¥{{ fmtMoney(row.avg_cost) }}</template>
          </el-table-column>
          <el-table-column label="占用资金" width="110" align="right">
            <template #default="{ row }"><strong class="num-cell">¥{{ fmtMoney(row.capital_cost) }}</strong></template>
          </el-table-column>
          <el-table-column label="窗口销量" width="90" align="right">
            <template #default="{ row }">
              <span :class="row.sold_qty === 0 ? 'num-warn' : ''">{{ row.sold_qty }} 件</span>
            </template>
          </el-table-column>
          <el-table-column label="滞销状态" width="135" align="center">
            <template #default="{ row }">
              <el-tag v-if="row.slow_level === 'SLOW_90'" type="danger" size="small">90天+ 严重积压</el-tag>
              <el-tag v-else-if="row.slow_level === 'SLOW_60'" type="warning" size="small">60天 滞销</el-tag>
              <el-tag v-else-if="row.slow_level === 'SLOW_30' || row.slow_level === 'OVERSTOCK'" type="warning" effect="plain" size="small">周转偏慢</el-tag>
              <el-tag v-else type="success" effect="plain" size="small">周转正常</el-tag>
            </template>
          </el-table-column>
          <el-table-column prop="advice" label="清仓 / 调优建议" min-width="190" />
        </el-table>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { useRouter } from 'vue-router'
import http from '../../api/http'

const router = useRouter()
const loading = ref(false)
const activeTab = ref<'replenish' | 'capital'>('replenish')
const leadDays = ref(4)
const salesWindowDays = ref(30)
const onlyNeedReplenish = ref(false)

const summary = reactive<any>({
  totalCapitalCost: 0,
  needReplenishCount: 0,
  totalSuggestedQty: 0,
  slow30Count: 0,
  slow60Count: 0,
  slow90Count: 0,
  overstockCount: 0
})
const modelCapital = ref<any[]>([])
const items = ref<any[]>([])

const fmtMoney = (v: any) => Number(v || 0).toFixed(2)

const replenishRows = computed(() =>
  onlyNeedReplenish.value ? items.value.filter((x) => x.suggested_replenish > 0) : items.value
)

const capitalRows = computed(() => [...items.value].sort((a, b) => b.capital_cost - a.capital_cost))

async function loadData() {
  loading.value = true
  try {
    const res: any = await http.get('/analytics/replenish-and-slow', {
      params: { leadDays: leadDays.value, salesWindowDays: salesWindowDays.value }
    })
    Object.assign(summary, res.data?.summary || {})
    modelCapital.value = res.data?.modelCapital || []
    items.value = res.data?.items || []
  } finally {
    loading.value = false
  }
}

function goQuickPurchase(row: any) {
  router.push(`/inbound?action=receive&docType=RK&sku=${encodeURIComponent(row.sku_code)}&qty=${row.suggested_replenish}`)
}

onMounted(loadData)
</script>

<style scoped>
.sec-title {
  font-size: 14.5px;
  font-weight: 700;
  color: #0f172a;
  margin-bottom: 14px;
}

.model-cap-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.cap-row {
  display: grid;
  grid-template-columns: 180px 1fr 200px;
  align-items: center;
  gap: 14px;
}

@media (max-width: 768px) {
  .cap-row {
    grid-template-columns: 1fr;
    gap: 6px;
  }
}

.cap-bar-wrap {
  height: 10px;
  background: #f1f5f9;
  border-radius: 999px;
  overflow: hidden;
}

.cap-bar-fill {
  height: 100%;
  background: #2563eb;
  border-radius: 999px;
}

.cap-val {
  text-align: right;
  font-size: 13.5px;
  font-variant-numeric: tabular-nums;
}

.cap-meta {
  font-size: 12px;
  color: #64748b;
  margin-left: 8px;
}
</style>
