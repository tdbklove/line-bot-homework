// 捷運時間線卡（設計稿 templates/mrt.json）
// 資料來自 utils/realtime.js getMrtRealtime()
import { COLORS, text, bubble, header, body, footer, queryTimeTexts, textColorsOn } from './flex.js'

const dot = (color) => ({
  type: 'box',
  layout: 'vertical',
  flex: 0,
  contents: [
    { type: 'filler' },
    {
      type: 'box',
      layout: 'vertical',
      contents: [],
      width: '12px',
      height: '12px',
      cornerRadius: '30px',
      borderWidth: '2px',
      borderColor: color,
    },
    { type: 'filler' },
  ],
})

const stationRow = (station, isBoard) => {
  const color = isBoard ? COLORS.alert : COLORS.text
  const weight = isBoard ? 'bold' : 'regular'
  return {
    type: 'box',
    layout: 'horizontal',
    spacing: 'lg',
    contents: [
      text(station.text, { size: 'md', weight, color, align: 'end', gravity: 'center', flex: 2 }),
      dot(isBoard ? COLORS.alert : COLORS.dot),
      text(station.name, { size: 'md', weight, color, gravity: 'center', flex: 4, wrap: true }),
    ],
  }
}

const connector = () => ({
  type: 'box',
  layout: 'horizontal',
  height: '30px',
  spacing: 'lg',
  contents: [
    { type: 'box', layout: 'baseline', contents: [{ type: 'filler' }], flex: 2 },
    {
      type: 'box',
      layout: 'horizontal',
      width: '12px',
      flex: 0,
      contents: [
        { type: 'filler' },
        {
          type: 'box',
          layout: 'vertical',
          contents: [],
          width: '2px',
          backgroundColor: COLORS.line,
        },
        { type: 'filler' },
      ],
    },
    text(' ', { size: 'xs', color: COLORS.sub, flex: 4 }),
  ],
})

/**
 * @param {{lineName, lineColor, destination, stations, queryTime, error}} data getMrtRealtime() 的結果
 *   stations 依行駛順序，最後一個是上車站（紅色標示）
 */
export function buildMrtBubble(data) {
  const bg = data.lineColor || COLORS.header
  const rows = data.stations.flatMap((s, i) => {
    const row = stationRow(s, i === data.stations.length - 1)
    return i === 0 ? [row] : [connector(), row]
  })

  return bubble({
    header: header(data.lineName || '捷運', data.destination, {
      bg,
      titleSize: 'xl',
      ...textColorsOn(bg),
    }),
    body: body(rows, 'none'),
    footer: footer(queryTimeTexts(data.queryTime, data.error)),
  })
}
