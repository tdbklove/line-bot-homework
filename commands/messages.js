// 機器人會說的話，以及訊息下方的快速按鈕
//
// 想修改機器人的用詞，改 TEXT 裡面的文字就可以了。

import { PLACE_SLOTS } from '../templates/places.js'

const MAX_LOCATION_TEXT = 100 // LINE 規定位置訊息的標題和地址最多 100 字

// ---------- 文字 ----------
// 有些句子要放入地點名稱等資料，所以寫成函式，例如 TEXT.saved('住家', '台北車站')

export const TEXT = {
  // 一般
  welcome: '歡迎使用大眾運輸導航！只要分享位置，就會告訴你搭哪班車、還要等幾分鐘。',
  shareHint: '請點擊輸入列左側的位置圖示，分享目前位置。',

  // 設定地點
  noPlaces:
    '還沒有儲存任何地點。請直接輸入地點名稱或地址（例如：台北車站、新北市泰山區工專路84號）來設定。',
  askPlaceInput: '請輸入地點名稱或地址（例如：台北車站、新北市泰山區工專路84號）。',
  notFound: (keyword) =>
    `找不到「${keyword}」，請試試其他名稱，或直接輸入地址（例如：新北市泰山區工專路84號）。`,
  shortUrl: '無法讀取 Google 地圖的分享短網址，請改用地點名稱或地址查詢。',
  searchFailed: '地點查詢服務暫時無法使用，請稍後再試。',
  askSlot: (name) => `要把「${name}」存成哪一個地點？`,
  saved: (label, name) => `已將「${name}」存為${label}。`,
  cancelled: '已取消。',

  // 慣用轉乘站
  askTransfer: '請輸入「轉乘站 站名」，例如：轉乘站 台北車站\n要取消設定請輸入「轉乘站 取消」。',
  transferNotFound: (name) =>
    `找不到捷運站「${name}」，請確認站名（目前不支援機場捷運）。例如：轉乘站 台北車站`,
  askTransferSlot: (name) => `去哪裡時要在「${name}」換車？`,
  askClearTransfer: '要取消哪一個地點的慣用轉乘站？',
  transferSaved: (label, name) =>
    `已設定：去${label}時，會多列一個搭捷運到「${name}」再換車的方案；從${label}出發時，也會先到「${name}」搭捷運。`,
  transferCleared: (label) => `已取消${label}的慣用轉乘站。`,

  // 導航
  expired: '這個選項已經過期，請重新操作。',
  slotEmpty: (label) => `${label}還沒有設定，請到選單的「我的地點」設定。`,
  navStart: (name) => `目的地：${name}\n請在 10 分鐘內分享目前位置。`,
  pickDestFirst: '要去哪裡呢？請先選擇目的地。',
  routeFailed: '路線規劃服務暫時無法使用，請稍後再分享一次位置。',
  noService: '目前沒有可搭乘的大眾運輸，可能已過末班車或還沒發車，請在營運時間再分享位置。',
  offPlan: '目前不在原方案的站牌或車站附近，已依現在的位置重新規劃：',
  unsupported:
    '目前只看得懂文字和位置訊息，無法讀取圖片、貼圖、影片、語音或檔案。\n要設定地點請輸入地點名稱或地址；要導航請分享目前位置。',
  noRoute: '找不到大眾運輸路線，請確認目的地或稍後再試。',
  walkOnly: (name, minutes) =>
    minutes ? `步行約 ${minutes} 分鐘即可抵達「${name}」。` : `步行即可抵達「${name}」。`,
}

// ---------- 訊息 ----------

/** 建立文字訊息，可以附上快速按鈕 */
export function textMessage(text, quickReply) {
  const message = { type: 'text', text: text }
  if (quickReply) message.quickReply = quickReply
  return message
}

/** 建立位置訊息，使用者點開會看到地圖。標題和地址不能是空白 */
export function locationMessage(title, address, lat, lon) {
  return {
    type: 'location',
    title: (title || '位置').slice(0, MAX_LOCATION_TEXT),
    address: (address || title || '位置').slice(0, MAX_LOCATION_TEXT),
    latitude: lat,
    longitude: lon,
  }
}

// ---------- 快速按鈕 ----------
// 快速按鈕（quick reply）會出現在訊息下方，按了之後就會消失

/**
 * 建立一個快速按鈕
 * @param {string} label 按鈕上的文字
 * @param {string} data 按下後傳給機器人的資料，由 commands/router.js 處理
 * @param {string} displayText 按下後，聊天室裡顯示的文字
 */
function createQuickButton(label, data, displayText) {
  return {
    type: 'action',
    action: { type: 'postback', label: label, data: data, displayText: displayText },
  }
}

/** 「分享位置」按鈕，按了會打開 LINE 的地圖 */
export function locationQuickReply() {
  return {
    items: [{ type: 'action', action: { type: 'location', label: '分享位置' } }],
  }
}

/** 到站卡下方的按鈕：等車時可以更新時間，換車時可以分享位置 */
export function realtimeQuickReply() {
  const refreshButton = createQuickButton('更新到站時間', 'refresh', '更新到站時間')
  return { items: [refreshButton, ...locationQuickReply().items] }
}

/** 選擇要把地點存成住家、公司還是其他 */
export function slotQuickReply(pendingId) {
  const buttons = PLACE_SLOTS.map((slot) =>
    createQuickButton(slot.label, `save_place:${pendingId}:${slot.key}`, `存為${slot.label}`),
  )
  buttons.push(createQuickButton('取消', `save_place:${pendingId}:cancel`, '取消'))
  return { items: buttons }
}

/** 選擇慣用轉乘站要用在哪個地點。stationID 是空白時代表取消設定 */
export function transferQuickReply(stationID) {
  const buttons = PLACE_SLOTS.map((slot) =>
    createQuickButton(slot.label, `set_transfer:${slot.key}:${stationID}`, slot.label),
  )
  return { items: buttons }
}

/** 在最後一則訊息加上快速按鈕，因為 LINE 只會顯示最後一則的 */
export function withQuickReply(messages, quickReply) {
  const lastMessage = { ...messages.at(-1), quickReply: quickReply }
  return [...messages.slice(0, -1), lastMessage]
}
