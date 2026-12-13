// Flex 模板共用元件：顏色、文字、按鈕、頁尾
// 樣式沿用 templates/*.json 的設計稿

export const COLORS = {
  text: '#1A1A1A',
  sub: '#5C5C5C',
  alert: '#EF454D',
  bg: '#FAFAF7',
  header: '#6c757d',
  button: '#495057',
  disabled: '#ADB5BD',
  busHeader: '#30AAB0',
  dot: '#B7B7B7',
  line: '#d1d1d1',
}

// LINE 限制
export const LIMITS = {
  postbackData: 300,
  actionLabel: 20,
  carouselBubbles: 12,
}

// Flex 的 text 不能是空字串
export const text = (value, props = {}) => ({
  type: 'text',
  text: value == null || value === '' ? ' ' : String(value),
  ...props,
})

export const separator = () => ({ type: 'separator' })

/** postback 動作；label 超過 20 字會被 LINE 拒絕 */
export const postback = (label, data, displayText = label) => ({
  type: 'postback',
  label: label.slice(0, LIMITS.actionLabel),
  data,
  displayText,
})

/**
 * 外框按鈕（設計稿的「選這個」「開始導航」）
 * 點擊動作放在整個框上：設計稿放在文字上，只有點到字才有反應，常常要點好幾次
 */
export const outlineButton = (label, action) => ({
  type: 'box',
  layout: 'vertical',
  borderWidth: '1px',
  borderColor: action ? COLORS.button : COLORS.disabled,
  cornerRadius: '8px',
  paddingAll: '10px',
  margin: 'sm',
  ...(action ? { action } : {}),
  contents: [
    text(label, {
      align: 'center',
      size: 'sm',
      weight: 'bold',
      color: action ? COLORS.button : COLORS.disabled,
    }),
  ],
})

/** 灰底按鈕（設計稿頁尾的「變更目的地」「都不是…」） */
export const secondaryButton = (action) => ({
  type: 'button',
  style: 'secondary',
  height: 'sm',
  action,
})

export const header = (
  title,
  subtitle,
  { bg = COLORS.header, color = '#FFFFFF', subColor = color, titleSize = 'lg' } = {},
) => ({
  type: 'box',
  layout: 'vertical',
  backgroundColor: bg,
  paddingAll: '16px',
  spacing: 'sm',
  contents: [
    text(title, { size: titleSize, weight: 'bold', color, wrap: true }),
    ...(subtitle ? [text(subtitle, { size: 'sm', color: subColor, wrap: true })] : []),
  ],
})

export const body = (contents, spacing = 'md') => ({
  type: 'box',
  layout: 'vertical',
  backgroundColor: COLORS.bg,
  paddingAll: '20px',
  spacing,
  contents,
})

export const footer = (contents) => ({
  type: 'box',
  layout: 'vertical',
  backgroundColor: COLORS.bg,
  paddingAll: '12px',
  contents,
})

/** 頁尾的查詢時間；即時資料取得失敗時多一行提示 */
export const queryTimeTexts = (queryTime, error = false) => [
  ...(error ? [text('即時資料暫時無法取得', { size: 'xs', color: COLORS.alert, wrap: true })] : []),
  text(`查詢於 ${queryTime}`, { size: 'xs', color: COLORS.sub }),
]

/** 項目之間插入分隔線 */
export const withSeparators = (items) =>
  items.flatMap((item, i) => (i === 0 ? [item] : [separator(), item]))

export const bubble = (parts) => ({ type: 'bubble', size: 'mega', ...parts })

export const carousel = (bubbles) => ({
  type: 'carousel',
  contents: bubbles.slice(0, LIMITS.carouselBubbles),
})

/** 包成 LINE 訊息物件 */
export const flexMessage = (altText, contents) => ({
  type: 'flex',
  altText: altText.slice(0, 400),
  contents,
})

/** 依背景色決定文字用黑或白（捷運黃線、橘線用黑字） */
export function textColorsOn(bg) {
  const m = /^#?([0-9a-f]{6})$/i.exec(bg ?? '')
  if (!m) return { color: '#FFFFFF', subColor: '#FFFFFF' }
  const n = parseInt(m[1], 16)
  const [r, g, b] = [n >> 16, (n >> 8) & 255, n & 255]
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255
  return luminance > 0.6
    ? { color: COLORS.text, subColor: COLORS.sub }
    : { color: '#FFFFFF', subColor: '#FFFFFF' }
}
