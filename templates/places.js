// 地點相關卡片
//   開始導航卡（設計稿 templates/saved_places.json）
//   我的地點卡（沿用開始導航卡樣式，沒有導航按鈕）
//   目的地候選卡（設計稿 templates/destination.json）
// 設計稿中的 message 動作一律改成 postback，避免按鈕文字被當成地點搜尋
import {
  COLORS,
  text,
  bubble,
  header,
  body,
  footer,
  postback,
  outlineButton,
  secondaryButton,
  withSeparators,
} from './flex.js'

/** 三個常用地點欄位，順序固定 */
export const PLACE_SLOTS = [
  { key: 'home', label: '住家' },
  { key: 'company', label: '公司' },
  { key: 'other', label: '其他' },
]

export const POSTBACK = {
  startNav: (slot) => `start_nav:${slot}`,
  changePlace: 'change_place',
  pickDest: (searchId, n) => `pick_dest:${searchId}:${n}`,
  research: 'research',
}

const placeLines = (place) =>
  place
    ? [
        text(place.name, { size: 'sm', weight: 'bold', color: COLORS.text, wrap: true }),
        ...(place.address && place.address !== place.name
          ? [text(place.address, { size: 'sm', color: COLORS.sub, wrap: true })]
          : []),
        ...(place.transfer
          ? [text(`慣用轉乘站：${place.transfer}`, { size: 'xs', color: COLORS.sub, wrap: true })]
          : []),
      ]
    : [text('未設定', { size: 'sm', color: COLORS.disabled })]

const SET_PLACE_HINT = '請到選單的「我的地點」設定'

const TRANSFER_HINT = '想固定在某個捷運站換車回家時，輸入「轉乘站 站名」，例如：轉乘站 台北車站'

const slotBox = (slot, place, withNavButton) => ({
  type: 'box',
  layout: 'vertical',
  spacing: 'sm',
  contents: [
    text(slot.label, { size: 'md', weight: 'bold', color: COLORS.text }),
    ...placeLines(place),
    ...(withNavButton && !place
      ? [text(SET_PLACE_HINT, { size: 'xs', color: COLORS.sub, wrap: true })]
      : []),
    // 未設定的欄位按鈕呈灰色、不能點
    ...(withNavButton
      ? [
          outlineButton(
            '開始導航',
            place ? postback('開始導航', POSTBACK.startNav(slot.key), `導航到${slot.label}`) : null,
          ),
        ]
      : []),
  ],
})

/**
 * 開始導航卡：只負責選目的地，修改地點統一從「我的地點」卡進入
 * @param {{home?, company?, other?}} places 每個欄位 {name, address} 或 null
 */
export function buildSavedPlacesBubble(places) {
  return bubble({
    header: header('我的目的地'),
    body: body(
      withSeparators(PLACE_SLOTS.map((s) => slotBox(s, places?.[s.key] ?? null, true))),
      'lg',
    ),
  })
}

/** 我的地點卡：顯示目前儲存的地點，是唯一的修改入口 */
export function buildMyPlacesBubble(places) {
  return bubble({
    header: header('我的地點'),
    body: body(
      [
        ...withSeparators(PLACE_SLOTS.map((s) => slotBox(s, places?.[s.key] ?? null, false))),
        { type: 'separator' },
        text(TRANSFER_HINT, { size: 'xs', color: COLORS.sub, wrap: true }),
      ],
      'lg',
    ),
    footer: footer([secondaryButton(postback('變更地點', POSTBACK.changePlace))]),
  })
}

/**
 * 目的地候選卡（最多 3 個）
 * @param {Array<{name, address}>} candidates
 * @param {{searchId: string}} opts searchId：這次搜尋的編號，postback 帶回來比對
 */
export function buildDestinationBubble(candidates, { searchId }) {
  const items = candidates.slice(0, 3).map((c, i) => ({
    type: 'box',
    layout: 'vertical',
    spacing: 'sm',
    contents: [
      text(c.name, { size: 'md', weight: 'bold', color: COLORS.text, wrap: true }),
      ...(c.address && c.address !== c.name
        ? [text(c.address, { size: 'sm', color: COLORS.sub, wrap: true })]
        : []),
      outlineButton('選這個', postback('選這個', POSTBACK.pickDest(searchId, i + 1), c.name)),
    ],
  }))

  return bubble({
    header: header('請選擇目的地'),
    body: body(withSeparators(items), 'lg'),
    footer: footer([
      secondaryButton(postback('都不是，重新輸入關鍵字', POSTBACK.research, '重新搜尋')),
    ]),
  })
}
