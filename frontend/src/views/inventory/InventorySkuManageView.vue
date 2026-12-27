<template>
  <div class="page-wrap">
    <div class="page-header">
      <div>
        <h1 class="page-title">SKU 管理</h1>
        <div class="page-subtitle">统一管理手机壳一物一码档案、安全库存阈值、实时可售与冻结库存、库位分布及条码标签</div>
      </div>
      <div style="display: flex; gap: 8px; flex-wrap: wrap">
        <el-button type="primary" @click="openCreateSku">新增 SKU</el-button>
        <el-button plain @click="dictDrawer = true">系列 / 机型 / 颜色字典</el-button>
        <el-button plain :disabled="selectedRows.length === 0" @click="openBatchSafety">
          批量设安全库存 ({{ selectedRows.length }})
        </el-button>
        <el-button plain @click="openPrintSelected">
          {{ selectedRows.length > 0 ? `打印已选条码 (${selectedRows.length})` : '批量打印条码' }}
        </el-button>
      </div>
    </div>

    <!-- SKU 库存健康度 KPI（点击可快捷筛选） -->
    <div class="kpi-grid">
      <div
        class="kpi-card clickable"
        :class="{ 'kpi-active': healthFilter === 'ALL' }"
        style="--accent: #2563eb"
        @click="healthFilter = 'ALL'"
      >
        <div class="kpi-label">SKU 总数（启用 / 停用）</div>
        <div class="kpi-value">{{ stats.total }}</div>
        <div class="kpi-hint">启用 {{ stats.active }} 款 · 停用 {{ stats.disabled }} 款</div>
      </div>
      <div
        class="kpi-card clickable"
        :class="{ 'kpi-active': healthFilter === 'LOW_STOCK' }"
        style="--accent: #ef4444"
        @click="healthFilter = healthFilter === 'LOW_STOCK' ? 'ALL' : 'LOW_STOCK'"
      >
        <div class="kpi-label">低于安全库存预警</div>
        <div class="kpi-value" style="color: #dc2626">{{ stats.lowStock }}</div>
        <div class="kpi-hint">在仓库存 &lt; 安全库存（需尽快补货）</div>
      </div>
      <div
        class="kpi-card clickable"
        :class="{ 'kpi-active': healthFilter === 'OUT_OF_STOCK' }"
        style="--accent: #64748b"
        @click="healthFilter = healthFilter === 'OUT_OF_STOCK' ? 'ALL' : 'OUT_OF_STOCK'"
      >
        <div class="kpi-label">零库存 / 缺货 SKU</div>
        <div class="kpi-value" style="color: #475569">{{ stats.zeroStock }}</div>
        <div class="kpi-hint">在仓可售量为 0 的启用商品</div>
      </div>
      <div
        class="kpi-card clickable"
        :class="{ 'kpi-active': healthFilter === 'PENDING_OUT' }"
        style="--accent: #f59e0b"
        @click="healthFilter = healthFilter === 'PENDING_OUT' ? 'ALL' : 'PENDING_OUT'"
      >
        <div class="kpi-label">存在待出库占用</div>
        <div class="kpi-value" style="color: #d97706">{{ stats.hasPendingOut }}</div>
        <div class="kpi-hint">已下单未出库（不计入在仓库存）</div>
      </div>
      <div
        class="kpi-card clickable"
        :class="{ 'kpi-active': healthFilter === 'ABNORMAL' }"
        style="--accent: #ec4899"
        @click="healthFilter = healthFilter === 'ABNORMAL' ? 'ALL' : 'ABNORMAL'"
      >
        <div class="kpi-label">含不良品 / 待销毁</div>
        <div class="kpi-value" style="color: #db2777">{{ stats.hasAbnormal }}</div>
        <div class="kpi-hint">待人工复检或报废留证处理</div>
      </div>
    </div>

    <div class="panel-card">
      <!-- 多维筛选栏 -->
      <div style="display: flex; gap: 10px; flex-wrap: wrap; align-items: center; margin-bottom: 12px">
        <el-input
          v-model="filters.keyword"
          placeholder="搜索 SKU 编码 / 中文品名"
          style="width: 230px"
          clearable
          @keyup.enter="loadAll"
        />
        <el-select v-model="filters.seriesCode" placeholder="全部系列" clearable style="width: 145px" @change="loadAll">
          <el-option v-for="d in seriesList" :key="d.dict_code" :label="`${d.dict_code} · ${d.dict_label}`" :value="d.dict_code" />
        </el-select>
        <el-select v-model="filters.modelCode" placeholder="全部机型" clearable style="width: 155px" @change="loadAll">
          <el-option v-for="d in modelList" :key="d.dict_code" :label="`${d.dict_code} · ${d.dict_label}`" :value="d.dict_code" />
        </el-select>
        <el-select v-model="filters.colorCode" placeholder="全部颜色" clearable style="width: 135px" @change="loadAll">
          <el-option v-for="d in colorList" :key="d.dict_code" :label="`${d.dict_code} · ${d.dict_label}`" :value="d.dict_code" />
        </el-select>
        <el-select v-model="filters.status" placeholder="全部状态" clearable style="width: 120px" @change="loadAll">
          <el-option value="ACTIVE" label="启用中" />
          <el-option value="DISABLED" label="已停用" />
        </el-select>
        <el-button type="primary" plain @click="loadAll">刷新</el-button>
        <el-tag v-if="healthFilter !== 'ALL'" type="warning" closable @close="healthFilter = 'ALL'">
          当前筛选：{{ healthFilterLabel }}
        </el-tag>
      </div>

      <!-- 核心 SKU × 库存多状态管理表 -->
      <el-table
        :data="displayRows"
        border
        stripe
        size="small"
        v-loading="loading"
        row-key="sku_code"
        @selection-change="onSelectionChange"
      >
        <el-table-column type="selection" width="42" align="center" />
        <el-table-column label="SKU 编码（表 3-1）" width="185" fixed="left">
          <template #default="{ row }">
            <div class="mono" style="font-weight: 800; color: #1d4ed8">{{ row.sku_code }}</div>
            <div style="display: flex; gap: 4px; flex-wrap: wrap; margin-top: 3px">
              <el-tag v-if="row.low_stock" size="small" type="danger" effect="plain">低库存</el-tag>
              <el-tag v-if="row.pdd_mapping_count > 0" size="small" type="warning" effect="plain">
                拼多多映射 {{ row.pdd_mapping_count }}
              </el-tag>
              <span v-if="row.has_docs" style="font-size: 10.5px; color: #94a3b8">有单据禁删</span>
            </div>
          </template>
        </el-table-column>

        <el-table-column label="商品名称与段位规格" min-width="225">
          <template #default="{ row }">
            <div style="font-weight: 600; color: #0f172a">{{ row.cn_name }}</div>
            <div style="margin-top: 3px; display: flex; gap: 4px; flex-wrap: wrap">
              <el-tag size="small" effect="plain">{{ row.series_code }} {{ row.series_label }}</el-tag>
              <el-tag size="small" effect="plain" type="success">{{ row.model_code }} {{ row.model_label }}</el-tag>
              <el-tag size="small" effect="plain" type="warning">{{ row.color_code }} {{ row.color_label }}</el-tag>
              <el-tag v-if="row.optional_suffix" size="small" type="danger">{{ row.optional_suffix }}</el-tag>
            </div>
          </template>
        </el-table-column>

        <el-table-column label="基础价 / 移动均价" width="135" align="right">
          <template #default="{ row }">
            <div>售 <strong style="color: #0f172a">¥{{ Number(row.base_price).toFixed(2) }}</strong></div>
            <div style="font-size: 11px; color: #64748b">本 ¥{{ Number(row.avg_cost).toFixed(2) }}</div>
          </template>
        </el-table-column>

        <el-table-column prop="safety_stock" label="安全库存" width="82" align="center" />

        <el-table-column label="可售" width="82" align="right">
          <template #default="{ row }">
            <span class="num-cell" :class="row.in_warehouse_qty > 0 ? 'num-sellable' : 'num-zero'">
              {{ row.in_warehouse_qty }}
            </span>
          </template>
        </el-table-column>

        <el-table-column label="待出库" width="76" align="right">
          <template #default="{ row }">
            <span class="num-cell" :class="row.pending_outbound_qty > 0 ? '' : 'num-zero'">
              {{ row.pending_outbound_qty }}
            </span>
          </template>
        </el-table-column>

        <el-table-column label="盘点冻结" width="84" align="right">
          <template #default="{ row }">
            <span class="num-cell" :class="row.frozen_qty > 0 ? 'num-warn' : 'num-zero'">
              {{ row.frozen_qty || 0 }}
            </span>
          </template>
        </el-table-column>

        <el-table-column label="在途/暂存" width="88" align="right">
          <template #default="{ row }">
            <span class="num-cell" :class="row.in_transit_staging_qty > 0 ? '' : 'num-zero'">
              {{ row.in_transit_staging_qty }}
            </span>
          </template>
        </el-table-column>

        <el-table-column label="不良 / 销毁" width="100" align="right">
          <template #default="{ row }">
            <span class="num-cell" :class="row.defective_qty + row.scrap_pending_qty > 0 ? 'num-danger' : 'num-zero'">
              {{ row.defective_qty }} / {{ row.scrap_pending_qty }}
            </span>
          </template>
        </el-table-column>

        <el-table-column label="库位数" width="76" align="center">
          <template #default="{ row }">{{ row.location_count }} 位</template>
        </el-table-column>

        <el-table-column label="状态" width="86" align="center">
          <template #default="{ row }"><StatusBadge :status="row.sku_status" /></template>
        </el-table-column>

        <el-table-column label="操作" width="265" fixed="right">
          <template #default="{ row }">
            <el-button size="small" link type="primary" @click="openDetail(row)">库位/流水</el-button>
            <el-button size="small" link type="primary" @click="openEditSku(row)">编辑</el-button>
            <el-button size="small" link @click="printSingle(row)">条码</el-button>
            <el-button
              size="small"
              link
              :type="row.sku_status === 'ACTIVE' ? 'warning' : 'success'"
              @click="toggleSkuStatus(row)"
            >
              {{ row.sku_status === 'ACTIVE' ? '停用' : '启用' }}
            </el-button>
            <el-button
              v-if="!row.has_docs"
              size="small"
              link
              type="danger"
              @click="deleteUnusedSku(row)"
            >
              删除
            </el-button>
          </template>
        </el-table-column>
      </el-table>
    </div>

    <!-- 弹窗 1：按表 3-1 新增唯一 SKU -->
    <el-dialog v-model="skuDialog" title="按表 3-1 规则生成唯一 SKU（三段式 + 可选第 4 段）" width="560px">
      <el-alert
        type="info"
        :closable="false"
        title="表 3-1 冻结规范：系列/机型/颜色均须从字典下拉选择，统一 ASCII 连字符，重复写入自动拒绝"
        style="margin-bottom: 14px"
      />
      <el-form :model="skuForm" label-width="115px">
        <el-form-item label="第 1 段 · 系列" required>
          <el-select v-model="skuForm.seriesCode" placeholder="选择档口/系列简称" style="width: 100%">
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
          <el-input v-model="skuForm.optionalSuffix" placeholder="仅同系列同机型同颜色需细分时追加，如 M01（留空保持三段式）" />
        </el-form-item>
        <el-form-item label="SKU 编码预览">
          <div class="preview-code mono">{{ previewSkuCode || '请先选择前三段字典' }}</div>
        </el-form-item>
        <el-form-item label="中文品名">
          <el-input v-model="skuForm.cnName" placeholder="留空按字典自动拼接" />
        </el-form-item>
        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 10px">
          <el-form-item label="基础售价 (¥)">
            <el-input-number v-model="skuForm.basePrice" :min="0" :precision="2" style="width: 100%" />
          </el-form-item>
          <el-form-item label="期初成本 (¥)">
            <el-input-number v-model="skuForm.avgCost" :min="0" :precision="2" style="width: 100%" />
          </el-form-item>
        </div>
        <el-form-item label="安全库存阈值">
          <el-input-number v-model="skuForm.safetyStock" :min="0" :step="5" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="skuDialog = false">取消</el-button>
        <el-button type="primary" @click="submitCreateSku">查重并创建 SKU</el-button>
      </template>
    </el-dialog>

    <!-- 弹窗 2：编辑单个 SKU 属性 -->
    <el-dialog v-model="editDialog" :title="`编辑 SKU 属性：${editForm.skuCode}（编码冻结不可修改）`" width="460px">
      <el-form :model="editForm" label-width="105px">
        <el-form-item label="中文品名"><el-input v-model="editForm.cnName" /></el-form-item>
        <el-form-item label="基础售价 (¥)"><el-input-number v-model="editForm.basePrice" :min="0" :precision="2" /></el-form-item>
        <el-form-item label="安全库存阈值"><el-input-number v-model="editForm.safetyStock" :min="0" :step="5" /></el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="editDialog = false">取消</el-button>
        <el-button type="primary" @click="submitEditSku">保存修改</el-button>
      </template>
    </el-dialog>

    <!-- 弹窗 3：批量设置安全库存 -->
    <el-dialog v-model="batchSafetyDialog" :title="`批量调整安全库存（已选 ${selectedRows.length} 个 SKU）`" width="430px">
      <el-form label-width="115px">
        <el-form-item label="统一安全库存">
          <el-input-number v-model="batchSafetyVal" :min="0" :step="5" />
        </el-form-item>
      </el-form>
      <div style="font-size: 12px; color: #64748b">
        涉及 SKU：<span class="mono">{{ selectedRows.map((x) => x.sku_code).join(', ') }}</span>
      </div>
      <template #footer>
        <el-button @click="batchSafetyDialog = false">取消</el-button>
        <el-button type="primary" @click="submitBatchSafety">确认批量更新</el-button>
      </template>
    </el-dialog>

    <!-- 抽屉 1：SKU 库位分布与台账变动流水 -->
    <el-drawer v-model="detailDrawer" :title="`SKU 详情 · ${detailSku?.sku_code || ''}`" size="62%">
      <template v-if="detailSku">
        <div class="detail-top">
          <div>
            <div style="font-size: 16px; font-weight: 800">{{ detailSku.cn_name }}</div>
            <div style="font-size: 12.5px; color: #64748b; margin-top: 3px">
              基础价 ¥{{ Number(detailSku.base_price).toFixed(2) }} · 移动加权成本 ¥{{ Number(detailSku.avg_cost).toFixed(2) }} · 安全库存 {{ detailSku.safety_stock }} 件
            </div>
          </div>
          <div style="display: flex; gap: 8px">
            <el-button size="small" type="primary" plain @click="goQuickInbound(detailSku)">采购入库</el-button>
            <el-button size="small" plain @click="goQuickMove(detailSku)">发起移库</el-button>
          </div>
        </div>

        <div class="kpi-grid" style="margin: 12px 0 16px">
          <div class="kpi-card" style="--accent: #10b981"><div class="kpi-label">在仓库存</div><div class="kpi-value" style="font-size: 20px; color: #059669">{{ detailSku.in_warehouse_qty }}</div></div>
          <div class="kpi-card" style="--accent: #f59e0b"><div class="kpi-label">待出库</div><div class="kpi-value" style="font-size: 20px; color: #d97706">{{ detailSku.pending_outbound_qty }}</div></div>
          <div class="kpi-card" style="--accent: #3b82f6"><div class="kpi-label">在途/暂存</div><div class="kpi-value" style="font-size: 20px; color: #2563eb">{{ detailSku.in_transit_staging_qty }}</div></div>
          <div class="kpi-card" style="--accent: #ec4899"><div class="kpi-label">不良品</div><div class="kpi-value" style="font-size: 20px; color: #db2777">{{ detailSku.defective_qty }}</div></div>
          <div class="kpi-card" style="--accent: #ef4444"><div class="kpi-label">待销毁</div><div class="kpi-value" style="font-size: 20px; color: #dc2626">{{ detailSku.scrap_pending_qty }}</div></div>
        </div>

        <div style="font-weight: 700; margin-bottom: 8px">库位存放分布（五段式库位）</div>
        <el-table :data="detailSku.locations || []" border size="small" empty-text="当前尚无在库实物，请先通过入库单上架" style="margin-bottom: 18px">
          <el-table-column prop="location_code" label="库位编码" width="150"><template #default="{ row }"><span class="mono" style="font-weight: 700">{{ row.location_code }}</span></template></el-table-column>
          <el-table-column prop="zone_name" label="所属库区" width="130" />
          <el-table-column label="在仓" width="75" align="center"><template #default="{ row }"><span class="stock-chip" :class="row.in_warehouse_qty ? 'chip-in' : 'chip-zero'">{{ row.in_warehouse_qty }}</span></template></el-table-column>
          <el-table-column label="待出库" width="75" align="center"><template #default="{ row }"><span class="stock-chip" :class="row.pending_outbound_qty ? 'chip-out' : 'chip-zero'">{{ row.pending_outbound_qty }}</span></template></el-table-column>
          <el-table-column label="暂存/在途" width="85" align="center"><template #default="{ row }"><span class="stock-chip" :class="row.in_transit_staging_qty ? 'chip-transit' : 'chip-zero'">{{ row.in_transit_staging_qty }}</span></template></el-table-column>
          <el-table-column label="不良" width="70" align="center"><template #default="{ row }"><span class="stock-chip" :class="row.defective_qty ? 'chip-defective' : 'chip-zero'">{{ row.defective_qty }}</span></template></el-table-column>
          <el-table-column label="待销毁" width="75" align="center"><template #default="{ row }"><span class="stock-chip" :class="row.scrap_pending_qty ? 'chip-scrap' : 'chip-zero'">{{ row.scrap_pending_qty }}</span></template></el-table-column>
          <el-table-column prop="total_physical_qty" label="实物合计" width="85" align="center" />
        </el-table>

        <div style="font-weight: 700; margin-bottom: 8px">最近台账变动追溯流水（动作即单据）</div>
        <el-table :data="detailLogs" border size="small" max-height="280">
          <el-table-column prop="created_at" label="时间" width="148" />
          <el-table-column prop="doc_no" label="单据号" width="150" />
          <el-table-column label="状态变化" width="155">
            <template #default="{ row }">{{ row.status_from || '—' }} → {{ row.status_to }}</template>
          </el-table-column>
          <el-table-column label="数量变动" width="82" align="center">
            <template #default="{ row }">
              <strong :style="{ color: row.qty_delta > 0 ? '#059669' : row.qty_delta < 0 ? '#dc2626' : '#d97706' }">
                {{ row.qty_delta > 0 ? '+' + row.qty_delta : row.qty_delta }}
              </strong>
            </template>
          </el-table-column>
          <el-table-column prop="operator" label="操作人" width="82" />
          <el-table-column prop="remark" label="说明" show-overflow-tooltip />
        </el-table>
      </template>
    </el-drawer>

    <!-- 抽屉 2：表 3-1 段位字典维护（系列 / 机型 / 颜色） -->
    <el-drawer v-model="dictDrawer" title="表 3-1 段位字典快捷维护（系列 / 机型 / 颜色）" size="50%">
      <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px; gap: 8px; flex-wrap: wrap">
        <el-radio-group v-model="dictType" size="small">
          <el-radio-button value="SERIES">第 1 段：系列</el-radio-button>
          <el-radio-button value="MODEL">第 2 段：机型</el-radio-button>
          <el-radio-button value="COLOR">第 3 段：颜色</el-radio-button>
        </el-radio-group>
      </div>

      <div style="display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 14px; background: #f8fafc; padding: 10px; border-radius: 8px; border: 1px solid #e2e8f0">
        <el-input v-model="newDict.dictCode" placeholder="大写编码如 IF19 / RED" size="small" style="width: 155px" />
        <el-input v-model="newDict.dictLabel" placeholder="中文说明如 苹果19 / 中国红" size="small" style="width: 175px" />
        <el-input v-if="dictType === 'SERIES'" v-model="newDict.stallCode" placeholder="档口(可选)" size="small" style="width: 130px" />
        <el-button type="primary" size="small" @click="submitAddDict">+ 登记字典</el-button>
      </div>

      <el-table :data="filteredDicts" border size="small">
        <el-table-column prop="dict_code" label="段位编码" width="130"><template #default="{ row }"><span class="mono" style="font-weight: 700">{{ row.dict_code }}</span></template></el-table-column>
        <el-table-column prop="dict_label" label="中文说明" />
        <el-table-column v-if="dictType === 'SERIES'" prop="stall_code" label="档口" width="140" />
        <el-table-column label="状态" width="105">
          <template #default="{ row }">
            <el-tag :type="row.enabled ? 'success' : 'info'" size="small">{{ row.enabled ? '启用' : '停用不回收' }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="操作" width="90">
          <template #default="{ row }">
            <el-button size="small" link @click="toggleDict(row)">{{ row.enabled ? '停用' : '启用' }}</el-button>
          </template>
        </el-table-column>
      </el-table>
    </el-drawer>

    <!-- 条码打印预览弹窗 -->
    <el-dialog v-model="printDialog" title="SKU 条码标签打印预览（Code 128 + QR 码）" width="720px">
      <div class="print-area" style="display: flex; flex-wrap: wrap; gap: 12px">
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
import { useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import http from '../../api/http'
import StatusBadge from '../../components/StatusBadge.vue'
import BarcodeLabel from '../../components/BarcodeLabel.vue'

const router = useRouter()
const loading = ref(false)
const items = ref<any[]>([])
const dicts = ref<any[]>([])
const selectedRows = ref<any[]>([])

const filters = reactive({ keyword: '', seriesCode: '', modelCode: '', colorCode: '', status: '' })
const healthFilter = ref<'ALL' | 'LOW_STOCK' | 'OUT_OF_STOCK' | 'PENDING_OUT' | 'ABNORMAL'>('ALL')

const seriesList = computed(() => dicts.value.filter((d) => d.dict_type === 'SERIES'))
const modelList = computed(() => dicts.value.filter((d) => d.dict_type === 'MODEL'))
const colorList = computed(() => dicts.value.filter((d) => d.dict_type === 'COLOR'))
const activeSeries = computed(() => seriesList.value.filter((d) => d.enabled === 1))
const activeModels = computed(() => modelList.value.filter((d) => d.enabled === 1))
const activeColors = computed(() => colorList.value.filter((d) => d.enabled === 1))

const stats = computed(() => {
  const all = items.value
  return {
    total: all.length,
    active: all.filter((x) => x.sku_status === 'ACTIVE').length,
    disabled: all.filter((x) => x.sku_status === 'DISABLED').length,
    lowStock: all.filter((x) => x.low_stock).length,
    zeroStock: all.filter((x) => x.sku_status === 'ACTIVE' && x.in_warehouse_qty === 0).length,
    hasPendingOut: all.filter((x) => x.pending_outbound_qty > 0).length,
    hasAbnormal: all.filter((x) => x.defective_qty > 0 || x.scrap_pending_qty > 0).length
  }
})

const healthFilterLabel = computed(() => {
  const map: Record<string, string> = {
    LOW_STOCK: '低于安全库存预警',
    OUT_OF_STOCK: '零库存缺货 SKU',
    PENDING_OUT: '存在待出库占用',
    ABNORMAL: '含不良品 / 待销毁'
  }
  return map[healthFilter.value] || ''
})

const displayRows = computed(() => {
  if (healthFilter.value === 'LOW_STOCK') return items.value.filter((x) => x.low_stock)
  if (healthFilter.value === 'OUT_OF_STOCK') return items.value.filter((x) => x.sku_status === 'ACTIVE' && x.in_warehouse_qty === 0)
  if (healthFilter.value === 'PENDING_OUT') return items.value.filter((x) => x.pending_outbound_qty > 0)
  if (healthFilter.value === 'ABNORMAL') return items.value.filter((x) => x.defective_qty > 0 || x.scrap_pending_qty > 0)
  return items.value
})

const skuDialog = ref(false)
const skuForm = reactive({ seriesCode: '', modelCode: '', colorCode: '', optionalSuffix: '', cnName: '', basePrice: 15, avgCost: 5, safetyStock: 25 })
const previewSkuCode = computed(() => {
  if (!skuForm.seriesCode || !skuForm.modelCode || !skuForm.colorCode) return ''
  const opt = skuForm.optionalSuffix.trim().toUpperCase()
  return opt ? `${skuForm.seriesCode}-${skuForm.modelCode}-${skuForm.colorCode}-${opt}` : `${skuForm.seriesCode}-${skuForm.modelCode}-${skuForm.colorCode}`
})

const editDialog = ref(false)
const editForm = reactive({ skuCode: '', cnName: '', basePrice: 0, safetyStock: 20 })

const batchSafetyDialog = ref(false)
const batchSafetyVal = ref(30)

const detailDrawer = ref(false)
const detailSku = ref<any>(null)
const detailLogs = ref<any[]>([])

const dictDrawer = ref(false)
const dictType = ref<'SERIES' | 'MODEL' | 'COLOR'>('SERIES')
const newDict = reactive({ dictCode: '', dictLabel: '', stallCode: '' })
const filteredDicts = computed(() => dicts.value.filter((d) => d.dict_type === dictType.value))

const printDialog = ref(false)
const printItems = ref<any[]>([])

async function loadAll() {
  loading.value = true
  try {
    const [dRes, bRes]: any = await Promise.all([
      http.get('/sku-dicts'),
      http.get('/inventory/board', { params: { view: 'SKU', ...filters } })
    ])
    dicts.value = dRes.data || []
    items.value = bRes.data?.items || []
  } finally {
    loading.value = false
  }
}

function onSelectionChange(rows: any[]) {
  selectedRows.value = rows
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
  await loadAll()
}

async function toggleSkuStatus(row: any) {
  const next = row.sku_status === 'ACTIVE' ? 'DISABLED' : 'ACTIVE'
  await http.put(`/skus/${row.sku_code}`, { status: next })
  ElMessage.success(next === 'DISABLED' ? '已停用 SKU（历史单据与账单仍保留）' : '已重新启用 SKU')
  await loadAll()
}

async function deleteUnusedSku(row: any) {
  await ElMessageBox.confirm(`确认删除尚未使用过的 SKU [${row.sku_code}] 吗？`, '删除确认', { type: 'warning' })
  const res: any = await http.delete(`/skus/${row.sku_code}`)
  ElMessage.success(res.message)
  await loadAll()
}

function openBatchSafety() {
  batchSafetyVal.value = 30
  batchSafetyDialog.value = true
}

async function submitBatchSafety() {
  const res: any = await http.post('/skus/batch-safety-stock', {
    skuCodes: selectedRows.value.map((x) => x.sku_code),
    safetyStock: batchSafetyVal.value
  })
  ElMessage.success(res.message)
  batchSafetyDialog.value = false
  await loadAll()
}

async function openDetail(row: any) {
  detailSku.value = row
  detailDrawer.value = true
  const res: any = await http.get('/inventory/logs', { params: { skuCode: row.sku_code, limit: 80 } })
  detailLogs.value = res.data || []
}

async function submitAddDict() {
  const res: any = await http.post('/sku-dicts', { dictType: dictType.value, ...newDict })
  ElMessage.success(res.message)
  Object.assign(newDict, { dictCode: '', dictLabel: '', stallCode: '' })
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

function openPrintSelected() {
  printItems.value = selectedRows.value.length > 0 ? selectedRows.value : displayRows.value.slice(0, 12)
  printDialog.value = true
}

function doPrint() {
  window.print()
}

function goQuickInbound(sku: any) {
  detailDrawer.value = false
  const suggest = Math.max(20, Number(sku.safety_stock || 20) * 2 - Number(sku.in_warehouse_qty || 0))
  router.push(`/inbound?action=receive&docType=RK&sku=${encodeURIComponent(sku.sku_code)}&qty=${suggest}`)
}

function goQuickMove(sku: any) {
  detailDrawer.value = false
  const srcLoc = (sku.locations || []).find((l: any) => l.sellable_flag === 1 && l.in_warehouse_qty > 0)?.location_code || ''
  router.push(`/inventory/moves?action=create&sku=${encodeURIComponent(sku.sku_code)}&from=${encodeURIComponent(srcLoc)}`)
}

onMounted(loadAll)
</script>

<style scoped>
.clickable {
  cursor: pointer;
  transition: all 0.15s;
}

.clickable:hover {
  border-color: #2563eb;
  transform: translateY(-1px);
}

.kpi-active {
  border-color: #2563eb;
  background: #eff6ff;
}

.preview-code {
  font-size: 17px;
  font-weight: 800;
  color: #1d4ed8;
  background: #eff6ff;
  border: 1px solid #bfdbfe;
  padding: 6px 12px;
  border-radius: 6px;
}

.detail-top {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  background: #f8fafc;
  border: 1px solid #e2e8f0;
  border-radius: 8px;
  padding: 12px 14px;
}
</style>
