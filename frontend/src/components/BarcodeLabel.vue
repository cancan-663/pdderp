<template>
  <div class="label-card">
    <div class="label-header">
      <span class="label-badge">{{ badge }}</span>
      <span class="label-code mono">{{ code }}</span>
    </div>
    <div v-if="title" class="label-title">{{ title }}</div>
    <div v-if="subtitle" class="label-sub">{{ subtitle }}</div>
    <div class="codes-row">
      <svg ref="barcodeRef" class="barcode-svg"></svg>
      <canvas ref="qrRef" class="qr-canvas"></canvas>
    </div>
  </div>
</template>

<script setup lang="ts">
import { onMounted, ref, watch } from 'vue'
import JsBarcode from 'jsbarcode'
import QRCode from 'qrcode'

const props = defineProps<{
  code: string
  title?: string
  subtitle?: string
  badge?: string
}>()

const barcodeRef = ref<SVGSVGElement | null>(null)
const qrRef = ref<HTMLCanvasElement | null>(null)

function renderCodes() {
  if (barcodeRef.value && props.code) {
    try {
      JsBarcode(barcodeRef.value, props.code, {
        format: 'CODE128',
        width: 1.5,
        height: 44,
        displayValue: true,
        fontSize: 12,
        margin: 2
      })
    } catch {
      // ignore invalid chars
    }
  }
  if (qrRef.value && props.code) {
    QRCode.toCanvas(qrRef.value, props.code, { width: 64, margin: 1 })
  }
}

onMounted(renderCodes)
watch(() => props.code, renderCodes)
</script>

<style scoped>
.label-card {
  border: 1.5px dashed #475569;
  border-radius: 8px;
  padding: 10px 12px;
  background: #ffffff;
  width: 310px;
  page-break-inside: avoid;
}

.label-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 4px;
}

.label-badge {
  font-size: 11px;
  font-weight: 700;
  background: #0f172a;
  color: #fff;
  padding: 1px 6px;
  border-radius: 4px;
}

.label-code {
  font-size: 13px;
  font-weight: 800;
  color: #0f172a;
}

.label-title {
  font-size: 12.5px;
  font-weight: 600;
  color: #1e293b;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.label-sub {
  font-size: 11px;
  color: #64748b;
  margin-bottom: 6px;
}

.codes-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.barcode-svg {
  max-width: 215px;
}

.qr-canvas {
  flex-shrink: 0;
}
</style>
