<template>
  <div class="page-wrap">
    <div class="page-header">
      <div>
        <h1 class="page-title">库位移库</h1>
        <div class="page-subtitle">在存储区与拣货区之间调整货位，系统自动校验目标库位容量与混放限制</div>
      </div>
      <el-button type="primary" @click="openCreate()">发起移库</el-button>
    </div>

    <div class="panel-card">
      <el-table :data="moves" border stripe size="small" v-loading="loading">
        <el-table-column prop="doc_no" label="移库单号" width="165"><template #default="{ row }"><span class="mono" style="font-weight: 700">{{ row.doc_no }}</span></template></el-table-column>
        <el-table-column prop="sku_code" label="SKU 编码" width="165" />
        <el-table-column prop="cn_name" label="品名" show-overflow-tooltip />
        <el-table-column prop="from_location" label="源库位" width="140" />
        <el-table-column prop="to_location" label="目标库位" width="140" />
        <el-table-column prop="qty" label="数量" width="80" align="center" />
        <el-table-column label="状态" width="115" align="center"><template #default="{ row }"><StatusBadge :status="row.status" /></template></el-table-column>
        <el-table-column prop="operator" label="操作人" width="90" />
        <el-table-column prop="created_at" label="创建时间" width="155" />
        <el-table-column label="操作" width="140">
          <template #default="{ row }">
            <el-button v-if="row.status === 'IN_PROGRESS'" type="success" size="small" @click="confirmMove(row.doc_no)">确认已到库位</el-button>
            <span v-else style="color: #94a3b8; font-size: 12px">已落位</span>
          </template>
        </el-table-column>
      </el-table>
    </div>

    <el-dialog v-model="dialog" title="发起库位移库（YK）" width="520px">
      <el-form :model="form" label-width="110px">
        <el-form-item label="选择 SKU" required>
          <el-select v-model="form.skuCode" filterable style="width: 100%" @change="onSkuChange">
            <el-option v-for="s in skuBoard" :key="s.sku_code" :label="`${s.sku_code}（在仓 ${s.in_warehouse_qty} 件）`" :value="s.sku_code" />
          </el-select>
        </el-form-item>
        <el-form-item label="源库位" required>
          <el-select v-model="form.fromLocation" style="width: 100%">
            <el-option
              v-for="l in sourceLocs"
              :key="l.location_code"
              :label="`${l.location_code} (${l.zone_name} · 可移 ${l.in_warehouse_qty} 件)`"
              :value="l.location_code"
            />
          </el-select>
        </el-form-item>
        <el-form-item label="目标库位" required>
          <el-select v-model="form.toLocation" filterable style="width: 100%">
            <el-option
              v-for="l in sellableLocs"
              :key="l.location_code"
              :label="`${l.location_code} (${l.zone_name} · 上限${l.sku_limit}SKU · 余${l.capacity - l.used_qty}件)`"
              :value="l.location_code"
            />
          </el-select>
        </el-form-item>
        <el-form-item label="移库数量" required>
          <el-input-number v-model="form.qty" :min="1" />
        </el-form-item>
        <el-form-item label="移库方式">
          <el-radio-group v-model="form.instantConfirm">
            <el-radio :value="false">两步移库（进入移库在途，待到达确认）</el-radio>
            <el-radio :value="true">一步移库（同事务立即落位）</el-radio>
          </el-radio-group>
        </el-form-item>
        <el-form-item label="备注"><el-input v-model="form.remark" placeholder="如：存储区向高频拣货区补货" /></el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="dialog = false">取消</el-button>
        <el-button type="primary" @click="submitMove">提交移库单</el-button>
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
const moves = ref<any[]>([])
const skuBoard = ref<any[]>([])
const locations = ref<any[]>([])
const dialog = ref(false)
const form = reactive({ skuCode: '', fromLocation: '', toLocation: '', qty: 10, instantConfirm: false, remark: '' })

const sourceLocs = computed(() => {
  const s = skuBoard.value.find((x) => x.sku_code === form.skuCode)
  return (s?.locations || []).filter((l: any) => l.sellable_flag === 1 && l.in_warehouse_qty > 0)
})
const sellableLocs = computed(() => locations.value.filter((l) => l.sellable_flag === 1 && l.status === 'ACTIVE' && !l.frozen))

async function loadAll() {
  loading.value = true
  try {
    const [mRes, bRes, lRes]: any = await Promise.all([
      http.get('/inventory/moves'),
      http.get('/inventory/board', { params: { view: 'SKU', onlyNonZero: true } }),
      http.get('/locations')
    ])
    moves.value = mRes.data || []
    skuBoard.value = bRes.data?.items || []
    locations.value = lRes.data || []
  } finally {
    loading.value = false
  }
}

function openCreate(prefillSku?: string, prefillFrom?: string) {
  Object.assign(form, {
    skuCode: prefillSku || '',
    fromLocation: prefillFrom || '',
    toLocation: '',
    qty: 10,
    instantConfirm: false,
    remark: ''
  })
  if (prefillSku && !prefillFrom) {
    onSkuChange()
  }
  dialog.value = true
}

function onSkuChange() {
  form.fromLocation = sourceLocs.value[0]?.location_code || ''
}

async function submitMove() {
  const res: any = await http.post('/inventory/moves', form)
  ElMessage.success(res.message)
  dialog.value = false
  await loadAll()
}

async function confirmMove(docNo: string) {
  const res: any = await http.post(`/inventory/moves/${docNo}/confirm`)
  ElMessage.success(res.message)
  await loadAll()
}

onMounted(async () => {
  await loadAll()
  if (route.query.action === 'create') {
    openCreate(route.query.sku ? String(route.query.sku) : undefined, route.query.from ? String(route.query.from) : undefined)
  }
})
</script>
