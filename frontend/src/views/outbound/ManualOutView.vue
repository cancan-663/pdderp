<template>
  <div class="page-wrap">
    <div class="page-header">
      <div>
        <h2 class="page-title">手动下架-出库（SC · 独立单据路径）</h2>
        <div class="page-subtitle">用于样品领用、售后补发、内部调拨等无订单出库，按用途区分出库账单科目；与「手动下架-销毁」彻底隔离防止科目混账</div>
      </div>
      <el-button type="primary" @click="openDialog">+ 新建手动下架-出库单 (SC)</el-button>
    </div>

    <div class="panel-card">
      <el-table :data="list" border stripe size="small" v-loading="loading">
        <el-table-column prop="task_no" label="手动出库单号 (SC)" width="165"><template #default="{ row }"><span class="mono" style="font-weight: 700">{{ row.task_no }}</span></template></el-table-column>
        <el-table-column prop="purpose" label="出库用途科目" width="130">
          <template #default="{ row }"><el-tag type="warning" size="small">{{ row.purpose }}</el-tag></template>
        </el-table-column>
        <el-table-column label="SKU / 库位" min-width="230">
          <template #default="{ row }">
            <span v-if="row.lines?.[0]" class="mono">{{ row.lines[0].sku_code }} @ {{ row.lines[0].location_code }}</span>
          </template>
        </el-table-column>
        <el-table-column prop="total_qty" label="数量" width="80" align="center" />
        <el-table-column prop="customer_name" label="领用方/对象" width="140" />
        <el-table-column prop="remark" label="备注说明" show-overflow-tooltip />
        <el-table-column prop="operator" label="操作人" width="90" />
        <el-table-column prop="created_at" label="出库时间" width="155" />
      </el-table>
    </div>

    <el-dialog v-model="dialog" title="执行手动下架-出库（SC）" width="520px">
      <el-form :model="form" label-width="105px">
        <el-form-item label="出库用途" required>
          <el-select v-model="form.purpose" style="width: 100%">
            <el-option value="样品领用" label="样品领用（直播/达人寄样）" />
            <el-option value="售后补发" label="售后补发（拼多多漏发补寄）" />
            <el-option value="内部调拨" label="内部调拨（档口展柜领用）" />
          </el-select>
        </el-form-item>
        <el-form-item label="选择 SKU" required>
          <el-select v-model="form.skuCode" filterable style="width: 100%" @change="onSkuChange">
            <el-option v-for="s in skuBoard" :key="s.sku_code" :label="`${s.sku_code}（在仓可出 ${s.in_warehouse_qty} 件）`" :value="s.sku_code" />
          </el-select>
        </el-form-item>
        <el-form-item label="下架库位" required>
          <el-select v-model="form.locationCode" style="width: 100%">
            <el-option
              v-for="l in availLocs"
              :key="l.location_code"
              :label="`${l.location_code} (${l.zone_name} · 可出 ${l.in_warehouse_qty} 件)`"
              :value="l.location_code"
            />
          </el-select>
        </el-form-item>
        <el-form-item label="下架数量" required><el-input-number v-model="form.qty" :min="1" /></el-form-item>
        <el-form-item label="领用人/对象"><el-input v-model="form.partnerName" placeholder="如：抖音达人寄样 / 档口展柜" /></el-form-item>
        <el-form-item label="原因备注"><el-input v-model="form.remark" type="textarea" :rows="2" /></el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="dialog = false">取消</el-button>
        <el-button type="primary" @click="submit">确认下架出库</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { ElMessage } from 'element-plus'
import http from '../../api/http'

const loading = ref(false)
const list = ref<any[]>([])
const skuBoard = ref<any[]>([])
const dialog = ref(false)
const form = reactive({ purpose: '样品领用', skuCode: '', locationCode: '', qty: 2, partnerName: '', remark: '' })

const availLocs = computed(() => {
  const s = skuBoard.value.find((x) => x.sku_code === form.skuCode)
  return (s?.locations || []).filter((l: any) => l.sellable_flag === 1 && l.in_warehouse_qty > 0)
})

async function loadAll() {
  loading.value = true
  try {
    const [tRes, bRes]: any = await Promise.all([
      http.get('/outbound/tasks', { params: { sourceType: 'MANUAL_OUT' } }),
      http.get('/inventory/board', { params: { view: 'SKU', onlyNonZero: true } })
    ])
    list.value = tRes.data || []
    skuBoard.value = bRes.data?.items || []
  } finally {
    loading.value = false
  }
}

function openDialog() {
  Object.assign(form, { purpose: '样品领用', skuCode: '', locationCode: '', qty: 2, partnerName: '', remark: '' })
  dialog.value = true
}

function onSkuChange() {
  form.locationCode = availLocs.value[0]?.location_code || ''
}

async function submit() {
  const res: any = await http.post('/outbound/manual-out', form)
  ElMessage.success(res.message)
  dialog.value = false
  await loadAll()
}

onMounted(loadAll)
</script>
