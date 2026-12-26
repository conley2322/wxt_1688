<script setup>
// box1 趋势图样式预览：与 1688 列表卡片图表一致的示例数据与配色
import { ref, computed } from 'vue'

const props = defineProps({
  variant: { type: String, default: 'dual' }, // dual=双柱样式 | line=柱+时长线
})

const DATA = [
  ['11-26', 3, 0, 0], ['11-27', 5, 0, 0], ['11-28', 2, 1, 48], ['11-29', 6, 0, 0], ['11-30', 4, 0, 0],
  ['12-01', 8, 2, 135], ['12-02', 5, 0, 0], ['12-03', 3, 1, 32], ['12-04', 7, 0, 0], ['12-05', 4, 0, 0],
  ['12-06', 6, 3, 272], ['12-07', 9, 0, 0], ['12-08', 4, 1, 65], ['12-09', 2, 0, 0], ['12-10', 5, 2, 118],
  ['12-11', 7, 0, 0], ['12-12', 3, 0, 0], ['12-13', 6, 1, 54], ['12-14', 8, 0, 0], ['12-15', 4, 2, 95],
  ['12-16', 7, 0, 0], ['12-17', 5, 1, 40], ['12-18', 9, 0, 0], ['12-19', 6, 3, 210], ['12-20', 4, 0, 0],
  ['12-21', 8, 1, 76], ['12-22', 5, 2, 168], ['12-23', 7, 0, 0], ['12-24', 6, 1, 58], ['12-25', 9, 2, 242],
]

const W = 360
const H = 196
const left = 26
const right = 40
const top = 12
const topH = 70
const gap = 12
const botTop = top + topH + gap
const botH = 72
const axisY = botTop + botH
const plotW = W - left - right
const maxAppear = Math.max(...DATA.map(d => d[1]), 1)
const maxView = Math.max(...DATA.map(d => d[2]), 1)
const maxDwell = Math.max(...DATA.map(d => d[3]), 1)
const colW = plotW / (DATA.length - 1)

function fmtDwell(s) {
  if (!s) return '—'
  const m = Math.floor(s / 60)
  const r = s % 60
  return m > 0 ? `${m}分${String(r).padStart(2, '0')}秒` : `${r}秒`
}
function fmtDwellShort(s) {
  if (!s) return '0'
  const m = Math.floor(s / 60)
  const r = s % 60
  return m > 0 ? `${m}′${String(r).padStart(2, '0')}″` : `${r}″`
}
const xAt = i => left + (i / (DATA.length - 1)) * plotW
const yAppear = v => top + topH - (v / maxAppear) * topH
const yView = v => botTop + botH - (v / maxView) * botH
const yDwell = v => botTop + botH - (v / maxDwell) * botH

function smoothPath(pts) {
  if (!pts.length) return ''
  let d = `M${pts[0][0].toFixed(1)},${pts[0][1].toFixed(1)}`
  for (let i = 1; i < pts.length; i++) {
    const p0 = pts[i - 1]
    const p1 = pts[i]
    const mx = (p0[0] + p1[0]) / 2
    d += ` C${mx.toFixed(1)},${p0[1].toFixed(1)} ${mx.toFixed(1)},${p1[1].toFixed(1)} ${p1[0].toFixed(1)},${p1[1].toFixed(1)}`
  }
  return d
}

const appearPts = computed(() => DATA.map((d, i) => [xAt(i), yAppear(d[1])]))
const lineD = computed(() => smoothPath(appearPts.value))
const areaD = computed(() => `${lineD.value} L${xAt(DATA.length - 1).toFixed(1)},${(top + topH).toFixed(1)} L${left},${(top + topH).toFixed(1)} Z`)
const gridLines = computed(() => {
  const out = []
  ;[0, 0.5, 1].forEach(f => {
    const y1 = top + topH * f
    const y2 = botTop + botH * f
    out.push({ y1, y2 })
  })
  return out
})
const xLabels = computed(() => {
  const idxs = [0, 6, 12, 18, 24, 29]
  return idxs.map(i => {
    const anchor = i === 0 ? 'start' : (i === DATA.length - 1 ? 'end' : 'middle')
    return { x: xAt(i), anchor, text: DATA[i][0] }
  })
})
const dualMarks = computed(() => {
  const out = []
  DATA.forEach((d, i) => {
    if (!d[2] && !d[3]) return
    const cx = xAt(i)
    if (d[2]) {
      const h = (d[2] / maxView) * botH
      out.push({ x: cx - 4, y: axisY - h, w: 3, h, fill: 'var(--view)' })
    }
    if (d[3]) {
      const h = (d[3] / maxDwell) * botH
      out.push({ x: cx + 1, y: axisY - h, w: 3, h, fill: 'var(--dwell)' })
    }
  })
  return out
})
const viewBars = computed(() => DATA.map((d, i) => {
  if (!d[2]) return null
  const h = (d[2] / maxView) * botH
  return { x: xAt(i) - 2.5, y: axisY - h, w: 5, h }
}).filter(Boolean))
const dwellPts = computed(() => DATA.map((d, i) => [xAt(i), yDwell(d[3])]))
const dwellLineD = computed(() => smoothPath(dwellPts.value))
const dwellDots = computed(() => DATA.map((d, i) => d[3] ? { cx: xAt(i), cy: yDwell(d[3]) } : null).filter(Boolean))

const hoverIdx = ref(-1)
const hoverData = computed(() => hoverIdx.value >= 0 ? DATA[hoverIdx.value] : null)
const guideX = computed(() => hoverIdx.value >= 0 ? xAt(hoverIdx.value) : 0)
const tooltipStyle = computed(() => {
  if (hoverIdx.value < 0) return {}
  const pct = Math.min(84, Math.max(16, (xAt(hoverIdx.value) / W) * 100))
  return { left: `${pct}%` }
})
</script>

<template>
  <div class="bc-preview">
    <div class="bc-card">
      <div class="bc-chart">
        <svg viewBox="0 0 360 196" role="img" aria-label="近30天出现次数、浏览次数与停留时长趋势预览">
          <line
            v-for="(g, i) in gridLines"
            :key="'g' + i"
            :x1="left" :y1="g.y1" :x2="W - right" :y2="g.y1"
            stroke="var(--grid)" stroke-width="1"
          />
          <line
            v-for="(g, i) in gridLines"
            :key="'gb' + i"
            :x1="left" :y1="g.y2" :x2="W - right" :y2="g.y2"
            stroke="var(--grid)" stroke-width="1"
          />
          <path :d="areaD" fill="var(--appear-soft)" />
          <path :d="lineD" fill="none" stroke="var(--appear)" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />

          <template v-if="props.variant === 'dual'">
            <rect
              v-for="(m, i) in dualMarks"
              :key="'m' + i"
              :x="m.x" :y="m.y" :width="m.w" :height="m.h" rx="1"
              :fill="m.fill"
            />
          </template>
          <template v-else>
            <rect
              v-for="(b, i) in viewBars"
              :key="'b' + i"
              :x="b.x" :y="b.y" :width="b.w" :height="b.h" rx="1.5"
              fill="var(--view)"
            />
            <path :d="dwellLineD" fill="none" stroke="var(--dwell)" stroke-width="1.5" stroke-linecap="round" />
            <circle
              v-for="(p, i) in dwellDots"
              :key="'d' + i"
              :cx="p.cx" :cy="p.cy" r="2"
              fill="var(--dwell)" stroke="#fff" stroke-width="1"
            />
          </template>

          <!-- 左轴：出现次数 -->
          <text :x="left - 5" :y="top + 4" text-anchor="end" font-size="11" fill="var(--axis)">{{ maxAppear }}</text>
          <text :x="left - 5" :y="top + topH + 4" text-anchor="end" font-size="11" fill="var(--axis)">0</text>
          <!-- 左轴：浏览次数 -->
          <text :x="left - 5" :y="botTop + 4" text-anchor="end" font-size="11" fill="var(--axis)">{{ maxView }}</text>
          <text :x="left - 5" :y="axisY + 4" text-anchor="end" font-size="11" fill="var(--axis)">0</text>
          <!-- 右轴：停留时长 -->
          <text :x="W - right + 6" :y="botTop + 4" text-anchor="start" font-size="11" fill="var(--axis)">{{ fmtDwellShort(maxDwell) }}</text>
          <text :x="W - right + 6" :y="botTop + botH / 2 + 4" text-anchor="start" font-size="11" fill="var(--axis)">{{ fmtDwellShort(Math.round(maxDwell / 2)) }}</text>
          <text :x="W - right + 6" :y="axisY + 4" text-anchor="start" font-size="11" fill="var(--axis)">0</text>
          <!-- 日期 -->
          <text
            v-for="l in xLabels"
            :key="l.text"
            :x="l.x" :y="H - 4" :text-anchor="l.anchor"
            font-size="11" fill="var(--axis)"
          >{{ l.text }}</text>

          <!-- 悬停竖线 -->
          <line
            v-if="hoverIdx >= 0"
            :x1="guideX" :y1="top" :x2="guideX" :y2="axisY"
            stroke="#c0c4cc" stroke-width="1" stroke-dasharray="3 3"
          />

          <!-- 每日热区 -->
          <rect
            v-for="(d, i) in DATA"
            :key="'h' + i"
            :x="Math.max(left - colW / 2, xAt(i) - colW / 2)"
            :y="top"
            :width="colW"
            :height="axisY - top"
            fill="transparent"
            @mouseenter="hoverIdx = i"
            @mouseleave="hoverIdx = -1"
          />
        </svg>

        <div v-if="hoverData" class="bc-tooltip" :style="tooltipStyle">
          <div class="bc-tt-date">{{ hoverData[0] }}</div>
          <div class="bc-tt-row"><span>出现</span><b>{{ hoverData[1] }} 次</b></div>
          <div class="bc-tt-row"><span>浏览</span><b>{{ hoverData[2] }} 次</b></div>
          <div class="bc-tt-row"><span>停留</span><b>{{ fmtDwell(hoverData[3]) }}</b></div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.bc-preview {
  --surface-card: #fff;
  --grid: #f1f3f6;
  --appear: #8faedd;
  --appear-soft: rgba(143, 174, 221, 0.18);
  --view: #c9975c;
  --dwell: #4f9c8a;
  --axis: #9ca3af;
  display: flex;
  justify-content: center;
}
.bc-card {
  width: 360px;
  max-width: 100%;
  background: var(--surface-card);
  border: 1px solid #e8e8e8;
  border-radius: 6px;
  padding: 4px 8px 8px;
  box-sizing: border-box;
}
.bc-chart {
  position: relative;
  width: 100%;
  height: 196px;
}
.bc-chart svg {
  display: block;
  width: 100%;
  height: 100%;
}
.bc-tooltip {
  position: absolute;
  top: 6px;
  transform: translateX(-50%);
  pointer-events: none;
  background: #fff;
  border: 1px solid #e8e8e8;
  border-radius: 8px;
  box-shadow: 0 6px 18px rgba(15, 23, 42, 0.14);
  padding: 8px 12px;
  font-size: 12px;
  line-height: 18px;
  color: #303133;
  white-space: nowrap;
  z-index: 2;
}
.bc-tt-date { font-weight: 600; margin-bottom: 4px; }
.bc-tt-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.bc-tt-row span { color: #909399; }
.bc-tt-row b { font-size: 13px; font-weight: 500; }
</style>
