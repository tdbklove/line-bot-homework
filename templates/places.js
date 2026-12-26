// 和地點有關的三張卡片：
//   我的目的地（buildSavedPlacesBubble）：選擇要去哪裡
//   我的地點（buildMyPlacesBubble）：查看和修改常用地點
//   請選擇目的地（buildDestinationBubble）：搜尋到好幾個地點時，選其中一個

import {
  COLORS,
  text,
  separator,
  bubble,
  header,
  body,
  footer,
  postback,
  outlineButton,
  secondaryButton,
  withSeparators,
} from './flex.js'

// 可以儲存的三個地點。key 是程式和試算表使用的名稱，label 是顯示給使用者看的
export const PLACE_SLOTS = [
  { key: 'home', label: '住家' },
  { key: 'company', label: '公司' },
  { key: 'other', label: '其他' },
]

// 按鈕傳給機器人的資料，由 commands/router.js 處理
export const POSTBACK = {
  startNav: (slot) => `start_nav:${slot}`,
  changePlace: 'change_place',
  pickDest: (searchId, number) => `pick_dest:${searchId}:${number}`,
  research: 'research',
}

const MAX_CANDIDATES = 3 // 搜尋結果最多顯示幾個
const SET_PLACE_HINT = '請到選單的「我的地點」設定'
const TRANSFER_HINT = '想固定在某個捷運站換車回家時，輸入「轉乘站 站名」，例如：轉乘站 台北車站'

/** 用 home、company、other 找出「住家」「公司」「其他」，找不到時是 undefined */
export function findSlotLabel(key) {
  const slot = PLACE_SLOTS.find((item) => item.key === key)
  return slot?.label
}

// ---------- 地點區塊 ----------

/** 地點的名稱、地址和慣用轉乘站；還沒設定時顯示「未設定」 */
function buildPlaceTexts(place) {
  if (!place) return [text('未設定', { size: 'sm', color: COLORS.disabled })]

  const texts = [text(place.name, { size: 'sm', weight: 'bold', color: COLORS.text, wrap: true })]
  if (place.address && place.address !== place.name) {
    // 地址和名稱一樣時，不用重複顯示
    texts.push(text(place.address, { size: 'sm', color: COLORS.sub, wrap: true }))
  }
  if (place.transfer) {
    const transferText = `慣用轉乘站：${place.transfer}`
    texts.push(text(transferText, { size: 'xs', color: COLORS.sub, wrap: true }))
  }
  return texts
}

/** 一個地點的區塊，例如「住家」和它的地址 */
function buildSlotBox(slot, place) {
  return {
    type: 'box',
    layout: 'vertical',
    spacing: 'sm',
    contents: [
      text(slot.label, { size: 'md', weight: 'bold', color: COLORS.text }),
      ...buildPlaceTexts(place),
    ],
  }
}

/** 一個地點的區塊，加上「開始導航」按鈕；還沒設定的地點，按鈕是灰色的不能按 */
function buildSlotBoxWithButton(slot, place) {
  const box = buildSlotBox(slot, place)
  if (place) {
    const data = POSTBACK.startNav(slot.key)
    const action = postback('開始導航', data, `導航到${slot.label}`)
    box.contents.push(outlineButton('開始導航', action))
  } else {
    box.contents.push(text(SET_PLACE_HINT, { size: 'xs', color: COLORS.sub, wrap: true }))
    box.contents.push(outlineButton('開始導航', null))
  }
  return box
}

// ---------- 卡片 ----------

/**
 * 「我的目的地」卡：選擇要去哪裡。修改地點要到「我的地點」卡
 * @param {{home?, company?, other?}} places 使用者的常用地點
 */
export function buildSavedPlacesBubble(places) {
  const boxes = PLACE_SLOTS.map((slot) => buildSlotBoxWithButton(slot, places?.[slot.key]))
  return bubble({
    header: header('我的目的地'),
    body: body(withSeparators(boxes), 'lg'),
  })
}

/** 「我的地點」卡：查看目前儲存的地點，下面有「變更地點」按鈕 */
export function buildMyPlacesBubble(places) {
  const boxes = PLACE_SLOTS.map((slot) => buildSlotBox(slot, places?.[slot.key]))
  const contents = [
    ...withSeparators(boxes),
    separator(),
    text(TRANSFER_HINT, { size: 'xs', color: COLORS.sub, wrap: true }),
  ]
  return bubble({
    header: header('我的地點'),
    body: body(contents, 'lg'),
    footer: footer([secondaryButton(postback('變更地點', POSTBACK.changePlace))]),
  })
}

/** 搜尋結果中的一個地點，number 是第幾個（從 1 開始） */
function buildCandidateBox(candidate, number, searchId) {
  const contents = [
    text(candidate.name, { size: 'md', weight: 'bold', color: COLORS.text, wrap: true }),
  ]
  if (candidate.address && candidate.address !== candidate.name) {
    contents.push(text(candidate.address, { size: 'sm', color: COLORS.sub, wrap: true }))
  }
  const action = postback('選這個', POSTBACK.pickDest(searchId, number), candidate.name)
  contents.push(outlineButton('選這個', action))
  return { type: 'box', layout: 'vertical', spacing: 'sm', contents: contents }
}

/**
 * 「請選擇目的地」卡：從搜尋結果選一個
 * @param {Array<{name, address}>} candidates 搜尋結果
 * @param {{searchId: string}} options searchId 是這次搜尋的編號，用來分辨是不是舊的卡片
 */
export function buildDestinationBubble(candidates, { searchId }) {
  const boxes = candidates
    .slice(0, MAX_CANDIDATES)
    .map((candidate, index) => buildCandidateBox(candidate, index + 1, searchId))
  const researchAction = postback('都不是，重新輸入關鍵字', POSTBACK.research, '重新搜尋')
  return bubble({
    header: header('請選擇目的地'),
    body: body(withSeparators(boxes), 'lg'),
    footer: footer([secondaryButton(researchAction)]),
  })
}
