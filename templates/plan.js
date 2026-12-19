// 方案卡（設計稿 templates/plan.json）與方案 carousel（templates/carousel_plan.json）
// 資料來自 utils/route.js planRoutes()
// 每一段都寫出上車站、下車站與轉乘，避免看不出「930 搭到哪裡、再轉哪一班」
import {
  COLORS,
  text,
  bubble,
  header,
  body,
  footer,
  carousel,
  postback,
  outlineButton,
  withSeparators,
} from './flex.js'

const MAX_ROUTE_NAMES = 5 // 一段公車最多列出幾條路線，其餘以「等 N 條」表示

const LABEL = { walk: '步行', bus: '公車', mrt: '捷運' }

function routeNames(routes) {
  if (routes.length <= MAX_ROUTE_NAMES) return routes.join('、')
  return `${routes.slice(0, MAX_ROUTE_NAMES).join('、')} 等 ${routes.length} 條`
}

/** 每一段的說明文字：[第一行, 第二行] */
function describe(seg, { isTransfer, destName }) {
  if (seg.kind === 'walk') return [`步行到 ${seg.to?.name || destName || '目的地'}`]
  const prefix = isTransfer ? '轉乘 ' : ''
  if (seg.kind === 'bus') {
    return [
      `${prefix}${routeNames(seg.routes)}`,
      `${seg.board.name} 上車 → ${seg.alight.name} 下車・${seg.stopCount} 站`,
      // 第一段公車的即時狀態（utils/realtime.js calibratePlans）
      ...(seg.nextBus ? [seg.nextBus] : []),
    ]
  }
  return [`${prefix}${seg.lineName}`, `${seg.board.name} → ${seg.alight.name}・${seg.stations} 站`]
}

// 第一行（路線）深色、即時狀態紅色、其他灰色
const lineColor = (line, i, count) => {
  if (line.startsWith('下一班：')) return COLORS.alert
  return i === 0 && count > 1 ? COLORS.text : COLORS.sub
}

const segmentRow = (seg, lines) => ({
  type: 'box',
  layout: 'horizontal',
  spacing: 'md',
  contents: [
    text(LABEL[seg.kind], { size: 'md', weight: 'bold', color: COLORS.text, flex: 2 }),
    {
      type: 'box',
      layout: 'vertical',
      flex: 5,
      contents: lines.map((line, i) =>
        text(line, {
          size: 'sm',
          weight: i === 0 && lines.length > 1 ? 'bold' : 'regular',
          color: lineColor(line, i, lines.length),
          wrap: true,
        }),
      ),
    },
    text(`${seg.minutes} 分`, {
      size: 'md',
      weight: 'bold',
      color: COLORS.text,
      align: 'end',
      flex: 2,
    }),
  ],
})

/** 標頭副標：約 N 分・公車 x 段・捷運 y 段 */
export function planSummary(plan) {
  const count = (kind) => plan.segments.filter((s) => s.kind === kind).length
  const parts = [`約 ${plan.totalMinutes} 分${plan.estimated ? '（估算）' : ''}`]
  if (count('bus')) parts.push(`公車 ${count('bus')} 段`)
  if (count('mrt')) parts.push(`捷運 ${count('mrt')} 段`)
  return parts.join('・')
}

function planBody(plan, destName) {
  let transitSeen = false
  const rows = plan.segments
    .filter((s) => s.kind !== 'walk' || s.minutes > 0) // 0 分鐘的步行不顯示
    .map((seg) => {
      const isTransfer = seg.kind !== 'walk' && transitSeen
      if (seg.kind !== 'walk') transitSeen = true
      return segmentRow(seg, describe(seg, { isTransfer, destName }))
    })

  const notes = ['※ 等車時間為估計值']
  if (plan.source === 'mrt-fewest-stations') {
    notes.push(`※ 捷運站數最少的方案（共 ${plan.mrtStations} 站），時間為估算`)
  }
  if (plan.longWalk) notes.push('※ 此方案步行時間較長')

  return body([
    ...withSeparators(rows),
    { type: 'separator' },
    ...notes.map((n) => text(n, { size: 'xs', color: COLORS.alert, wrap: true })),
  ])
}

/**
 * 單一方案卡（使用者選定方案後、導航中）
 * @param {object} plan planRoutes() 的方案
 * @param {{destName: string, queryTime: string}} opts
 */
export function buildPlanBubble(plan, { destName, queryTime }) {
  return bubble({
    header: header(`前往 ${destName}`, planSummary(plan)),
    body: planBody(plan, destName),
    footer: footer([text(`查詢於 ${queryTime}`, { size: 'xs', color: COLORS.sub })]),
  })
}

/**
 * 方案 carousel（最多 3 張），每張有「選這個」
 * @param {object[]} plans planRoutes() 的結果
 * @param {{destName: string, queryTime: string, setId: string}} opts
 *   setId：這組方案的編號，postback 帶回來比對，避免點到舊卡片選錯方案
 */
export function buildPlanCarousel(plans, { destName, queryTime, setId }) {
  return carousel(
    plans.map((plan, i) =>
      bubble({
        header: header(`方案 ${i + 1}`, planSummary(plan)),
        body: planBody(plan, destName),
        footer: footer([
          outlineButton(
            '選這個',
            postback('選這個', `pick_plan:${setId}:${i + 1}`, `選方案 ${i + 1}`),
          ),
          text(`查詢於 ${queryTime}`, { size: 'xs', color: COLORS.sub, margin: 'lg' }),
        ]),
      }),
    ),
  )
}
