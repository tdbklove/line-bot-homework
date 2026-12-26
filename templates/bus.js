// 公車到站卡：列出站牌上每班公車還要幾分鐘到
// 資料來自 utils/busRealtime.js 的 getBusRealtime()

import {
  COLORS,
  text,
  bubble,
  header,
  body,
  footer,
  queryTimeTexts,
  withSeparators,
} from './flex.js'

/** 決定到站時間的顏色：進站中紅色、有時間黑色、未發車或無資訊等灰色 */
function getTimeColor(bus) {
  if (bus.text === '進站中') return COLORS.alert
  const hasTime = bus.stopStatus === 0 && bus.estimateSeconds != null // 0 是正常行駛
  return hasTime ? COLORS.text : COLORS.sub
}

/** 一班公車：左邊路線、中間往哪裡、右邊到站時間 */
function buildBusRow(bus) {
  return {
    type: 'box',
    layout: 'horizontal',
    spacing: 'md',
    contents: [
      text(bus.route, { size: 'md', weight: 'bold', color: COLORS.text, flex: 2, wrap: true }),
      text(bus.destination || '—', { size: 'sm', color: COLORS.sub, wrap: true, flex: 4 }),
      text(bus.text, {
        size: 'md',
        weight: 'bold',
        color: getTimeColor(bus),
        align: 'end', // 靠右
        flex: 2,
      }),
    ],
  }
}

/**
 * 建立公車到站卡
 * @param {{stopName, queryTime, buses, error}} data 到站資訊
 * @param {string} [subtitle] 站名下面的小字，例如「你選的方案 2」，有好幾張卡片時用來區分
 */
export function buildBusBubble(data, subtitle) {
  let rows
  if (data.buses.length > 0) {
    rows = withSeparators(data.buses.map(buildBusRow))
  } else {
    rows = [text('目前沒有公車到站資訊', { size: 'sm', color: COLORS.sub, wrap: true })]
  }

  return bubble({
    header: header(data.stopName, subtitle, { bg: COLORS.busHeader }),
    body: body(rows, 'lg'),
    footer: footer(queryTimeTexts(data.queryTime, data.error)),
  })
}
