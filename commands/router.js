// 判斷使用者做了什麼，交給對應的函式處理
//
//   傳文字     → handleText
//   按按鈕     → handlePostback
//   分享位置   → navigation.js 的 onLocation
//   加入好友   → 歡迎訊息和使用說明
//
// 每個處理函式都會回傳一個陣列，裡面是要回覆的 LINE 訊息。

import { createDefaultStore } from '../utils/userStore.js'
import { flexMessage } from '../templates/flex.js'
import { buildGuideBubble } from '../templates/guide.js'
import { TEXT, textMessage, locationQuickReply } from './messages.js'
import * as places from './places.js' // * as places：把那個檔案的所有函式放進 places
import * as navigation from './navigation.js'

// 處理函式會用到的工具。測試時會換成假的，才不會動到真正的資料
const DEFAULT_DEPS = {
  store: createDefaultStore(), // 讀寫使用者資料
  now: () => Date.now(), // 取得現在時間
}

// ---------- 文字指令 ----------

const START_WORDS = ['go', '開始導航']
const MY_PLACES_WORDS = ['我的地點']
const SHARE_LOCATION_WORDS = ['分享位置']
const GUIDE_WORDS = ['使用說明', '說明', 'help']

// 「轉乘站 台北車站」或「慣用轉乘站：台北車站」，(.*) 會取出後面的站名
const TRANSFER_COMMAND = /^(?:慣用)?轉乘站(?:[\s:：]+(.*))?$/

/** 使用說明 */
function replyGuide() {
  return [flexMessage('使用說明', buildGuideBubble())]
}

/** 說明怎麼分享位置，並附上按鈕 */
function replyShareHint() {
  return [textMessage(TEXT.shareHint, locationQuickReply())]
}

/** 處理使用者輸入的文字；不是指令的話，就當作要搜尋的地點 */
async function handleText(userId, originalText, deps) {
  const text = originalText.trim() // 去掉前後的空白
  const lowerText = text.toLowerCase() // 變成小寫，輸入 GO 或 Help 也看得懂
  if (text === '') return []

  if (START_WORDS.includes(lowerText)) return navigation.showSavedPlaces(userId, deps)
  if (MY_PLACES_WORDS.includes(text)) return places.showMyPlaces(userId, deps)
  if (SHARE_LOCATION_WORDS.includes(text)) return replyShareHint()
  if (GUIDE_WORDS.includes(lowerText)) return replyGuide()

  const transferMatch = TRANSFER_COMMAND.exec(text)
  if (transferMatch) {
    const stationName = transferMatch[1]?.trim() // 只輸入「轉乘站」時沒有站名
    return places.askTransfer(stationName)
  }
  return places.searchAndAsk(userId, text, deps)
}

// ---------- 按鈕 ----------

/** 圖文選單的按鈕 */
function handleMenu(userId, name, deps) {
  if (name === 'go') return navigation.showSavedPlaces(userId, deps)
  if (name === 'places') return places.showMyPlaces(userId, deps)
  if (name === 'share') return replyShareHint()
  return []
}

/**
 * 處理按鈕。每個按鈕都帶著一段文字，用冒號分開，例如 pick_plan:a1b2c3d4:2
 *   第一個是動作名稱，後面是需要的資料
 */
async function handlePostback(userId, data, deps) {
  const [action, first, second] = data.split(':')
  switch (action) {
    case 'menu': // 圖文選單
      return handleMenu(userId, first, deps)
    case 'start_nav': // 選目的地。first 是 home、company 或 other
      return navigation.startNavigation(userId, first, deps)
    case 'pick_plan': // 選方案。first 是這組方案的編號，second 是第幾個
      return navigation.pickPlan(userId, first, Number(second), deps)
    case 'refresh': // 更新到站時間
      return navigation.refreshRealtime(userId, deps)
    case 'change_place': // 變更地點
      return places.askPlaceInput()
    case 'pick_dest': // 從搜尋結果選地點。first 是搜尋的編號，second 是第幾個
      return places.pickDestination(userId, first, Number(second), deps)
    case 'research': // 搜尋結果都不是，重新輸入
      return places.research(userId, deps)
    case 'save_place': // 儲存地點。first 是待儲存地點的編號，second 是要存到哪裡
      return places.savePlace(userId, first, second, deps)
    case 'set_transfer': // 設定轉乘站。first 是哪個地點，second 是捷運站號
      return places.setTransfer(userId, first, second, deps)
    default:
      return [] // 不認得的按鈕就不回覆
  }
}

// ---------- 對外提供的函式 ----------

/**
 * 處理一個 LINE 事件
 * @param {object} event LINE 傳來的事件
 * @param {object} [overrides] 測試時用來替換 store、now、maas、geocode、realtime
 * @returns {Promise<object[]>} 要回覆的訊息，空陣列代表不回覆
 */
export async function handleEvent(event, overrides = {}) {
  const deps = { ...DEFAULT_DEPS, ...overrides } // 同名的欄位，後面的會蓋過前面的
  const userId = event.source?.userId
  if (!userId) return [] // 不知道是誰傳的，無法處理

  if (event.type === 'follow') {
    return [textMessage(TEXT.welcome), ...replyGuide()] // 加入好友或解除封鎖
  }
  if (event.type === 'postback') {
    return handlePostback(userId, event.postback.data, deps)
  }
  if (event.type !== 'message') return []

  const message = event.message
  if (message.type === 'text') {
    return handleText(userId, message.text, deps)
  }
  if (message.type === 'location') {
    const origin = { lat: message.latitude, lon: message.longitude }
    return navigation.onLocation(userId, origin, deps)
  }
  // 圖片、貼圖、影片、語音、檔案等
  return [textMessage(TEXT.unsupported, locationQuickReply())]
}
