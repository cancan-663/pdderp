<template>
  <div class="page-wrap">
    <div class="page-header">
      <div>
        <h2 class="page-title">客户档案、多级价格体系与拼多多 SKU 映射表</h2>
        <div class="page-subtitle">下单取价优先级：有效期内客户专属协议价 &gt; 客户等级价 &gt; SKU 基础价（快照落单，改价不影响历史单）</div>
      </div>
    </div>

    <el-tabs v-model="tab" class="panel-card">
      <el-tab-pane label="客户档案管理" name="customers">
        <div style="margin-bottom: 12px">
          <el-button type="primary" size="small" @click="custDialog = true">新增批发/门店客户</el-button>
        </div>
        <el-table :data="customers" border size="small">
          <el-table-column prop="customer_code" label="客户编码" width="130">
            <template #default="{ row }"><span class="mono" style="font-weight: 700">{{ row.customer_code }}</span></template>
          </el-table-column>
          <el-table-column prop="customer_name" label="客户名称" />
          <el-table-column prop="contact_name" label="联系人" width="110" />
          <el-table-column prop="phone" label="联系电话" width="130" />
          <el-table-column prop="level" label="价格等级" width="120">
            <template #default="{ row }">
              <el-tag :type="row.level === 'VIP' ? 'danger' : row.level === 'WHOLESALE' ? 'warning' : 'info'" size="small">
                {{ row.level }}
              </el-tag>
            </template>
          </el-table-column>
          <el-table-column label="状态" width="100">
            <template #default="{ row }"><StatusBadge :status="row.status" /></template>
          </el-table-column>
          <el-table-column label="操作" width="100">
            <template #default="{ row }">
              <el-button size="small" link @click="toggleCustomer(row)">{{ row.status === 'ACTIVE' ? '禁用' : '启用' }}</el-button>
            </template>
          </el-table-column>
        </el-table>
      </el-tab-pane>

      <el-tab-pane label="等级价 / 客户专属协议价" name="prices">
        <div style="margin-bottom: 12px">
          <el-button type="primary" size="small" @click="priceDialog = true">新增价格策略</el-button>
        </div>
        <el-table :data="priceRules" border size="small">
          <el-table-column label="策略类型" width="130">
            <template #default="{ row }">
              <el-tag :type="row.rule_type === 'CUSTOMER' ? 'danger' : 'warning'" size="small">
                {{ row.rule_type === 'CUSTOMER' ? '客户专属协议价' : '客户等级价' }}
              </el-tag>
            </template>
          </el-table-column>
          <el-table-column label="适用对象" width="180">
            <template #default="{ row }">
              {{ row.rule_type === 'CUSTOMER' ? `${row.customer_code} (${row.customer_name || ''})` : `等级：${row.customer_level}` }}
            </template>
          </el-table-column>
          <el-table-column prop="sku_code" label="SKU 编码" width="170" />
          <el-table-column prop="cn_name" label="商品名称" show-overflow-tooltip />
          <el-table-column label="协议单价" width="100" align="right">
            <template #default="{ row }"><strong style="color: #dc2626">¥{{ Number(row.price).toFixed(2) }}</strong></template>
          </el-table-column>
          <el-table-column label="有效期" width="190">
            <template #default="{ row }">{{ row.valid_from }} ~ {{ row.valid_to }}</template>
          </el-table-column>
          <el-table-column label="操作" width="90">
            <template #default="{ row }">
              <el-button size="small" link type="danger" @click="deletePrice(row.id)">删除</el-button>
            </template>
          </el-table-column>
        </el-table>
      </el-tab-pane>

      <el-tab-pane label="拼多多规格/商家编码 → 表 3-1 SKU 映射" name="pdd">
        <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px">
          <span style="font-size: 12.5px; color: #64748b">
            拼多多表格导入时，若商家编码未直接等于表 3-1 码，系统自动查本映射表；在导入弹窗勾选「记住映射」也会自动沉淀到此表。
          </span>
          <el-button type="primary" size="small" @click="mapDialog = true">新增映射关系</el-button>
        </div>
        <el-table :data="pddMappings" border size="small">
          <el-table-column prop="pdd_key" label="拼多多商家编码 / 规格键" width="210">
            <template #default="{ row }"><span class="mono" style="font-weight: 700">{{ row.pdd_key }}</span></template>
          </el-table-column>
          <el-table-column prop="pdd_goods_name" label="拼多多商品名称" show-overflow-tooltip />
          <el-table-column prop="pdd_spec_text" label="拼多多规格说明" width="170" />
          <el-table-column prop="sku_code" label="映射系统 SKU (表 3-1)" width="170">
            <template #default="{ row }"><el-tag type="success" class="mono">{{ row.sku_code }}</el-tag></template>
          </el-table-column>
          <el-table-column prop="cn_name" label="系统商品品名" show-overflow-tooltip />
          <el-table-column label="操作" width="80">
            <template #default="{ row }">
              <el-button size="small" link type="danger" @click="deleteMap(row.id)">删除</el-button>
            </template>
          </el-table-column>
        </el-table>
      </el-tab-pane>
    </el-tabs>

    <!-- 弹窗：新增客户 -->
    <el-dialog v-model="custDialog" title="新增客户档案" width="460px">
      <el-form :model="custForm" label-width="95px">
        <el-form-item label="客户编码" required><el-input v-model="custForm.customerCode" placeholder="如 C0004" /></el-form-item>
        <el-form-item label="客户名称" required><el-input v-model="custForm.customerName" /></el-form-item>
        <el-form-item label="联系人"><el-input v-model="custForm.contactName" /></el-form-item>
        <el-form-item label="联系电话"><el-input v-model="custForm.phone" /></el-form-item>
        <el-form-item label="客户等级">
          <el-select v-model="custForm.level" style="width: 100%">
            <el-option value="STANDARD" label="STANDARD（标准价）" />
            <el-option value="VIP" label="VIP（VIP等级价）" />
            <el-option value="WHOLESALE" label="WHOLESALE（大宗批发价）" />
          </el-select>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="custDialog = false">取消</el-button>
        <el-button type="primary" @click="submitCust">保存</el-button>
      </template>
    </el-dialog>

    <!-- 弹窗：新增价格策略 -->
    <el-dialog v-model="priceDialog" title="新增等级价 / 客户专属协议价" width="480px">
      <el-form :model="priceForm" label-width="110px">
        <el-form-item label="价格类型">
          <el-radio-group v-model="priceForm.ruleType">
            <el-radio value="CUSTOMER">客户专属协议价</el-radio>
            <el-radio value="LEVEL">客户等级价</el-radio>
          </el-radio-group>
        </el-form-item>
        <el-form-item v-if="priceForm.ruleType === 'CUSTOMER'" label="选择客户" required>
          <el-select v-model="priceForm.customerCode" style="width: 100%">
            <el-option v-for="c in customers" :key="c.customer_code" :label="`${c.customer_code} · ${c.customer_name}`" :value="c.customer_code" />
          </el-select>
        </el-form-item>
        <el-form-item v-else label="客户等级" required>
          <el-select v-model="priceForm.customerLevel" style="width: 100%">
            <el-option value="VIP" label="VIP" />
            <el-option value="WHOLESALE" label="WHOLESALE" />
            <el-option value="STANDARD" label="STANDARD" />
          </el-select>
        </el-form-item>
        <el-form-item label="适用 SKU" required>
          <el-select v-model="priceForm.skuCode" filterable style="width: 100%">
            <el-option v-for="s in skus" :key="s.sku_code" :label="`${s.sku_code} · ${s.cn_name}`" :value="s.sku_code" />
          </el-select>
        </el-form-item>
        <el-form-item label="约定单价 (¥)" required>
          <el-input-number v-model="priceForm.price" :min="0.1" :precision="2" />
        </el-form-item>
        <el-form-item label="有效起止日">
          <div style="display: flex; gap: 8px; width: 100%">
            <el-input v-model="priceForm.validFrom" placeholder="2026-01-01" />
            <el-input v-model="priceForm.validTo" placeholder="2027-12-31" />
          </div>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="priceDialog = false">取消</el-button>
        <el-button type="primary" @click="submitPrice">生效保存</el-button>
      </template>
    </el-dialog>

    <!-- 弹窗：新增拼多多 SKU 映射 -->
    <el-dialog v-model="mapDialog" title="维护拼多多 → 表 3-1 SKU 映射" width="480px">
      <el-form :model="mapForm" label-width="120px">
        <el-form-item label="拼多多编码/规格" required><el-input v-model="mapForm.pddKey" placeholder="拼多多后台的商家编码或规格文本" /></el-form-item>
        <el-form-item label="拼多多商品名"><el-input v-model="mapForm.pddGoodsName" /></el-form-item>
        <el-form-item label="目标系统 SKU" required>
          <el-select v-model="mapForm.skuCode" filterable style="width: 100%">
            <el-option v-for="s in skus" :key="s.sku_code" :label="`${s.sku_code} · ${s.cn_name}`" :value="s.sku_code" />
          </el-select>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="mapDialog = false">取消</el-button>
        <el-button type="primary" @click="submitMap">保存映射</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue'
import { ElMessage } from 'element-plus'
import http from '../../api/http'
import StatusBadge from '../../components/StatusBadge.vue'

const tab = ref('customers')
const customers = ref<any[]>([])
const priceRules = ref<any[]>([])
const pddMappings = ref<any[]>([])
const skus = ref<any[]>([])

const custDialog = ref(false)
const custForm = reactive({ customerCode: '', customerName: '', contactName: '', phone: '', level: 'STANDARD' })

const priceDialog = ref(false)
const priceForm = reactive({ ruleType: 'CUSTOMER', customerCode: 'C0001', customerLevel: 'VIP', skuCode: '', price: 12, validFrom: '2026-01-01', validTo: '2027-12-31' })

const mapDialog = ref(false)
const mapForm = reactive({ pddKey: '', pddGoodsName: '', pddSpecText: '', skuCode: '' })

async function loadAll() {
  const [cRes, pRes, mRes, sRes]: any = await Promise.all([
    http.get('/customers'),
    http.get('/price-rules'),
    http.get('/pdd-mappings'),
    http.get('/skus')
  ])
  customers.value = cRes.data || []
  priceRules.value = pRes.data || []
  pddMappings.value = mRes.data || []
  skus.value = sRes.data || []
}

async function submitCust() {
  const res: any = await http.post('/customers', custForm)
  ElMessage.success(res.message)
  custDialog.value = false
  await loadAll()
}

async function toggleCustomer(row: any) {
  const res: any = await http.patch(`/customers/${row.customer_code}/toggle`)
  ElMessage.success(res.message)
  await loadAll()
}

async function submitPrice() {
  const res: any = await http.post('/price-rules', priceForm)
  ElMessage.success(res.message)
  priceDialog.value = false
  await loadAll()
}

async function deletePrice(id: number) {
  await http.delete(`/price-rules/${id}`)
  ElMessage.success('已删除价格规则')
  await loadAll()
}

async function submitMap() {
  const res: any = await http.post('/pdd-mappings', mapForm)
  ElMessage.success(res.message)
  mapDialog.value = false
  await loadAll()
}

async function deleteMap(id: number) {
  await http.delete(`/pdd-mappings/${id}`)
  ElMessage.success('已删除映射')
  await loadAll()
}

onMounted(loadAll)
</script>
