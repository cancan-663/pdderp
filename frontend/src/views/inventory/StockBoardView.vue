<template>
  <div class="page-wrap">
    <!-- 顶部标题 + 三视角切换（按商品 / 按库位 / 型号×颜色矩阵） -->
    <div class="page-header">
      <div>
        <h1 class="page-title">库存看板</h1>
        <div class="page-subtitle">
          全仓实物 {{ summary.total_physical_qty }} 件 · 可售 {{ summary.in_warehouse_qty }} 件 · 待出库与盘点冻结均不计入可售
        </div>
      </div>
      <div class="pill-switch">
        <button :class="{ active: viewMode === 'SKU' }" @click="switchView('SKU')">按商品</button>
        <button :class="{ active: viewMode === 'LOCATION' }" @click="switchView('LOCATION')">按库位</button>
        <button :class="{ active: viewMode === 'MATRIX' }" @click="switchView('MATRIX')">型号×颜色矩阵</button>
      </div>
    </div>

    <!-- 视角 1 & 2：按商品 / 按库位（极简安静无竖线高级表格） -->
    <div v-if="viewMode !== 'MATRIX'" class="panel-card">
      <div class="toolbar-row">
        <div class="filter-pills">
          <button
            v-for="p in statusPills"
            :key="p.key"
            class="filter-pill"
            :class="{ active: statusTab === p.key }"
            @click="statusTab = p.key"
          >
            {{ p.label }}
          </button>
        </div>

        <div class="search-right">
          <el-select
            v-if="viewMode === 'LOCATION'"
            v-model="filters.zoneCode"
            placeholder="全部库区"
            clearable
            size="small"
            style="width: 140px"
            @change="loadBoard"
          >
            <el-option v-for="z in zones" :key="z.zone_code" :label="z.zone_name" :value="z.zone_code" />
          </el-select>
          <el-input
            v-model="filters.keyword"
            :placeholder="viewMode === 'SKU' ? '搜索 SKU、商品名或型号' : '搜索库位码或标签地址'"
            prefix-icon="Search"
            style="width: 235px"
            clearable
            @keyup.enter="loadBoard"
            @clear="loadBoard"
          />
        </div>
      </div>

      <div class="summary-bar">
        <span>
          筛选结果 <strong>{{ filteredRows.length }}</strong> {{ viewMode === 'SKU' ? '款' : '个库位' }}
          · 可售 <strong>{{ filteredSellableTotal }}</strong> 件
          · 实物 <strong>{{ filteredPhysicalTotal }}</strong> 件
        </span>
        <el-button link type="primary" size="small" @click="resetFilters">重置筛选</el-button>
      </div>

      <!-- 按商品视角 -->
      <el-table
        v-if="viewMode === 'SKU'"
        :data="filteredRows"
        class="clean-table"
        v-loading="loading"
        row-key="sku_code"
        @row-click="(r: any) => openSkuDetail(r)"
      >
        <el-table-column label="商品 / SKU" min-width="250">
          <template #default="{ row }">
            <div class="prod-name">
              <span>{{ row.cn_name }}</span>
              <span v-if="row.low_stock" class="inline-warn-tag">低库存</span>
            </div>
            <div class="prod-sub">
              <span class="mono">{{ row.sku_code }}</span>
              <span>· 实物 {{ row.total_physical_qty }} 件</span>
            </div>
          </template>
        </el-table-column>

        <el-table-column label="可售" width="95" align="right">
          <template #default="{ row }">
            <span class="num-cell" :class="row.in_warehouse_qty > 0 ? 'num-sellable' : 'num-zero'">
              {{ row.in_warehouse_qty }}
            </span>
          </template>
        </el-table-column>

        <el-table-column label="待出库" width="95" align="right">
          <template #default="{ row }">
            <span class="num-cell" :class="row.pending_outbound_qty > 0 ? '' : 'num-zero'">
              {{ row.pending_outbound_qty }}
            </span>
          </template>
        </el-table-column>

        <el-table-column label="盘点冻结" width="100" align="right">
          <template #default="{ row }">
            <span class="num-cell" :class="row.frozen_qty > 0 ? 'num-warn' : 'num-zero'">
              {{ row.frozen_qty }}
            </span>
          </template>
        </el-table-column>

        <el-table-column label="暂存 / 在途" width="105" align="right">
          <template #default="{ row }">
            <span class="num-cell" :class="row.in_transit_staging_qty > 0 ? '' : 'num-zero'">
              {{ row.in_transit_staging_qty }}
            </span>
          </template>
        </el-table-column>

        <el-table-column label="不良品" width="90" align="right">
          <template #default="{ row }">
            <span class="num-cell" :class="row.defective_qty > 0 ? 'num-warn' : 'num-zero'">
              {{ row.defective_qty }}
            </span>
          </template>
        </el-table-column>

        <el-table-column label="待销毁" width="90" align="right">
          <template #default="{ row }">
            <span class="num-cell" :class="row.scrap_pending_qty > 0 ? 'num-danger' : 'num-zero'">
              {{ row.scrap_pending_qty }}
            </span>
          </template>
        </el-table-column>

        <el-table-column label="操作" width="85" align="right">
          <template #default="{ row }">
            <el-button link type="primary" @click.stop="openSkuDetail(row)">详情</el-button>
          </template>
        </el-table-column>
      </el-table>

      <!-- 按库位视角 -->
      <el-table
        v-else
        :data="filteredRows"
        class="clean-table"
        v-loading="loading"
        row-key="location_code"
        @row-click="(r: any) => openLocDetail(r)"
      >
        <el-table-column label="库位 / 库区" min-width="230">
          <template #default="{ row }">
            <div class="prod-name">
              <span class="mono">{{ row.location_code }}</span>
              <span v-if="row.frozen" class="inline-warn-tag">盘点冻结</span>
            </div>
            <div class="prod-sub">
              <span>{{ row.zone_name }}</span>
              <span>· {{ row.total_physical_qty }}/{{ row.capacity }} 件 · {{ row.sku_count }}/{{ row.sku_limit }} SKU</span>
            </div>
          </template>
        </el-table-column>

        <el-table-column label="可售" width="90" align="right">
          <template #default="{ row }">
            <span class="num-cell" :class="row.in_warehouse_qty > 0 ? 'num-sellable' : 'num-zero'">{{ row.in_warehouse_qty }}</span>
          </template>
        </el-table-column>
        <el-table-column label="待出库" width="90" align="right">
          <template #default="{ row }">
            <span class="num-cell" :class="row.pending_outbound_qty > 0 ? '' : 'num-zero'">{{ row.pending_outbound_qty }}</span>
          </template>
        </el-table-column>
        <el-table-column label="盘点冻结" width="95" align="right">
          <template #default="{ row }">
            <span class="num-cell" :class="row.frozen_qty > 0 ? 'num-warn' : 'num-zero'">{{ row.frozen_qty }}</span>
          </template>
        </el-table-column>
        <el-table-column label="暂存 / 在途" width="100" align="right">
          <template #default="{ row }">
            <span class="num-cell" :class="row.in_transit_staging_qty > 0 ? '' : 'num-zero'">{{ row.in_transit_staging_qty }}</span>
          </template>
        </el-table-column>
        <el-table-column label="不良品" width="85" align="right">
          <template #default="{ row }">
            <span class="num-cell" :class="row.defective_qty > 0 ? 'num-warn' : 'num-zero'">{{ row.defective_qty }}</span>
          </template>
        </el-table-column>
        <el-table-column label="待销毁" width="85" align="right">
          <template #default="{ row }">
            <span class="num-cell" :class="row.scrap_pending_qty > 0 ? 'num-danger' : 'num-zero'">{{ row.scrap_pending_qty }}</span>
          </template>
        </el-table-column>
        <el-table-column label="操作" width="80" align="right">
          <template #default="{ row }">
            <el-button link type="primary" @click.stop="openLocDetail(row)">详情</el-button>
          </template>
        </el-table-column>
      </el-table>

      <div class="table-footnote">提示：点击任意商品或库位行可查看明细、冻结原因与变动流水；冻结与待出库数量均已从可售中剔除。</div>
    </div>

    <!-- 视角 3：手机型号 × 颜色库存矩阵（手机壳行业高频选品与补货神器） -->
    <div v-else class="panel-card" v-loading="loading">
      <div class="toolbar-row" style="margin-bottom: 16px">
        <div style="display: flex; align-items: center; gap: 10px; flex-wrap: wrap">
          <span style="font-size: 13px; color: #475569; font-weight: 600">按系列筛选：</span>
          <div class="filter-pills">
            <button class="filter-pill" :class="{ active: matrixSeries === '' }" @click="selectMatrixSeries('')">全部系列汇总</button>
            <button
              v-for="s in seriesOpts"
              :key="s.dict_code"
              class="filter-pill"
              :class="{ active: matrixSeries === s.dict_code }"
              @click="selectMatrixSeries(s.dict_code)"
            >
              {{ s.dict_label }}
            </button>
          </div>
        </div>
        <div class="matrix-legend">
          <span><i class="m-dot ok"></i>库存充足</span>
          <span><i class="m-dot low"></i>低于安全库存</span>
          <span><i class="m-dot empty"></i>已缺货</span>
          <span><i class="m-dot none"></i>未建款</span>
        </div>
      </div>

      <div class="matrix-scroll">
        <table class="matrix-table">
          <thead>
            <tr>
              <th class="col-model">手机型号 \ 颜色</th>
              <th v-for="c in matrixData.colors" :key="c.dict_code" class="col-color">
                {{ c.dict_label }}
                <div class="mono" style="font-size: 11px; color: #94a3b8; font-weight: 400">{{ c.dict_code }}</div>
              </th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in matrixData.rows" :key="row.model_code">
              <td class="col-model">
                <div style="font-weight: 700; color: #0f172a">{{ row.model_label }}</div>
                <div class="mono" style="font-size: 11px; color: #94a3b8">{{ row.model_code }}</div>
              </td>
              <td v-for="c in matrixData.colors" :key="c.dict_code" class="col-cell">
                <div
                  v-if="row.cells[c.dict_code]"
                  class="m-cell"
                  :class="`lv-${row.cells[c.dict_code].level}`"
                  @click="onMatrixCellClick(row.cells[c.dict_code])"
                >
                  <div class="m-cell-top">
                    <i class="m-dot" :class="row.cells[c.dict_code].level === 'HEALTHY' ? 'ok' : row.cells[c.dict_code].level === 'LOW' ? 'low' : 'empty'"></i>
                    <span class="m-qty">{{ row.cells[c.dict_code].in_warehouse_qty }}</span>
                  </div>
                  <div class="m-sub" v-if="row.cells[c.dict_code].pending_outbound_qty > 0 || row.cells[c.dict_code].frozen_qty > 0">
                    <span v-if="row.cells[c.dict_code].pending_outbound_qty > 0">待发 {{ row.cells[c.dict_code].pending_outbound_qty }}</span>
                    <span v-if="row.cells[c.dict_code].frozen_qty > 0" style="color: #b45309"> 冻 {{ row.cells[c.dict_code].frozen_qty }}</span>
                  </div>
                  <div class="m-sub" v-else>{{ row.cells[c.dict_code].skus.length }} 个 SKU</div>
                </div>
                <span v-else class="m-dash">—</span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <div class="table-footnote">点击任意有货/低库存单元格可直接跳转至该商品详情或发起采购入库补货。</div>
    </div>

    <!-- 右侧详情抽屉（支持 SKU 详情 & 库位详情，快捷入库/移库自动预填参数！） -->
    <el-drawer v-model="detailOpen" :title="detailTitle" size="580px">
      <template v-if="detailKind === 'SKU' && activeSku">
        <div class="drawer-head-box">
          <div>
            <div style="font-size: 16px; font-weight: 700; color: #0f172a">{{ activeSku.cn_name }}</div>
            <div class="mono" style="font-size: 12.5px; color: #64748b; margin-top: 3px">
              {{ activeSku.sku_code }} · 安全库存 {{ activeSku.safety_stock }} 件 · 成本 ¥{{ Number(activeSku.avg_cost || 0).toFixed(2) }}
            </div>
          </div>
          <div style="display: flex; gap: 8px">
            <el-button size="small" type="primary" @click="goQuickInbound(activeSku)">采购入库</el-button>
            <el-button size="small" plain @click="goQuickMove(activeSku)">发起移库</el-button>
          </div>
        </div>

        <el-alert
          v-if="activeSku.frozen_qty > 0"
          type="warning"
          :closable="false"
          show-icon
          style="margin-bottom: 14px"
          :title="`当前有 ${activeSku.frozen_qty} 件处于盘点冻结状态，已自动从可售库存中剔除`"
          description="完成对应盘点单审批后将自动解冻恢复可售。"
        />

        <div class="mini-stat-row">
          <div><span>可售</span><strong class="num-sellable">{{ activeSku.in_warehouse_qty }}</strong></div>
          <div><span>待出库</span><strong>{{ activeSku.pending_outbound_qty }}</strong></div>
          <div><span>盘点冻结</span><strong class="num-warn">{{ activeSku.frozen_qty }}</strong></div>
          <div><span>暂存/在途</span><strong>{{ activeSku.in_transit_staging_qty }}</strong></div>
          <div><span>不良/销毁</span><strong class="num-danger">{{ activeSku.defective_qty + activeSku.scrap_pending_qty }}</strong></div>
        </div>

        <div class="drawer-sec-title">库位分布明细</div>
        <el-table :data="activeSku.locations || []" class="clean-table" size="small" style="margin-bottom: 18px">
          <el-table-column label="库位" min-width="150">
            <template #default="{ row }">
              <div class="mono" style="font-weight: 600">{{ row.location_code }}</div>
              <div style="font-size: 11.5px; color: #64748b">
                {{ row.zone_name }}
                <span v-if="row.frozen" style="color: #b45309"> · 冻结({{ row.frozen_doc_no }})</span>
              </div>
            </template>
          </el-table-column>
          <el-table-column prop="in_warehouse_qty" label="可售" width="65" align="right" />
          <el-table-column prop="pending_outbound_qty" label="待出" width="65" align="right" />
          <el-table-column prop="frozen_qty" label="冻结" width="65" align="right" />
          <el-table-column prop="total_physical_qty" label="实物" width="65" align="right" />
        </el-table>

        <div class="drawer-sec-title">近期库存变动记录</div>
        <el-table :data="skuLogs" class="clean-table" size="small" max-height="260">
          <el-table-column prop="created_at" label="时间" width="142" />
          <el-table-column prop="doc_no" label="单据号" width="145" />
          <el-table-column label="变动" width="70" align="right">
            <template #default="{ row }">
              <span :class="row.qty_delta > 0 ? 'num-success' : row.qty_delta < 0 ? 'num-danger' : 'num-warn'">
                {{ row.qty_delta > 0 ? '+' + row.qty_delta : row.qty_delta }}
              </span>
            </template>
          </el-table-column>
          <el-table-column prop="remark" label="说明" show-overflow-tooltip />
        </el-table>
      </template>

      <template v-else-if="detailKind === 'LOC' && activeLoc">
        <div class="drawer-head-box">
          <div>
            <div class="mono" style="font-size: 16px; font-weight: 700">{{ activeLoc.location_code }}</div>
            <div style="font-size: 12.5px; color: #64748b; margin-top: 3px">
              {{ activeLoc.zone_name }} · 已放 {{ activeLoc.total_physical_qty }} / {{ activeLoc.capacity }} 件 · {{ activeLoc.sku_count }} / {{ activeLoc.sku_limit }} SKU
            </div>
          </div>
          <el-button v-if="activeLoc.frozen" size="small" type="warning" @click="router.push('/inventory/counts')">查看盘点单</el-button>
        </div>

        <el-table :data="activeLoc.skus || []" class="clean-table" size="small" empty-text="当前为空库位">
          <el-table-column label="商品 / SKU" min-width="180">
            <template #default="{ row }">
              <div style="font-weight: 600">{{ row.cn_name }}</div>
              <div class="mono" style="font-size: 11.5px; color: #64748b">{{ row.sku_code }}</div>
            </template>
          </el-table-column>
          <el-table-column prop="in_warehouse_qty" label="可售" width="65" align="right" />
          <el-table-column prop="pending_outbound_qty" label="待出" width="65" align="right" />
          <el-table-column prop="frozen_qty" label="冻结" width="65" align="right" />
          <el-table-column prop="total_physical_qty" label="实物" width="65" align="right" />
        </el-table>
      </template>
    </el-drawer>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import http from '../../api/http'

const route = useRoute()
const router = useRouter()

const loading = ref(false)
const viewMode = ref<'SKU' | 'LOCATION' | 'MATRIX'>('SKU')
const statusTab = ref('ALL')
const filters = reactive({ keyword: '', zoneCode: '' })
const summary = reactive<any>({
  in_warehouse_qty: 0,
  pending_outbound_qty: 0,
  frozen_qty: 0,
  in_transit_staging_qty: 0,
  defective_qty: 0,
  scrap_pending_qty: 0,
  total_physical_qty: 0
})
const items = ref<any[]>([])
const zones = ref<any[]>([])
const seriesOpts = ref<any[]>([])
const matrixSeries = ref('')
const matrixData = reactive<{ colors: any[]; rows: any[] }>({ colors: [], rows: [] })

const detailOpen = ref(false)
const detailKind = ref<'SKU' | 'LOC'>('SKU')
const activeSku = ref<any>(null)
const activeLoc = ref<any>(null)
const skuLogs = ref<any[]>([])

const detailTitle = computed(() =>
  detailKind.value === 'SKU' ? `商品库存明细 · ${activeSku.value?.sku_code || ''}` : `库位明细 · ${activeLoc.value?.location_code || ''}`
)

const statusPills = [
  { key: 'ALL', label: '全部' },
  { key: 'SELLABLE', label: '可售' },
  { key: 'PENDING_OUT', label: '待出库' },
  { key: 'FROZEN', label: '盘点冻结' },
  { key: 'TRANSIT', label: '暂存 / 在途' },
  { key: 'DEFECTIVE', label: '不良品' },
  { key: 'SCRAP', label: '待销毁' },
  { key: 'LOW', label: '低库存' }
]

const filteredRows = computed(() => {
  return items.value.filter((r) => {
    if (statusTab.value === 'SELLABLE') return r.in_warehouse_qty > 0
    if (statusTab.value === 'PENDING_OUT') return r.pending_outbound_qty > 0
    if (statusTab.value === 'FROZEN') return r.frozen_qty > 0
    if (statusTab.value === 'TRANSIT') return r.in_transit_staging_qty > 0
    if (statusTab.value === 'DEFECTIVE') return r.defective_qty > 0
    if (statusTab.value === 'SCRAP') return r.scrap_pending_qty > 0
    if (statusTab.value === 'LOW') return Boolean(r.low_stock)
    return true
  })
})

const filteredSellableTotal = computed(() => filteredRows.value.reduce((s, r) => s + Number(r.in_warehouse_qty || 0), 0))
const filteredPhysicalTotal = computed(() => filteredRows.value.reduce((s, r) => s + Number(r.total_physical_qty || 0), 0))

async function loadBoard() {
  loading.value = true
  try {
    const params: any = { view: viewMode.value }
    if (viewMode.value === 'MATRIX') {
      if (matrixSeries.value) params.seriesCode = matrixSeries.value
    } else {
      if (filters.keyword) params.keyword = filters.keyword
      if (viewMode.value === 'LOCATION' && filters.zoneCode) params.zoneCode = filters.zoneCode
    }
    const res: any = await http.get('/inventory/board', { params })
    Object.assign(summary, res.data.summary || {})
    if (viewMode.value === 'MATRIX') {
      matrixData.colors = res.data.matrix?.colors || []
      matrixData.rows = res.data.matrix?.rows || []
    } else {
      items.value = res.data.items || []
    }
  } finally {
    loading.value = false
  }
}

function switchView(mode: 'SKU' | 'LOCATION' | 'MATRIX') {
  if (viewMode.value === mode) return
  viewMode.value = mode
  loadBoard()
}

function selectMatrixSeries(code: string) {
  matrixSeries.value = code
  loadBoard()
}

function resetFilters() {
  statusTab.value = 'ALL'
  filters.keyword = ''
  filters.zoneCode = ''
  loadBoard()
}

async function openSkuDetail(row: any) {
  detailKind.value = 'SKU'
  activeSku.value = row
  detailOpen.value = true
  const res: any = await http.get('/inventory/logs', { params: { skuCode: row.sku_code, limit: 60 } })
  skuLogs.value = res.data || []
}

function openLocDetail(row: any) {
  detailKind.value = 'LOC'
  activeLoc.value = row
  detailOpen.value = true
}

function goQuickInbound(sku: any) {
  detailOpen.value = false
  const suggest = Math.max(20, Number(sku.safety_stock || 20) * 2 - Number(sku.in_warehouse_qty || 0))
  router.push(`/inbound?action=receive&docType=RK&sku=${encodeURIComponent(sku.sku_code)}&qty=${suggest}`)
}

function goQuickMove(sku: any) {
  detailOpen.value = false
  const srcLoc = (sku.locations || []).find((l: any) => l.sellable_flag === 1 && l.in_warehouse_qty > 0)?.location_code || ''
  router.push(`/inventory/moves?action=create&sku=${encodeURIComponent(sku.sku_code)}&from=${encodeURIComponent(srcLoc)}`)
}

function onMatrixCellClick(cell: any) {
  if (!cell?.skus?.length) return
  const firstSku = cell.skus[0]
  filters.keyword = firstSku.sku_code
  viewMode.value = 'SKU'
  statusTab.value = 'ALL'
  loadBoard()
}

function applyRouteQuery() {
  if (route.query.view && ['SKU', 'LOCATION', 'MATRIX'].includes(String(route.query.view).toUpperCase())) {
    viewMode.value = String(route.query.view).toUpperCase() as any
  }
  if (route.query.tab) {
    statusTab.value = String(route.query.tab)
  }
  if (route.query.keyword !== undefined) {
    filters.keyword = String(route.query.keyword || '')
  }
}

watch(() => route.query, () => {
  applyRouteQuery()
  loadBoard()
})

onMounted(async () => {
  applyRouteQuery()
  const [zRes, dRes]: any = await Promise.all([http.get('/zones'), http.get('/sku-dicts', { params: { dictType: 'SERIES' } })])
  zones.value = zRes.data || []
  seriesOpts.value = (dRes.data || []).filter((d: any) => d.enabled === 1)
  await loadBoard()
})
</script>

<style scoped>
.toolbar-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px;
  margin-bottom: 12px;
}

.search-right {
  display: flex;
  gap: 8px;
  align-items: center;
}

.summary-bar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-size: 13px;
  color: #64748b;
  padding: 6px 2px 12px;
  border-bottom: 1px solid #eef2f6;
  margin-bottom: 4px;
}

.summary-bar strong {
  color: #0f172a;
}

.prod-name {
  font-size: 14px;
  font-weight: 600;
  color: #0f172a;
  display: flex;
  align-items: center;
  gap: 6px;
}

.prod-sub {
  font-size: 12px;
  color: #64748b;
  margin-top: 2px;
  display: flex;
  gap: 6px;
}

.inline-warn-tag {
  font-size: 11px;
  font-weight: 600;
  color: #b45309;
  background: #fef3c7;
  padding: 1px 6px;
  border-radius: 4px;
}

.table-footnote {
  font-size: 12px;
  color: #94a3b8;
  margin-top: 12px;
}

/* 型号×颜色库存矩阵样式 */
.matrix-legend {
  display: flex;
  gap: 14px;
  font-size: 12px;
  color: #64748b;
}

.matrix-legend span {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.m-dot {
  display: inline-block;
  width: 8px;
  height: 8px;
  border-radius: 50%;
}

.m-dot.ok { background: #047857; }
.m-dot.low { background: #d97706; }
.m-dot.empty { background: #b42332; }
.m-dot.none { background: #cbd5e1; }

.matrix-scroll {
  overflow-x: auto;
}

.matrix-table {
  width: 100%;
  border-collapse: separate;
  border-spacing: 0;
  min-width: 640px;
}

.matrix-table th,
.matrix-table td {
  padding: 12px 10px;
  border-bottom: 1px solid #eef2f6;
  text-align: center;
}

.matrix-table thead th {
  background: #f8fafc;
  font-size: 13px;
  font-weight: 600;
  color: #334155;
}

.matrix-table .col-model {
  text-align: left;
  min-width: 145px;
}

.m-cell {
  border-radius: 10px;
  padding: 8px 10px;
  cursor: pointer;
  border: 1px solid #e2e8f0;
  transition: transform 150ms ease, border-color 150ms ease;
}

.m-cell:hover {
  transform: translateY(-1px);
  border-color: #2563eb;
}

.m-cell.lv-HEALTHY { background: #f8fafc; }
.m-cell.lv-LOW { background: #fffbeb; border-color: #fde68a; }
.m-cell.lv-EMPTY { background: #fef2f2; border-color: #fecaca; }

.m-cell-top {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
}

.m-qty {
  font-size: 17px;
  font-weight: 800;
  color: #0f172a;
  font-variant-numeric: tabular-nums;
}

.m-sub {
  font-size: 11px;
  color: #64748b;
  margin-top: 3px;
}

.m-dash {
  color: #cbd5e1;
  font-size: 14px;
}

.drawer-head-box {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  background: #f8fafc;
  border: 1px solid #e2e8f0;
  border-radius: 10px;
  padding: 14px;
  margin-bottom: 14px;
}

.mini-stat-row {
  display: grid;
  grid-template-columns: repeat(5, 1fr);
  gap: 8px;
  margin-bottom: 18px;
}

.mini-stat-row > div {
  background: #f8fafc;
  border-radius: 8px;
  padding: 10px;
  text-align: center;
}

.mini-stat-row span {
  display: block;
  font-size: 11.5px;
  color: #64748b;
}

.mini-stat-row strong {
  display: block;
  font-size: 18px;
  margin-top: 4px;
}

.drawer-sec-title {
  font-size: 13.5px;
  font-weight: 700;
  color: #0f172a;
  margin-bottom: 8px;
}
</style>
