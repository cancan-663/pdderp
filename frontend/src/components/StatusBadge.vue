<template>
  <el-tag :type="mapped.type" :effect="effect || 'light'" size="small">{{ mapped.label }}</el-tag>
</template>

<script setup lang="ts">
import { computed } from 'vue'

const props = defineProps<{
  status: string
  effect?: 'dark' | 'light' | 'plain'
}>()

const MAP: Record<string, { label: string; type: 'success' | 'warning' | 'danger' | 'info' | 'primary' }> = {
  DRAFT: { label: '草稿', type: 'info' },
  PENDING: { label: '待处理', type: 'warning' },
  PENDING_REVIEW: { label: '待审核', type: 'warning' },
  PENDING_APPROVAL: { label: '待主管审批', type: 'warning' },
  CONFIRMED: { label: '已确认', type: 'primary' },
  IN_PROGRESS: { label: '执行中', type: 'primary' },
  PARTIAL: { label: '部分完成', type: 'warning' },
  PICKING: { label: '拣货中', type: 'primary' },
  PACKING: { label: '待复核打包', type: 'warning' },
  SHIPPED: { label: '已出库', type: 'success' },
  APPROVED: { label: '已审批', type: 'primary' },
  TAKEN_OFF: { label: '已下架待双人复核', type: 'warning' },
  REVIEWED: { label: '已双人复核待销毁', type: 'danger' },
  COMPLETED: { label: '已完成', type: 'success' },
  REJECTED: { label: '已驳回', type: 'danger' },
  CANCELLED: { label: '已取消', type: 'info' },
  ACTIVE: { label: '启用中', type: 'success' },
  DISABLED: { label: '已停用', type: 'info' },
  UNTESTED: { label: '未测试', type: 'info' },
  TEST_PASSED: { label: '测试通过(未启用)', type: 'warning' },
  ONLINE: { label: '在线运行', type: 'success' },
  OFFLINE: { label: '已掉线(回退Web)', type: 'danger' },
  ERROR: { label: '连接异常', type: 'danger' },
  PASS: { label: '对账通过', type: 'success' },
  WARN: { label: '发现差异告警', type: 'danger' },
  AUDITED: { label: '已审核', type: 'success' }
}

const mapped = computed(() => MAP[props.status] || { label: props.status, type: 'info' })
</script>
