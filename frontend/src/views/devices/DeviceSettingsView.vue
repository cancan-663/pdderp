<template>
  <div class="page-wrap">
    <div class="page-header">
      <div>
        <h1 class="page-title">外设接入设置</h1>
        <div class="page-subtitle">管理条码打印机、无线 PDA 与声光电子标签控制器；设备停用或断网时自动切回电脑端作业，不中断出库流程</div>
      </div>
      <div style="display: flex; gap: 8px; flex-wrap: wrap">
        <el-button type="primary" @click="regDialog = true">+ 注册新外设</el-button>
        <el-button type="warning" plain @click="router.push('/devices/ptl')">打开 PTL 亮灯货架模拟</el-button>
        <el-button type="success" plain @click="router.push('/devices/pda')">打开 PDA 扫码模拟</el-button>
      </div>
    </div>

    <div class="panel-card" v-loading="loading">
      <el-table :data="devices" border size="small" row-key="device_code" default-expand-all>
        <el-table-column type="expand">
          <template #default="{ row }">
            <div style="padding: 8px 18px; background: #f8fafc">
              <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px">
                <span style="font-size: 12.5px">
                  <strong>连接参数：</strong><code class="mono">{{ JSON.stringify(row.conn_params) }}</code>
                  <span style="margin-left: 14px">工位/区域：{{ row.bound_workstation || '—' }}</span>
                </span>
                <el-button v-if="row.device_type === 'PTL_CTRL'" size="small" type="primary" plain @click="openBind(row)">
                  + 绑定库位与标签地址
                </el-button>
              </div>
              <el-table v-if="row.device_type === 'PTL_CTRL'" :data="row.bindings" size="small" border empty-text="尚未绑定拣货区库位标签">
                <el-table-column prop="location_code" label="绑定五段式库位" width="160" />
                <el-table-column prop="zone_name" label="库区" width="140" />
                <el-table-column prop="tag_address" label="电子标签唯一地址" width="160">
                  <template #default="s"><el-tag type="warning" class="mono" size="small">{{ s.row.tag_address }}</el-tag></template>
                </el-table-column>
                <el-table-column label="混放/容量" width="160">
                  <template #default="s">{{ s.row.sku_limit }} SKU / {{ s.row.capacity }} 件</template>
                </el-table-column>
                <el-table-column prop="updated_at" label="绑定时间" />
              </el-table>
            </div>
          </template>
        </el-table-column>
        <el-table-column prop="device_code" label="设备编码" width="145"><template #default="{ row }"><span class="mono" style="font-weight: 700">{{ row.device_code }}</span></template></el-table-column>
        <el-table-column prop="device_name" label="设备名称" min-width="200" />
        <el-table-column prop="device_type" label="类型" width="105" align="center">
          <template #default="{ row }">
            <el-tag size="small">{{ row.device_type === 'PTL_CTRL' ? '声光控制器' : row.device_type === 'PDA' ? '工业PDA' : '条码打印机' }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="protocol" label="通信协议" width="95" align="center" />
        <el-table-column label="连接状态" width="145" align="center">
          <template #default="{ row }"><StatusBadge :status="row.status" /></template>
        </el-table-column>
        <el-table-column label="业务启用" width="90" align="center">
          <template #default="{ row }">
            <el-tag :type="row.enabled ? 'success' : 'info'" effect="dark" size="small">{{ row.enabled ? '已启用' : '停用' }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="操作（需系统管理员权限）" width="320" fixed="right">
          <template #default="{ row }">
            <el-button size="small" type="primary" plain @click="testDevice(row.device_code)">1. 连通测试</el-button>
            <el-button
              size="small"
              :type="row.enabled ? 'warning' : 'success'"
              @click="toggleEnable(row)"
            >
              {{ row.enabled ? '停用(回退Web)' : '2. 启用上线' }}
            </el-button>
            <el-button
              v-if="row.enabled && row.status === 'ONLINE'"
              size="small"
              type="danger"
              plain
              @click="simulateOffline(row.device_code)"
            >
              模拟掉线演练
            </el-button>
          </template>
        </el-table-column>
      </el-table>
    </div>

    <!-- 注册新外设弹窗 -->
    <el-dialog v-model="regDialog" title="注册新线下外设（注册后默认未测试且停用）" width="500px">
      <el-form :model="regForm" label-width="105px">
        <el-form-item label="设备编码" required><el-input v-model="regForm.deviceCode" placeholder="如 PTL-CTRL-02 / PDA-02" /></el-form-item>
        <el-form-item label="设备名称" required><el-input v-model="regForm.deviceName" placeholder="如 B巷道声光标签控制器" /></el-form-item>
        <el-form-item label="设备类型" required>
          <el-select v-model="regForm.deviceType" style="width: 100%">
            <el-option value="PTL_CTRL" label="PTL_CTRL · 声光标签控制器" />
            <el-option value="PDA" label="PDA · 工业扫码终端" />
            <el-option value="PRINTER" label="PRINTER · 条码标签打印机" />
          </el-select>
        </el-form-item>
        <el-form-item label="厂商型号"><el-input v-model="regForm.vendorModel" placeholder="如 DPS-MQTT-24CH" /></el-form-item>
        <el-form-item label="通信协议">
          <el-select v-model="regForm.protocol" style="width: 100%">
            <el-option value="VIRTUAL" label="VIRTUAL（内置虚拟模拟器）" />
            <el-option value="MQTT" label="MQTT（开放推荐协议）" />
            <el-option value="TCP" label="TCP/IP Socket" />
            <el-option value="PROPRIETARY" label="厂商私有协议（接入层转换）" />
          </el-select>
        </el-form-item>
        <el-form-item label="绑定工位/区"><el-input v-model="regForm.boundWorkstation" /></el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="regDialog = false">取消</el-button>
        <el-button type="primary" @click="submitRegister">注册设备</el-button>
      </template>
    </el-dialog>

    <!-- 库位绑定弹窗 -->
    <el-dialog v-model="bindDialog" :title="`绑定声光标签库位映射：${bindForm.deviceCode}`" width="460px">
      <el-form :model="bindForm" label-width="110px">
        <el-form-item label="选择库位" required>
          <el-select v-model="bindForm.locationCode" filterable style="width: 100%">
            <el-option v-for="l in pickLocs" :key="l.location_code" :label="`${l.location_code} (${l.zone_name})`" :value="l.location_code" />
          </el-select>
        </el-form-item>
        <el-form-item label="电子标签地址" required>
          <el-input v-model="bindForm.tagAddress" placeholder="如 PTL-A01-07" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="bindDialog = false">取消</el-button>
        <el-button type="primary" @click="submitBind">保存绑定</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import http from '../../api/http'
import StatusBadge from '../../components/StatusBadge.vue'

const router = useRouter()
const loading = ref(false)
const devices = ref<any[]>([])
const locations = ref<any[]>([])
const pickLocs = computed(() => locations.value.filter((l) => l.sellable_flag === 1))

const regDialog = ref(false)
const regForm = reactive({ deviceCode: '', deviceName: '', deviceType: 'PTL_CTRL', vendorModel: 'DPS-Virtual', protocol: 'VIRTUAL', boundWorkstation: '' })

const bindDialog = ref(false)
const bindForm = reactive({ deviceCode: '', locationCode: '', tagAddress: '' })

async function loadAll() {
  loading.value = true
  try {
    const [dRes, lRes]: any = await Promise.all([http.get('/devices'), http.get('/locations')])
    devices.value = dRes.data || []
    locations.value = lRes.data || []
  } finally {
    loading.value = false
  }
}

async function submitRegister() {
  const res: any = await http.post('/device/register', regForm)
  ElMessage.success(res.message)
  regDialog.value = false
  await loadAll()
}

async function testDevice(deviceCode: string) {
  const res: any = await http.post('/device/test', { deviceCode })
  ElMessage.success(res.message)
  await loadAll()
}

async function toggleEnable(row: any) {
  const res: any = await http.post('/device/enable', { deviceCode: row.device_code, enabled: !row.enabled })
  ElMessage.success(res.message)
  await loadAll()
}

async function simulateOffline(deviceCode: string) {
  const res: any = await http.post(`/device/${deviceCode}/simulate-offline`)
  ElMessage.warning(res.message)
  await loadAll()
}

function openBind(row: any) {
  Object.assign(bindForm, { deviceCode: row.device_code, locationCode: '', tagAddress: '' })
  bindDialog.value = true
}

async function submitBind() {
  const res: any = await http.post(`/device/${bindForm.deviceCode}/bind-location`, bindForm)
  ElMessage.success(res.message)
  bindDialog.value = false
  await loadAll()
}

onMounted(loadAll)
</script>
