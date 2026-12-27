<template>
  <div class="page-wrap">
    <div class="page-header">
      <div>
        <h2 class="page-title">SKU 主数据与表 3-1 编码字典（严格冻结规则）</h2>
        <div class="page-subtitle">
          表 3-1 规范：第1段 档口/系列 + 第2段 手机型号 + 第3段 颜色 (+ 可选第4段 图案/材质/版本)，统一 ASCII 连字符（如 XD-IF18-BLUE），禁止自由文本录入
        </div>
      </div>
      <div style="display: flex; gap: 8px">
        <el-button type="primary" @click="openCreateSku">按表 3-1 生成新 SKU</el-button>
        <el-button @click="openPrintBatch">批量打印条码标签</el-button>
      </div>
    </div>

    <el-tabs v-model="activeTab" class="panel-card">
      <el-tab-pane label="SKU 主数据列表（一物一码）" name="sku">
        <div style="display: flex; gap: 10px; flex-wrap: wrap; margin-bottom: 12px">
          <el-input v-model="search.keyword" placeholder="搜索 SKU 编码或中文品名" style="width: 240px" clearable @keyup.enter="loadSkus" />
          <el-select v-model="search.seriesCode" placeholder="全部系列" clearable style="width: 150px" @change="loadSkus">
            <el-option v-for="d in seriesList" :key="d.dict_code" :label="`${d.dict_code} · ${d.dict_label}`" :value="d.dict_code" />
          </el-select>
          <el-select v-model="search.modelCode" placeholder="全部机型" clearable style="width: 160px" @change="loadSkus">
            <el-option v-for="d in modelList" :key="d.dict_code" :label="`${d.dict_code} · ${d.dict_label}`" :value="d.dict_code" />
          </el-select>
          <el-select v-model="search.colorCode" placeholder="全部颜色" clearable style="width: 140px" @change="loadSkus">
            <el-option v-for="d in colorList" :key="d.dict_code" :label="`${d.dict_code} · ${d.dict_label}`" :value="d.dict_code" />
          </el-select>
          <el-button type="primary" plain @click="loadSkus">查询</el-button>
        </div>

        <el-table :data="skus" border stripe size="small" v-loading="loading">
          <el-table-column prop="sku_code" label="SKU 编码（ASCII）" width="180">
            <template #default="{ row }">
              <span class="mono" style="font-weight: 700; color: #1d4ed8">{{ row.sku_code }}</span>
            </template>
          </el-table-column>
          <el-table-column prop="cn_name" label="中文品名" min-width="200" />
          <el-table-column label="三段式 + 可选第4段" width="230">
            <template #default="{ row }">
              <el-tag size="small" effect="plain">{{ row.series_code }} {{ row.series_label }}</el-tag>
              <el-tag size="small" effect="plain" type="success" style="margin-left: 4px">{{ row.model_code }}</el-tag>
              <el-tag size="small" effect="plain" type="warning" style="margin-left: 4px">{{ row.color_code }}</el-tag>
              <el-tag v-if="row.optional_suffix" size="small" type="danger" style="margin-left: 4px">{{ row.optional_suffix }}</el-tag>
            </template>
          </el-table-column>
          <el-table-column prop="base_price" label="基础售价" width="95" align="right">
            <template #default="{ row }">¥{{ Number(row.base_price).toFixed(2) }}</template>
          </el-table-column>
          <el-table-column prop="avg_cost" label="移动加权成本" width="110" align="right">
            <template #default="{ row }">¥{{ Number(row.avg_cost).toFixed(2) }}</template>
          </el-table-column>
          <el-table-column prop="safety_stock" label="安全库存" width="85" align="center" />
          <el-table-column label="生命周期" width="115" align="center">
            <template #default="{ row }">
              <StatusBadge :status="row.status" />
              <div v-if="row.has_docs" style="font-size: 10px; color: #94a3b8; margin-top: 2px">有单据不可删改</div>
            </template>
          </el-table-column>
          <el-table-column label="操作" width="220" fixed="right">
            <template #default="{ row }">
              <el-button size="small" link type="primary" @click="printSingle(row)">打印条码</el-button>
              <el-button size="small" link type="primary" @click="openEditSku(row)">调价/安全库存</el-button>
              <el-button
                size="small"
                link
                :type="row.status === 'ACTIVE' ? 'warning' : 'success'"
                @click="toggleSkuStatus(row)"
              >
                {{ row.status === 'ACTIVE' ? '停用' : '启用' }}
              </el-button>
            </template>
          </el-table-column>
        </el-table>
      </el-tab-pane>

      <el-tab-pane label="表 3-1 段位字典维护（系列 / 机型 / 颜色）" name="dict">
        <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px">
          <el-radio-group v-model="dictFilter" size="small">
            <el-radio-button value="SERIES">第 1 段：档口/系列产品名</el-radio-button>
            <el-radio-button value="MODEL">第 2 段：手机型号</el-radio-button>
            <el-radio-button value="COLOR">第 3 段：颜色</el-radio-button>
          </el-radio-group>
          <el-button type="primary" size="small" @click="openAddDict">新增字典项</el-button>
        </div>

        <el-table :data="filteredDicts" border size="small">
          <el-table-column prop="dict_code" label="段位编码（全局唯一大写）" width="190">
            <template #default="{ row }"><span class="mono" style="font-weight: 700">{{ row.dict_code }}</span></template>
          </el-table-column>
          <el-table-column prop="dict_label" label="中文说明" />
          <el-table-column v-if="dictFilter === 'SERIES'" prop="stall_code" label="所属档口" width="180" />
          <el-table-column label="状态" width="120">
            <template #default="{ row }">
              <el-tag :type="row.enabled ? 'success' : 'info'" size="small">{{ row.enabled ? '启用中' : '已停用(不回收)' }}</el-tag>
            </template>
          </el-table-column>
          <el-table-column label="操作" width="110">
            <template #default="{ row }">
              <el-button size="small" link @click="toggleDict(row)">{{ row.enabled ? '停用' : '重新启用' }}</el-button>
            </template>
          </el-table-column>
        </el-table>
      </el-tab-pane>
    </el-tabs>

    <!-- 按表 3-1 生成新 SKU 弹窗 -->
    <el-dialog v-model="skuDialog" title="按表 3-1 字典组合生成唯一 SKU" width="560px">
      <el-alert
        type="info"
        :closable="false"
        title="表 3-1 唯一性保障：三段均从字典下拉选择，生成自动查重，落库统一 ASCII 连字符"
        style="margin-bottom: 14px"
      />
      <el-form :model="skuForm" label-width="115px">
        <el-form-item label="第 1 段 · 系列" required>
          <el-select v-model="skuForm.seriesCode" placeholder="选择系列简称" style="width: 100%">
            <el-option v-for="d in activeSeries" :key="d.dict_code" :label="`${d.dict_code} — ${d.dict_label}`" :value="d.dict_code" />
          </el-select>
        </el-form-item>
        <el-form-item label="第 2 段 · 机型" required>
          <el-select v-model="skuForm.modelCode" placeholder="选择手机型号" style="width: 100%">
            <el-option v-for="d in activeModels" :key="d.dict_code" :label="`${d.dict_code} — ${d.dict_label}`" :value="d.dict_code" />
          </el-select>
        </el-form-item>
        <el-form-item label="第 3 段 · 颜色" required>
          <el-select v-model="skuForm.colorCode" placeholder="选择颜色" style="width: 100%">
            <el-option v-for="d in activeColors" :key="d.dict_code" :label="`${d.dict_code} — ${d.dict_label}`" :value="d.dict_code" />
          </el-select>
        </el-form-item>
        <el-form-item label="可选第 4 段">
          <el-input v-model="skuForm.optionalSuffix" placeholder="仅需细分图案/材质/版本时填写，如 M01（默认留空保持三段式）" />
        </el-form-item>
        <el-form-item label="预览 SKU 码">
          <div class="preview-code mono">{{ previewSkuCode || '请选择前三段字典' }}</div>
        </el-form-item>
        <el-form-item label="中文品名">
          <el-input v-model="skuForm.cnName" placeholder="留空则按字典自动拼接中文品名" />
        </el-form-item>
        <el-form-item label="基础售价 (¥)">
          <el-input-number v-model="skuForm.basePrice" :min="0" :precision="2" :step="1" />
        </el-form-item>
        <el-form-item label="参考期初成本">
          <el-input-number v-model="skuForm.avgCost" :min="0" :precision="2" :step="0.5" />
        </el-form-item>
        <el-form-item label="安全库存阈值">
          <el-input-number v-model="skuForm.safetyStock" :min="0" :step="5" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="skuDialog = false">取消</el-button>
        <el-button type="primary" @click="submitCreateSku">查重并生成 SKU</el-button>
      </template>
    </el-dialog>

    <!-- 编辑 SKU 属性弹窗 -->
    <el-dialog v-model="editDialog" :title="`编辑 SKU 属性：${editForm.skuCode}（编码不可改）`" width="460px">
      <el-form :model="editForm" label-width="100px">
        <el-form-item label="中文品名">
          <el-input v-model="editForm.cnName" />
        </el-form-item>
        <el-form-item label="基础售价 (¥)">
          <el-input-number v-model="editForm.basePrice" :min="0" :precision="2" />
        </el-form-item>
        <el-form-item label="安全库存">
          <el-input-number v-model="editForm.safetyStock" :min="0" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="editDialog = false">取消</el-button>
        <el-button type="primary" @click="submitEditSku">保存</el-button>
      </template>
    </el-dialog>

    <!-- 新增字典弹窗 -->
    <el-dialog v-model="dictDialog" :title="`新增 ${dictFilter} 字典项`" width="460px">
      <el-form :model="dictForm" label-width="110px">
        <el-form-item label="编码 (大写)" required>
          <el-input v-model="dictForm.dictCode" placeholder="仅 ASCII 大写字母/数字，如 XD / IF18 / RED" />
        </el-form-item>
        <el-form-item label="中文名称" required>
          <el-input v-model="dictForm.dictLabel" placeholder="如 星盾壳 / 苹果18 / 中国红" />
        </el-form-item>
        <el-form-item v-if="dictFilter === 'SERIES'" label="所属档口">
          <el-input v-model="dictForm.stallCode" placeholder="如 D01-华强北档口" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="dictDialog = false">取消</el-button>
        <el-button type="primary" @click="submitAddDict">登记字典项</el-button>
      </template>
    </el-dialog>

    <!-- 真实条码/QR 标签打印预览弹窗 -->
    <el-dialog v-model="printDialog" title="SKU 条码标签打印预览（Code 128 + QR 码）" width="720px">
      <div class="print-area print-grid">
        <BarcodeLabel
          v-for="item in printItems"
          :key="item.sku_code"
          badge="SKU"
          :code="item.sku_code"
          :title="item.cn_name"
          :subtitle="`系列:${item.series_label || item.series_code} | 机型:${item.model_label || item.model_code} | 颜色:${item.color_label || item.color_code}`"
        />
      </div>
      <template #footer>
        <el-button @click="printDialog = false">关闭</el-button>
        <el-button type="primary" @click="doPrint">调用浏览器/热敏机打印</el-button>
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

const activeTab = ref('sku')
const loading = ref(false)
const skus = ref<any[]>([])
const dicts = ref<any[]>([])
const dictFilter = ref<'SERIES' | 'MODEL' | 'COLOR'>('SERIES')
const search = reactive({ keyword: '', seriesCode: '', modelCode: '', colorCode: '' })

const seriesList = computed(() => dicts.value.filter((d) => d.dict_type === 'SERIES'))
const modelList = computed(() => dicts.value.filter((d) => d.dict_type === 'MODEL'))
const colorList = computed(() => dicts.value.filter((d) => d.dict_type === 'COLOR'))
const activeSeries = computed(() => seriesList.value.filter((d) => d.enabled === 1))
const activeModels = computed(() => modelList.value.filter((d) => d.enabled === 1))
const activeColors = computed(() => colorList.value.filter((d) => d.enabled === 1))
const filteredDicts = computed(() => dicts.value.filter((d) => d.dict_type === dictFilter.value))

const skuDialog = ref(false)
const skuForm = reactive({ seriesCode: '', modelCode: '', colorCode: '', optionalSuffix: '', cnName: '', basePrice: 15, avgCost: 5, safetyStock: 25 })
const previewSkuCode = computed(() => {
  if (!skuForm.seriesCode || !skuForm.modelCode || !skuForm.colorCode) return ''
  const opt = skuForm.optionalSuffix.trim().toUpperCase()
  return opt ? `${skuForm.seriesCode}-${skuForm.modelCode}-${skuForm.colorCode}-${opt}` : `${skuForm.seriesCode}-${skuForm.modelCode}-${skuForm.colorCode}`
})

const editDialog = ref(false)
const editForm = reactive({ skuCode: '', cnName: '', basePrice: 0, safetyStock: 20 })

const dictDialog = ref(false)
const dictForm = reactive({ dictCode: '', dictLabel: '', stallCode: '' })

const printDialog = ref(false)
const printItems = ref<any[]>([])

async function loadAll() {
  loading.value = true
  try {
    const [dRes, sRes]: any = await Promise.all([http.get('/sku-dicts'), http.get('/skus', { params: search })])
    dicts.value = dRes.data || []
    skus.value = sRes.data || []
  } finally {
    loading.value = false
  }
}

async function loadSkus() {
  loading.value = true
  try {
    const res: any = await http.get('/skus', { params: search })
    skus.value = res.data || []
  } finally {
    loading.value = false
  }
}

function openCreateSku() {
  Object.assign(skuForm, { seriesCode: '', modelCode: '', colorCode: '', optionalSuffix: '', cnName: '', basePrice: 15, avgCost: 5, safetyStock: 25 })
  skuDialog.value = true
}

async function submitCreateSku() {
  const res: any = await http.post('/sku/generate', skuForm)
  ElMessage.success(res.message)
  skuDialog.value = false
  await loadAll()
}

function openEditSku(row: any) {
  Object.assign(editForm, { skuCode: row.sku_code, cnName: row.cn_name, basePrice: Number(row.base_price), safetyStock: Number(row.safety_stock) })
  editDialog.value = true
}

async function submitEditSku() {
  const res: any = await http.put(`/skus/${editForm.skuCode}`, editForm)
  ElMessage.success(res.message)
  editDialog.value = false
  await loadSkus()
}

async function toggleSkuStatus(row: any) {
  const next = row.status === 'ACTIVE' ? 'DISABLED' : 'ACTIVE'
  await http.put(`/skus/${row.sku_code}`, { status: next })
  ElMessage.success(next === 'DISABLED' ? '已停用 SKU（历史单据与账单仍保留可查）' : '已重新启用 SKU')
  await loadSkus()
}

function openAddDict() {
  Object.assign(dictForm, { dictCode: '', dictLabel: '', stallCode: '' })
  dictDialog.value = true
}

async function submitAddDict() {
  const res: any = await http.post('/sku-dicts', { dictType: dictFilter.value, ...dictForm })
  ElMessage.success(res.message)
  dictDialog.value = false
  await loadAll()
}

async function toggleDict(row: any) {
  const res: any = await http.patch(`/sku-dicts/${row.id}/toggle`)
  ElMessage.success(res.message)
  await loadAll()
}

function printSingle(row: any) {
  printItems.value = [row]
  printDialog.value = true
}

function openPrintBatch() {
  printItems.value = skus.value.filter((s) => s.status === 'ACTIVE').slice(0, 12)
  printDialog.value = true
}

function doPrint() {
  window.print()
}

onMounted(loadAll)
</script>

<style scoped>
.preview-code {
  font-size: 17px;
  font-weight: 800;
  color: #1d4ed8;
  background: #eff6ff;
  border: 1px solid #bfdbfe;
  padding: 6px 12px;
  border-radius: 6px;
}

.print-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  justify-content: flex-start;
}
</style>
