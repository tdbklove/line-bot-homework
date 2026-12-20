// 公車到站卡（設計稿 templates/bus.json）
// 資料來自 utils/realtime.js getBusRealtime()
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

const statusColor = (bus) => {
  if (bus.text === '進站中') return COLORS.alert
  if (bus.stopStatus === 0 && bus.estimateSeconds != null) return COLORS.text
  return COLORS.sub // 未發車、已收班、無資訊…
}

const busRow = (bus) => ({
  type: 'box',
  layout: 'horizontal',
  spacing: 'md',
  contents: [
    text(bus.route, { size: 'md', weight: 'bold', color: COLORS.text, flex: 2, wrap: true }),
    text(bus.destination || '—', { size: 'sm', color: COLORS.sub, wrap: true, flex: 4 }),
    text(bus.text, {
      size: 'md',
      weight: 'bold',
      color: statusColor(bus),
      align: 'end',
      flex: 2,
    }),
  ],
})

/**
 * @param {{stopName, queryTime, buses, error}} data getBusRealtime() 的結果
 * @param {string} [subtitle] 例如「你選的方案 2」（多張到站卡時用來區分）
 */
export function buildBusBubble(data, subtitle) {
  const rows = data.buses.length
    ? withSeparators(data.buses.map(busRow))
    : [text('目前沒有公車到站資訊', { size: 'sm', color: COLORS.sub, wrap: true })]

  return bubble({
    header: header(data.stopName, subtitle, { bg: COLORS.busHeader }),
    body: body(rows, 'lg'),
    footer: footer(queryTimeTexts(data.queryTime, data.error)),
  })
}
