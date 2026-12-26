// 方案卡：列出每一段要搭什麼車、在哪裡上下車、要幾分鐘
// 資料來自 utils/route.js 的 planRoutes()

import {
  COLORS,
  text,
  separator,
  bubble,
  header,
  body,
  footer,
  carousel,
  postback,
  outlineButton,
  withSeparators,
} from './flex.js'

const MAX_ROUTE_NAMES = 5 // 一段公車最多列出 5 條路線，其他的寫成「等 N 條」
const KIND_LABELS = { walk: '步行', bus: '公車', mrt: '捷運' }
const NEXT_BUS_PREFIX = '下一班：' // 即時到站文字的開頭，由 utils/planCalibration.js 產生

// ---------- 每一段的說明文字 ----------

/** 把公車路線寫成文字，例如「307、604」或「A、B、C、D、E 等 8 條」 */
function joinRouteNames(routes) {
  if (routes.length <= MAX_ROUTE_NAMES) return routes.join('、')
  const shownNames = routes.slice(0, MAX_ROUTE_NAMES).join('、')
  return `${shownNames} 等 ${routes.length} 條`
}

/** 產生一段的說明，每個項目是一行文字 */
function describeSegment(segment, isTransfer, destinationName) {
  if (segment.kind === 'walk') {
    return [`步行到 ${segment.to?.name || destinationName || '目的地'}`]
  }

  const prefix = isTransfer ? '轉乘 ' : ''
  const boardName = segment.board.name
  const alightName = segment.alight.name
  if (segment.kind === 'mrt') {
    return [`${prefix}${segment.lineName}`, `${boardName} → ${alightName}・${segment.stations} 站`]
  }

  const lines = [
    `${prefix}${joinRouteNames(segment.routes)}`,
    `${boardName} 上車 → ${alightName} 下車・${segment.stopCount} 站`,
  ]
  if (segment.nextBus) lines.push(segment.nextBus) // 下一班公車多久會到
  return lines
}

// ---------- 每一段的畫面 ----------

/** 一行說明文字：路線名稱用黑色粗體，下一班公車用紅色，其他用灰色 */
function buildLineText(line, isTitle) {
  let color = COLORS.sub
  if (isTitle) color = COLORS.text
  if (line.startsWith(NEXT_BUS_PREFIX)) color = COLORS.alert
  return text(line, {
    size: 'sm',
    weight: isTitle ? 'bold' : 'regular',
    color: color,
    wrap: true,
  })
}

/** 一段的畫面：左邊種類、中間說明、右邊幾分鐘 */
function buildSegmentRow(segment, lines) {
  const hasManyLines = lines.length > 1 // 步行只有一行，不需要粗體的標題
  return {
    type: 'box',
    layout: 'horizontal',
    spacing: 'md',
    contents: [
      text(KIND_LABELS[segment.kind], {
        size: 'md',
        weight: 'bold',
        color: COLORS.text,
        flex: 2,
      }),
      {
        type: 'box',
        layout: 'vertical',
        flex: 5,
        contents: lines.map((line, index) => buildLineText(line, index === 0 && hasManyLines)),
      },
      text(`${segment.minutes} 分`, {
        size: 'md',
        weight: 'bold',
        color: COLORS.text,
        align: 'end',
        flex: 2,
      }),
    ],
  }
}

/** 卡片最下面的提醒文字 */
function buildNotes(plan) {
  const notes = ['※ 等車時間為估計值']
  if (plan.via) notes.push(`※ 在慣用轉乘站「${plan.via}」換車`)
  if (plan.longWalk) notes.push('※ 此方案步行時間較長')
  return notes.map((note) => text(note, { size: 'xs', color: COLORS.alert, wrap: true }))
}

/** 卡片中間的內容：每一段的說明，加上提醒文字 */
function buildPlanBody(plan, destinationName) {
  const rows = []
  let hasTakenTransit = false // 前面有沒有搭過車，有的話下一段車就是轉乘
  for (const segment of plan.segments) {
    const isWalk = segment.kind === 'walk'
    if (isWalk && segment.minutes === 0) continue // 0 分鐘的步行不用顯示

    const isTransfer = !isWalk && hasTakenTransit
    const lines = describeSegment(segment, isTransfer, destinationName)
    rows.push(buildSegmentRow(segment, lines))
    if (!isWalk) hasTakenTransit = true
  }
  return body([...withSeparators(rows), separator(), ...buildNotes(plan)])
}

/** 方案的重點，例如「約 45 分・公車 1 段・捷運 2 段」 */
export function planSummary(plan) {
  const busCount = plan.segments.filter((segment) => segment.kind === 'bus').length
  const mrtCount = plan.segments.filter((segment) => segment.kind === 'mrt').length

  const parts = [`約 ${plan.totalMinutes} 分`]
  if (busCount > 0) parts.push(`公車 ${busCount} 段`)
  if (mrtCount > 0) parts.push(`捷運 ${mrtCount} 段`)
  return parts.join('・')
}

// ---------- 卡片 ----------

/**
 * 只顯示一個方案的卡片，沒有「選這個」按鈕
 * @param {object} plan 方案
 * @param {{destName: string, queryTime: string}} options 目的地名稱、查詢時間
 */
export function buildPlanBubble(plan, { destName, queryTime }) {
  return bubble({
    header: header(`前往 ${destName}`, planSummary(plan)),
    body: buildPlanBody(plan, destName),
    footer: footer([text(`查詢於 ${queryTime}`, { size: 'xs', color: COLORS.sub })]),
  })
}

/**
 * 列出所有方案，每個方案一張卡片，可以左右滑動
 * @param {object[]} plans 方案
 * @param {{destName: string, queryTime: string, setId: string}} options
 *   setId 是這組方案的編號，用來分辨按到的是不是舊的卡片
 */
export function buildPlanCarousel(plans, { destName, queryTime, setId }) {
  const bubbles = plans.map((plan, index) => {
    const number = index + 1
    const action = postback('選這個', `pick_plan:${setId}:${number}`, `選方案 ${number}`)
    return bubble({
      header: header(`方案 ${number}`, planSummary(plan)),
      body: buildPlanBody(plan, destName),
      footer: footer([
        outlineButton('選這個', action),
        text(`查詢於 ${queryTime}`, { size: 'xs', color: COLORS.sub, margin: 'lg' }),
      ]),
    })
  })
  return carousel(bubbles)
}
