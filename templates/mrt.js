// 捷運到站卡：用時間線顯示上車站和前兩站的列車時間
// 資料來自 utils/mrtRealtime.js 的 getMrtRealtime()
//
// 畫面大概像這樣，最下面紅色的是上車站：
//   01:20  ○  甲站
//          │
//   03:25  ○  乙站
//          │
//   05:10  ○  丙站

import { COLORS, text, bubble, header, body, footer, queryTimeTexts, textColorsOn } from './flex.js'

/** 會自動撐開的空白，上下（或左右）各放一個，中間的東西就會置中 */
function filler() {
  return { type: 'filler' }
}

/** 時間線上的圓點 */
function buildDot(color) {
  const circle = {
    type: 'box',
    layout: 'vertical',
    contents: [],
    width: '12px',
    height: '12px',
    cornerRadius: '30px',
    borderWidth: '2px',
    borderColor: color,
  }
  return {
    type: 'box',
    layout: 'vertical',
    flex: 0, // 0 代表寬度剛好就好，不要撐開
    contents: [filler(), circle, filler()],
  }
}

/** 一個車站：左邊時間、中間圓點、右邊站名。上車站用紅色粗體 */
function buildStationRow(station, isBoardStation) {
  const color = isBoardStation ? COLORS.alert : COLORS.text
  const weight = isBoardStation ? 'bold' : 'regular'
  const dotColor = isBoardStation ? COLORS.alert : COLORS.dot
  const textStyle = { size: 'md', weight: weight, color: color, gravity: 'center' }

  return {
    type: 'box',
    layout: 'horizontal',
    spacing: 'lg',
    contents: [
      text(station.text, { ...textStyle, align: 'end', flex: 2 }),
      buildDot(dotColor),
      text(station.name, { ...textStyle, flex: 4, wrap: true }),
    ],
  }
}

/** 兩個車站中間的直線。左右兩邊放空白，直線才會對齊圓點 */
function buildConnector() {
  const line = {
    type: 'box',
    layout: 'vertical',
    contents: [],
    width: '2px',
    backgroundColor: COLORS.line,
  }
  return {
    type: 'box',
    layout: 'horizontal',
    height: '30px',
    spacing: 'lg',
    contents: [
      { type: 'box', layout: 'baseline', contents: [filler()], flex: 2 },
      {
        type: 'box',
        layout: 'horizontal',
        width: '12px',
        flex: 0,
        contents: [filler(), line, filler()],
      },
      text(' ', { size: 'xs', color: COLORS.sub, flex: 4 }),
    ],
  }
}

/**
 * 建立捷運到站卡
 * @param {{lineName, lineColor, destination, stations, queryTime, error}} data 到站資訊
 *   stations 依照列車行駛的順序，最後一個是上車站
 */
export function buildMrtBubble(data) {
  const rows = []
  data.stations.forEach((station, index) => {
    if (index > 0) rows.push(buildConnector())
    const isBoardStation = index === data.stations.length - 1
    rows.push(buildStationRow(station, isBoardStation))
  })

  const backgroundColor = data.lineColor || COLORS.header // 標題列用捷運路線的顏色
  const headerStyle = {
    bg: backgroundColor,
    titleSize: 'xl',
    ...textColorsOn(backgroundColor),
  }
  return bubble({
    header: header(data.lineName || '捷運', data.destination, headerStyle),
    body: body(rows, 'none'),
    footer: footer(queryTimeTexts(data.queryTime, data.error)),
  })
}
