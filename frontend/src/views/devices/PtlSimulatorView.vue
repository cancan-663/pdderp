<template>
  <div class="page-wrap">
    <div class="page-header">
      <div>
        <h2 class="page-title">声光标签（DPS / PTL）电子货架亮灯模拟器</h2>
        <div class="page-subtitle">
          模拟高频拣货区（A 巷道）电子标签实景：控制器启用后自动点亮目标库位、数码管显示应拣件数、触发蜂鸣提示，按下确认键回传 <code>/api/ptl/confirm</code> 熄灯推进
        </div>
      </div>
      <div style="display: flex; gap: 8px; align-items: center">
        <el-switch v-model="soundEnabled" active-text="开启蜂鸣音" inactive-text="静音" />
        <el-button type="primary" plain @click="router.push('/devices/settings')">外设设置(启停控制器)</el-button>
        <el-button @click="loadBoard">刷新货架状态</el-button>
      </div>
    </div>

    <el-alert
      v-if="!hasOnlineController"
      type="warning"
      show-icon
      :closable="false"
      title="当前声光标签控制器处于「停用/未上线」状态（符合软件先行规范）！"
      description="请先前往「外设接入设置」对 PTL-CTRL-01 点击「1. 连通测试」→「2. 启用上线」，即可立刻自动点亮待拣货出库单对应的货架库位！"
    />

    <!-- 电子货架实景面板 -->
    <div class="rack-board">
      <div
        v-for="slot in slots"
        :key="slot.location_code"
        class="ptl-slot"
        :class="{
          'is-lit': slot.activeCommand && slot.activeCommand.status === 'SENT',
          'is-alarm': slot.activeCommand && slot.activeCommand.status === 'ALARM'
        }"
      >
        <div class="slot-head">
          <div>
            <div class="slot-loc mono">{{ slot.location_code }}</div>
            <div class="slot-tag mono">{{ slot.tag_address || '未绑标签' }}</div>
          </div>
          <div class="led-lamp" :class="lampClass(slot)"></div>
        </div>

        <div class="slot-stock">货位存放：{{ slot.stock_summary || '空库位' }}</div>

        <!-- 7段数码管电子标签模块 -->
        <div class="ptl-module">
          <div class="digital-display mono">
            <span v-if="slot.activeCommand" class="digit-on">{{ String(slot.activeCommand.quantity).padStart(3, '0') }}</span>
            <span v-else class="digit-off">---</span>
          </div>

          <div class="ptl-info" v-if="slot.activeCommand">
            <div class="mono" style="font-size: 12px; font-weight: 700; color: #fef08a">{{ slot.activeCommand.sku_code }}</div>
            <div style="font-size: 11px; color: #cbd5e1">任务：{{ slot.activeCommand.task_no }}</div>
          </div>
          <div class="ptl-info" v-else>
            <div style="font-size: 12px; color: #64748b">待命熄灯中</div>
          </div>

          <div class="ptl-btns">
            <button
              class="confirm-key"
              :disabled="!slot.activeCommand"
              @click="confirmLight(slot.activeCommand)"
            >
              确认拍灭
            </button>
            <button
              class="alarm-key"
              :disabled="!slot.activeCommand"
              @click="triggerAlarm(slot.activeCommand)"
            >
              异常报警
            </button>
          </div>
        </div>
      </div>
    </div>

    <!-- 标准指令报文日志（对齐文档 5.3 节 JSON 协议） -->
    <div class="panel-card">
      <div style="font-weight: 700; margin-bottom: 10px">声光标签指令下发与回传协议日志（msgId 幂等）</div>
      <el-table :data="recentLogs" border size="small" max-height="300">
        <el-table-column prop="msg_id" label="指令号 (msgId)" width="160" />
        <el-table-column prop="task_no" label="出库任务" width="150" />
        <el-table-column prop="tag_address" label="标签地址" width="115" />
        <el-table-column prop="sku_code" label="SKU" width="155" />
        <el-table-column prop="quantity" label="亮灯数" width="75" align="center" />
        <el-table-column label="状态" width="120" align="center">
          <template #default="{ row }">
            <el-tag :type="row.status === 'CONFIRMED' ? 'success' : row.status === 'SENT' ? 'warning' : row.status === 'ALARM' ? 'danger' : 'info'" size="small">
              {{ row.status }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="payload" label="JSON 指令报文" show-overflow-tooltip>
          <template #default="{ row }"><code class="mono" style="font-size: 11px">{{ row.payload }}</code></template>
        </el-table-column>
      </el-table>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import http from '../../api/http'

const router = useRouter()
const controllers = ref<any[]>([])
const slots = ref<any[]>([])
const recentLogs = ref<any[]>([])
const soundEnabled = ref(true)

const hasOnlineController = computed(() => controllers.value.some((c) => c.enabled === 1 && c.status === 'ONLINE'))

function playBeep(type: 'short' | 'confirm' | 'alarm') {
  if (!soundEnabled.value) return
  try {
    const ctx = new (window.AudioContext || (window as any).webkitAudioContext)()
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    osc.connect(gain)
    gain.connect(ctx.destination)
    osc.type = type === 'alarm' ? 'sawtooth' : 'sine'
    osc.frequency.value = type === 'alarm' ? 420 : type === 'confirm' ? 1046 : 780
    gain.gain.value = 0.08
    osc.start()
    osc.stop(ctx.currentTime + (type === 'alarm' ? 0.35 : 0.12))
  } catch {
    // ignore browser audio restriction
  }
}

function lampClass(slot: any) {
  if (!slot.activeCommand) return 'lamp-off'
  return slot.activeCommand.status === 'ALARM' ? 'lamp-red' : 'lamp-green'
}

async function loadBoard() {
  const res: any = await http.get('/ptl/board')
  controllers.value = res.data?.controllers || []
  slots.value = res.data?.slots || []
  recentLogs.value = res.data?.recentLogs || []
  if ((res.data?.activeCommands || []).length > 0) {
    playBeep('short')
  }
}

async function confirmLight(cmd: any) {
  if (!cmd) return
  playBeep('confirm')
  const res: any = await http.post('/ptl/confirm', { msgId: cmd.msg_id, alarm: false })
  ElMessage.success(res.message)
  await loadBoard()
}

async function triggerAlarm(cmd: any) {
  if (!cmd) return
  playBeep('alarm')
  const res: any = await http.post('/ptl/confirm', { msgId: cmd.msg_id, alarm: true, alarmReason: '库位实物数量与亮灯件数不符' })
  ElMessage.error(res.message)
  await loadBoard()
}

onMounted(loadBoard)
</script>

<style scoped>
.rack-board {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));
  gap: 14px;
}

.ptl-slot {
  background: #ffffff;
  border: 2px solid #cbd5e1;
  border-radius: 12px;
  padding: 14px;
  transition: all 0.2s;
}

.ptl-slot.is-lit {
  border-color: #10b981;
  box-shadow: 0 0 0 3px rgba(16, 185, 129, 0.2), 0 8px 24px rgba(16, 185, 129, 0.18);
  background: #f0fdf4;
}

.ptl-slot.is-alarm {
  border-color: #ef4444;
  box-shadow: 0 0 0 3px rgba(239, 68, 68, 0.25);
  background: #fef2f2;
}

.slot-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.slot-loc {
  font-weight: 800;
  font-size: 16px;
  color: #0f172a;
}

.slot-tag {
  font-size: 11.5px;
  color: #64748b;
}

.led-lamp {
  width: 22px;
  height: 22px;
  border-radius: 50%;
  border: 2px solid #94a3b8;
}

.lamp-off {
  background: #e2e8f0;
}

.lamp-green {
  background: #10b981;
  border-color: #059669;
  box-shadow: 0 0 14px #10b981;
  animation: pulseLed 1s infinite alternate;
}

.lamp-red {
  background: #ef4444;
  border-color: #b91c1c;
  box-shadow: 0 0 16px #ef4444;
  animation: pulseLed 0.4s infinite alternate;
}

@keyframes pulseLed {
  from { opacity: 0.65; transform: scale(0.95); }
  to { opacity: 1; transform: scale(1.1); }
}

.slot-stock {
  font-size: 12px;
  color: #475569;
  margin: 8px 0 10px;
}

.ptl-module {
  background: #0f172a;
  border-radius: 10px;
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.digital-display {
  background: #020617;
  border: 1px solid #334155;
  border-radius: 6px;
  padding: 6px 12px;
  text-align: center;
  font-size: 32px;
  font-weight: 900;
  letter-spacing: 6px;
}

.digit-on {
  color: #4ade80;
  text-shadow: 0 0 10px rgba(74, 222, 128, 0.7);
}

.digit-off {
  color: #334155;
}

.ptl-btns {
  display: grid;
  grid-template-columns: 1.5fr 1fr;
  gap: 8px;
}

.confirm-key {
  background: #10b981;
  color: #fff;
  border: none;
  border-radius: 6px;
  padding: 8px;
  font-weight: 700;
  cursor: pointer;
}

.confirm-key:disabled {
  background: #334155;
  color: #64748b;
  cursor: not-allowed;
}

.alarm-key {
  background: #ef4444;
  color: #fff;
  border: none;
  border-radius: 6px;
  padding: 8px;
  font-weight: 700;
  cursor: pointer;
}

.alarm-key:disabled {
  background: #1e293b;
  color: #475569;
  cursor: not-allowed;
}
</style>
