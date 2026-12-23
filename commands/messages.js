// 回覆用的文字訊息與快速回覆
import { PLACE_SLOTS } from '../templates/places.js'

export const TEXT = {
  welcome: '歡迎使用大眾運輸導航！只要分享位置，就會告訴你搭哪班車、還要等幾分鐘。',
  shareHint: '請點擊輸入列左側的位置圖示，分享目前位置。',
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
  askTransfer: '請輸入「轉乘站 站名」，例如：轉乘站 台北車站\n要取消設定請輸入「轉乘站 取消」。',
  transferNotFound: (name) =>
    `找不到捷運站「${name}」，請確認站名（目前不支援機場捷運）。例如：轉乘站 台北車站`,
  askTransferSlot: (name) =>
    name ? `去哪裡時要在「${name}」換車？` : '要取消哪一個地點的慣用轉乘站？',
  transferSaved: (label, name) =>
    `已設定：去${label}時，會多列一個搭捷運到「${name}」再換車的方案；從${label}出發時，也會先到「${name}」搭捷運。`,
  transferCleared: (label) => `已取消${label}的慣用轉乘站。`,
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

/** 快速回覆：分享位置按鈕（開啟 LINE 的位置分享畫面） */
export const locationQuickReply = () => ({
  items: [{ type: 'action', action: { type: 'location', label: '分享位置' } }],
})

/** 快速回覆：選擇要存到哪個欄位 */
/** 到站卡下方的按鈕：等車時更新倒數，轉乘時分享位置看下一段 */
export const realtimeQuickReply = () => ({
  items: [
    {
      type: 'action',
      action: {
        type: 'postback',
        label: '更新到站時間',
        data: 'refresh',
        displayText: '更新到站時間',
      },
    },
    ...locationQuickReply().items,
  ],
})

export const slotQuickReply = (pendingId) => ({
  items: [
    ...PLACE_SLOTS.map((s) => ({
      type: 'action',
      action: {
        type: 'postback',
        label: s.label,
        data: `save_place:${pendingId}:${s.key}`,
        displayText: `存為${s.label}`,
      },
    })),
    {
      type: 'action',
      action: {
        type: 'postback',
        label: '取消',
        data: `save_place:${pendingId}:cancel`,
        displayText: '取消',
      },
    },
  ],
})

/** 快速回覆：慣用轉乘站要用在哪個地點；stationID 為空白代表取消設定 */
export const transferQuickReply = (stationID) => ({
  items: PLACE_SLOTS.map((s) => ({
    type: 'action',
    action: {
      type: 'postback',
      label: s.label,
      data: `set_transfer:${s.key}:${stationID}`,
      displayText: s.label,
    },
  })),
})

export const textMessage = (text, quickReply) => ({
  type: 'text',
  text,
  ...(quickReply ? { quickReply } : {}),
})

/** LINE location 訊息；title、address 不可空白，最多 100 字 */
export const locationMessage = (title, address, lat, lon) => ({
  type: 'location',
  title: (title || '位置').slice(0, 100),
  address: (address || title || '位置').slice(0, 100),
  latitude: lat,
  longitude: lon,
})
