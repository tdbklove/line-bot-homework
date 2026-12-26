// 所有卡片共用的零件：顏色、文字、按鈕、標題列等
//
// LINE 的卡片叫 Flex Message，是用一層一層的物件組成的：
//   bubble 一張卡片，分成 header（上）、body（中）、footer（下）
//   box    一個區塊，layout 是 vertical（由上往下排）或 horizontal（由左往右排）
//   text   一段文字
// 常用的欄位：size 大小、weight 粗細、color 顏色、wrap 太長時換行、flex 佔多寬、spacing 間距

const WHITE = '#FFFFFF'

export const COLORS = {
  text: '#1A1A1A', // 主要文字
  sub: '#5C5C5C', // 次要文字
  alert: '#EF454D', // 需要注意的文字，例如「進站中」
  bg: '#FAFAF7', // 卡片背景
  header: '#6c757d', // 標題列背景
  button: '#495057', // 按鈕的框和文字
  disabled: '#ADB5BD', // 不能按的按鈕
  busHeader: '#30AAB0', // 公車卡的標題列背景
  dot: '#B7B7B7', // 捷運時間線的圓點
  line: '#d1d1d1', // 捷運時間線的直線
}

// LINE 規定的上限，超過就會傳送失敗
export const LIMITS = {
  postbackData: 300, // 按鈕的資料最多幾個字
  actionLabel: 20, // 按鈕的文字最多幾個字
  carouselBubbles: 12, // 一次最多幾張卡片
}
const MAX_ALT_TEXT = 400 // 替代文字最多幾個字

// ---------- 文字和線 ----------

/** 建立一段文字，props 是大小、顏色等設定 */
export function text(value, props = {}) {
  // LINE 不接受空的文字，所以用一個空白代替
  const isEmpty = value == null || value === ''
  return { type: 'text', text: isEmpty ? ' ' : String(value), ...props }
}

/** 建立分隔線 */
export function separator() {
  return { type: 'separator' }
}

/** 在每個項目之間加上分隔線 */
export function withSeparators(items) {
  const result = []
  for (const item of items) {
    if (result.length > 0) result.push(separator()) // 第一個項目前面不用加
    result.push(item)
  }
  return result
}

// ---------- 按鈕 ----------

/**
 * 建立按下按鈕的動作
 * @param {string} label 按鈕的文字
 * @param {string} data 按下後傳給機器人的資料，由 commands/router.js 處理
 * @param {string} [displayText] 按下後，聊天室裡顯示的文字
 */
export function postback(label, data, displayText = label) {
  return {
    type: 'postback',
    label: label.slice(0, LIMITS.actionLabel),
    data: data,
    displayText: displayText,
  }
}

/**
 * 有外框的按鈕，例如「選這個」。action 是 null 時，按鈕會變灰色而且不能按
 * 動作要放在整個框上，如果放在文字上，就只有剛好按到字才有反應
 */
export function outlineButton(label, action) {
  const color = action ? COLORS.button : COLORS.disabled
  const button = {
    type: 'box',
    layout: 'vertical',
    borderWidth: '1px',
    borderColor: color,
    cornerRadius: '8px',
    paddingAll: '10px',
    margin: 'sm',
    contents: [text(label, { align: 'center', size: 'sm', weight: 'bold', color: color })],
  }
  if (action) button.action = action
  return button
}

/** 灰底的按鈕，放在卡片最下面，例如「變更地點」 */
export function secondaryButton(action) {
  return { type: 'button', style: 'secondary', height: 'sm', action: action }
}

// ---------- 卡片的上、中、下 ----------

/**
 * 卡片的標題列
 * @param {string} title 標題
 * @param {string} [subtitle] 標題下面的小字
 * @param {object} [style] bg 背景顏色、color 標題顏色、subColor 小字顏色、titleSize 標題大小
 */
export function header(title, subtitle, style = {}) {
  const color = style.color ?? WHITE
  const contents = [
    text(title, { size: style.titleSize ?? 'lg', weight: 'bold', color: color, wrap: true }),
  ]
  if (subtitle) {
    contents.push(text(subtitle, { size: 'sm', color: style.subColor ?? color, wrap: true }))
  }
  return {
    type: 'box',
    layout: 'vertical',
    backgroundColor: style.bg ?? COLORS.header,
    paddingAll: '16px',
    spacing: 'sm',
    contents: contents,
  }
}

/** 卡片中間的內容，spacing 是項目之間的間距 */
export function body(contents, spacing = 'md') {
  return {
    type: 'box',
    layout: 'vertical',
    backgroundColor: COLORS.bg,
    paddingAll: '20px',
    spacing: spacing,
    contents: contents,
  }
}

/** 卡片最下面的內容 */
export function footer(contents) {
  return {
    type: 'box',
    layout: 'vertical',
    backgroundColor: COLORS.bg,
    paddingAll: '12px',
    contents: contents,
  }
}

/** 查詢時間的文字；hasError 是 true 時，會多一行「即時資料暫時無法取得」 */
export function queryTimeTexts(queryTime, hasError = false) {
  const texts = []
  if (hasError) {
    texts.push(text('即時資料暫時無法取得', { size: 'xs', color: COLORS.alert, wrap: true }))
  }
  texts.push(text(`查詢於 ${queryTime}`, { size: 'xs', color: COLORS.sub }))
  return texts
}

// ---------- 組成卡片和訊息 ----------

/** 組成一張卡片，parts 是 { header, body, footer } */
export function bubble(parts) {
  return { type: 'bubble', size: 'mega', ...parts }
}

/** 把好幾張卡片排在一起，可以左右滑動 */
export function carousel(bubbles) {
  return { type: 'carousel', contents: bubbles.slice(0, LIMITS.carouselBubbles) }
}

/** 把卡片包成 LINE 訊息。altText 是替代文字，會顯示在通知和聊天列表 */
export function flexMessage(altText, contents) {
  return { type: 'flex', altText: altText.slice(0, MAX_ALT_TEXT), contents: contents }
}

// ---------- 顏色 ----------

/**
 * 依照背景顏色，決定文字要用黑色還是白色
 * 捷運的黃線、橘線背景比較亮，用白字會看不清楚
 * @param {string} backgroundColor 例如 #F8B61C
 */
export function textColorsOn(backgroundColor) {
  const whiteText = { color: WHITE, subColor: WHITE }
  const match = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(backgroundColor ?? '')
  if (match === null) return whiteText // 沒有顏色或格式不對

  // 色碼每兩個字是一種顏色，用 16 進位表示，範圍是 0～255
  const red = parseInt(match[1], 16)
  const green = parseInt(match[2], 16)
  const blue = parseInt(match[3], 16)

  // 計算亮度，0 最暗、1 最亮。人眼對綠色最敏感，所以綠色的比重最大
  const brightness = (0.299 * red + 0.587 * green + 0.114 * blue) / 255
  if (brightness > 0.6) return { color: COLORS.text, subColor: COLORS.sub }
  return whiteText
}
