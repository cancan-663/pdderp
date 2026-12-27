<template>
  <div class="portal-content">
    <el-tabs v-model="activeTab" type="border-card">
      <!-- Tab 1: 商品选购与实时在仓库存下单 -->
      <el-tab-pane label="现货选购下单（实时在仓库存）" name="shop">
        <div class="portal-filter-bar">
          <el-select v-model="filter.seriesCode" placeholder="按系列筛选" clearable style="width: 150px" @change="loadCatalog">
            <el-option v-for="d in seriesOpts" :key="d.dict_code" :label="`${d.dict_label} (${d.dict_code})`" :value="d.dict_code" />
          </el-select>
          <el-select v-model="filter.modelCode" placeholder="按手机型号筛选" clearable style="width: 165px" @change="loadCatalog">
            <el-option v-for="d in modelOpts" :key="d.dict_code" :label="`${d.dict_label} (${d.dict_code})`" :value="d.dict_code" />
          </el-select>
          <el-select v-model="filter.colorCode" placeholder="按颜色筛选" clearable style="width: 135px" @change="loadCatalog">
            <el-option v-for="d in colorOpts" :key="d.dict_code" :label="`${d.dict_label} (${d.dict_code})`" :value="d.dict_code" />
          </el-select>
          <el-input v-model="filter.keyword" placeholder="搜索品名或编码" style="width: 190px" clearable @keyup.enter="loadCatalog" />
          <el-button type="primary" plain @click="loadCatalog">刷新实时库存</el-button>
        </div>

        <el-alert
          type="success"
          :closable="false"
          style="margin-bottom: 14px"
          :title="`当前客户：${customer?.customer_name || auth.user?.displayName}（等级：${customer?.level || 'VIP'}）· 系统已自动匹配您的专属协议价/等级价，下单后库存将立刻转为「待出库」为您锁货防超卖！`"
        />

        <div class="portal-grid">
          <div class="goods-list">
            <div v-for="item in catalog" :key="item.sku_code" class="goods-card">
              <div class="g-head">
                <span class="g-series">{{ item.series_label }}</span>
                <span class="mono g-sku">{{ item.sku_code }}</span>
              </div>
              <div class="g-name">{{ item.cn_name }}</div>
              <div class="g-tags">
                <el-tag size="small" effect="plain">{{ item.model_label }}</el-tag>
                <el-tag size="small" effect="plain" type="warning">{{ item.color_label }}</el-tag>
                <el-tag v-if="item.optional_suffix" size="small" type="danger">{{ item.optional_suffix }}</el-tag>
              </div>
              <div class="g-price-row">
                <div>
                  <span class="g-price">¥{{ Number(item.unit_price).toFixed(2) }}</span>
                  <span v-if="item.unit_price < item.base_price" class="g-old-price">¥{{ Number(item.base_price).toFixed(2) }}</span>
                  <el-tag v-if="item.price_source === 'CUSTOMER_PROTOCOL'" size="small" type="danger" style="margin-left: 4px">专属协议价</el-tag>
                  <el-tag v-else-if="item.price_source === 'CUSTOMER_LEVEL'" size="small" type="warning" style="margin-left: 4px">等级价</el-tag>
                </div>
                <span class="stock-chip" :class="item.available_qty > 0 ? 'chip-in' : 'chip-zero'">
                  在仓 {{ item.available_qty }} 件
                </span>
              </div>
              <div class="g-foot">
                <el-input-number v-model="item.buyQty" :min="1" :max="Math.max(1, item.available_qty)" size="small" style="width: 110px" />
                <el-button type="primary" size="small" :disabled="item.available_qty <= 0" @click="addToCart(item)">
                  {{ item.available_qty > 0 ? '加入采购单' : '暂无现货' }}
                </el-button>
              </div>
            </div>
          </div>

          <!-- 右侧购物车结算区 -->
          <div class="cart-box">
            <div class="cart-title">采购下单清单（{{ cart.length }} 款）</div>
            <div v-if="cart.length === 0" class="cart-empty">请在左侧选择手机壳加入采购单</div>
            <div v-else class="cart-items">
              <div v-for="(c, idx) in cart" :key="c.sku_code" class="cart-row">
                <div style="flex: 1; min-width: 0">
                  <div style="font-weight: 700; font-size: 13px">{{ c.cn_name }}</div>
                  <div style="font-size: 11.5px; color: #64748b">¥{{ Number(c.unit_price).toFixed(2) }} × {{ c.qty }} 件</div>
                </div>
                <div style="display: flex; align-items: center; gap: 6px">
                  <strong style="color: #dc2626">¥{{ (c.unit_price * c.qty).toFixed(2) }}</strong>
                  <el-button link type="danger" size="small" @click="cart.splice(idx, 1)">移除</el-button>
                </div>
              </div>
            </div>

            <el-divider />
            <el-form :model="checkoutForm" label-position="top" size="small">
              <el-form-item label="收货人 / 档口联系人"><el-input v-model="checkoutForm.receiverName" /></el-form-item>
              <el-form-item label="联系电话"><el-input v-model="checkoutForm.receiverPhone" /></el-form-item>
              <el-form-item label="收货地址 / 自提说明"><el-input v-model="checkoutForm.receiverAddress" placeholder="如：华强北赛格3楼自提 / 快递地址" /></el-form-item>
              <el-form-item label="订单备注"><el-input v-model="checkoutForm.remark" /></el-form-item>
            </el-form>

            <div class="cart-total">
              <span>合计 {{ cartTotalQty }} 件</span>
              <span class="total-money">¥{{ cartTotalAmount.toFixed(2) }}</span>
            </div>
            <el-button type="primary" size="large" style="width: 100%; margin-top: 10px" :disabled="cart.length === 0" :loading="submitting" @click="submitOrder">
              提交订单（同步仓库锁定待出库）
            </el-button>
          </div>
        </div>
      </el-tab-pane>

      <!-- Tab 2: 我的订单追踪 -->
      <el-tab-pane label="我的历史订单与状态追踪" name="orders">
        <div style="margin-bottom: 10px">
          <el-button size="small" @click="loadMyOrders">刷新订单状态</el-button>
        </div>
        <el-table :data="myOrders" border size="small">
          <el-table-column prop="order_no" label="订单号" width="165"><template #default="{ row }"><span class="mono" style="font-weight: 700">{{ row.order_no }}</span></template></el-table-column>
          <el-table-column label="商品明细" min-width="240">
            <template #default="{ row }">
              <div v-for="l in row.lines" :key="l.id" style="font-size: 12px">
                {{ l.series_label }} {{ l.model_label }} {{ l.color_label }} × <strong>{{ l.qty }}</strong>（¥{{ Number(l.price_snapshot).toFixed(2) }}）
              </div>
            </template>
          </el-table-column>
          <el-table-column prop="total_qty" label="总件数" width="80" align="center" />
          <el-table-column label="订单金额" width="105" align="right"><template #default="{ row }"><strong>¥{{ Number(row.total_amount).toFixed(2) }}</strong></template></el-table-column>
          <el-table-column label="当前状态" width="120" align="center"><template #default="{ row }"><StatusBadge :status="row.status" /></template></el-table-column>
          <el-table-column prop="created_at" label="下单时间" width="150" />
          <el-table-column label="操作" width="110">
            <template #default="{ row }">
              <el-button v-if="row.status === 'PENDING_REVIEW'" size="small" type="danger" plain @click="cancelMyOrder(row.order_no)">取消订单</el-button>
              <span v-else style="color: #94a3b8; font-size: 12px">—</span>
            </template>
          </el-table-column>
        </el-table>
      </el-tab-pane>
    </el-tabs>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { ElMessage } from 'element-plus'
import http from '../../api/http'
import { useAuthStore } from '../../stores/auth'
import StatusBadge from '../../components/StatusBadge.vue'

const auth = useAuthStore()
const activeTab = ref('shop')
const dicts = ref<any[]>([])
const customer = ref<any>(null)
const catalog = ref<any[]>([])
const cart = ref<any[]>([])
const myOrders = ref<any[]>([])
const submitting = ref(false)

const filter = reactive({ seriesCode: '', modelCode: '', colorCode: '', keyword: '' })
const checkoutForm = reactive({ receiverName: '', receiverPhone: '', receiverAddress: '华强北档口自提', remark: '' })

const seriesOpts = computed(() => dicts.value.filter((d) => d.dict_type === 'SERIES' && d.enabled === 1))
const modelOpts = computed(() => dicts.value.filter((d) => d.dict_type === 'MODEL' && d.enabled === 1))
const colorOpts = computed(() => dicts.value.filter((d) => d.dict_type === 'COLOR' && d.enabled === 1))
const cartTotalQty = computed(() => cart.value.reduce((s, x) => s + x.qty, 0))
const cartTotalAmount = computed(() => cart.value.reduce((s, x) => s + x.qty * x.unit_price, 0))

async function loadCatalog() {
  const res: any = await http.get('/stock/available', { params: filter })
  customer.value = res.data?.customer || null
  catalog.value = (res.data?.items || []).map((x: any) => ({ ...x, buyQty: Math.min(5, Math.max(1, x.available_qty)) }))
  if (customer.value && !checkoutForm.receiverName) {
    checkoutForm.receiverName = customer.value.customer_name
  }
}

async function loadMyOrders() {
  const res: any = await http.get('/orders')
  myOrders.value = res.data || []
}

function addToCart(item: any) {
  const existing = cart.value.find((c) => c.sku_code === item.sku_code)
  if (existing) {
    existing.qty = Math.min(item.available_qty, existing.qty + item.buyQty)
  } else {
    cart.value.push({ ...item, qty: item.buyQty })
  }
  ElMessage.success(`已加入采购单：${item.cn_name} × ${item.buyQty}`)
}

async function submitOrder() {
  submitting.value = true
  try {
    // 严格遵守安全约束：前端只传字典段位（系列/型号/颜色/可选第4段）与件数，不传价格与手工 SKU 码！
    const res: any = await http.post('/order/create', {
      receiverName: checkoutForm.receiverName,
      receiverPhone: checkoutForm.receiverPhone,
      receiverAddress: checkoutForm.receiverAddress,
      remark: checkoutForm.remark,
      items: cart.value.map((c) => ({
        seriesCode: c.series_code,
        modelCode: c.model_code,
        colorCode: c.color_code,
        optionalSuffix: c.optional_suffix,
        qty: c.qty
      }))
    })
    ElMessage.success(res.message)
    cart.value = []
    await Promise.all([loadCatalog(), loadMyOrders()])
    activeTab.value = 'orders'
  } finally {
    submitting.value = false
  }
}

async function cancelMyOrder(orderNo: string) {
  const res: any = await http.post(`/orders/${orderNo}/cancel`, { reason: '客户自助取消' })
  ElMessage.success(res.message)
  await Promise.all([loadCatalog(), loadMyOrders()])
}

onMounted(async () => {
  const dRes: any = await http.get('/sku-dicts')
  dicts.value = dRes.data || []
  await Promise.all([loadCatalog(), loadMyOrders()])
})
</script>

<style scoped>
.portal-filter-bar {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
  margin-bottom: 12px;
}

.portal-grid {
  display: grid;
  grid-template-columns: 1fr 330px;
  gap: 16px;
  align-items: start;
}

@media (max-width: 900px) {
  .portal-grid {
    grid-template-columns: 1fr;
  }
}

.goods-list {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(250px, 1fr));
  gap: 12px;
}

.goods-card {
  background: #ffffff;
  border: 1px solid #e2e8f0;
  border-radius: 10px;
  padding: 13px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.g-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.g-series {
  font-size: 11.5px;
  font-weight: 700;
  color: #2563eb;
  background: #eff6ff;
  padding: 2px 7px;
  border-radius: 4px;
}

.g-sku {
  font-size: 11.5px;
  color: #64748b;
}

.g-name {
  font-weight: 700;
  font-size: 14px;
  color: #0f172a;
}

.g-tags {
  display: flex;
  gap: 4px;
  flex-wrap: wrap;
}

.g-price-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.g-price {
  font-size: 19px;
  font-weight: 800;
  color: #dc2626;
}

.g-old-price {
  font-size: 12px;
  color: #94a3b8;
  text-decoration: line-through;
  margin-left: 5px;
}

.g-foot {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-top: 4px;
  padding-top: 8px;
  border-top: 1px dashed #e2e8f0;
}

.cart-box {
  background: #f8fafc;
  border: 1px solid #cbd5e1;
  border-radius: 10px;
  padding: 14px;
  position: sticky;
  top: 14px;
}

.cart-title {
  font-weight: 800;
  font-size: 15px;
  margin-bottom: 10px;
}

.cart-empty {
  color: #94a3b8;
  font-size: 13px;
  padding: 20px 0;
  text-align: center;
}

.cart-items {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.cart-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  background: #fff;
  padding: 8px 10px;
  border-radius: 6px;
  border: 1px solid #e2e8f0;
}

.cart-total {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  font-size: 14px;
}

.total-money {
  font-size: 22px;
  font-weight: 900;
  color: #dc2626;
}
</style>
