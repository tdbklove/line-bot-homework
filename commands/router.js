// 事件分派：LINE 事件 → 對應的處理函式 → 回覆訊息陣列
import { createDefaultStore } from '../utils/userStore.js'
import { TEXT, textMessage, locationQuickReply } from './messages.js'
import * as places from './places.js'
import * as nav from './navigation.js'
import { buildGuideBubble } from '../templates/guide.js'
import { flexMessage } from '../templates/flex.js'

const defaultDeps = { store: createDefaultStore(), now: () => Date.now() }

/** 圖文選單與文字指令 */
const GO_WORDS = new Set(['go', '開始導航'])
const MY_PLACES_WORDS = new Set(['我的地點'])
const SHARE_WORDS = new Set(['分享位置'])
const GUIDE_WORDS = new Set(['使用說明', '說明', 'help'])

const TRANSFER_COMMAND = /^(?:慣用)?轉乘站(?:[\s:：]+(.*))?$/

const guide = () => [flexMessage('使用說明', buildGuideBubble())]

async function onText(userId, text, deps) {
  const t = text.trim()
  if (GO_WORDS.has(t.toLowerCase())) return nav.showSavedPlaces(userId, deps)
  if (MY_PLACES_WORDS.has(t)) return places.showMyPlaces(userId, deps)
  if (SHARE_WORDS.has(t)) return [textMessage(TEXT.shareHint, locationQuickReply())]
  if (GUIDE_WORDS.has(t.toLowerCase())) return guide()
  const transfer = t.match(TRANSFER_COMMAND)
  if (transfer) return places.askTransfer(transfer[1]?.trim())
  if (!t) return []
  return places.searchAndAsk(userId, t, deps)
}

async function onPostback(userId, data, deps) {
  const [action, a, b] = data.split(':')
  switch (action) {
    case 'menu':
      if (a === 'go') return nav.showSavedPlaces(userId, deps)
      if (a === 'places') return places.showMyPlaces(userId, deps)
      if (a === 'share') return [textMessage(TEXT.shareHint, locationQuickReply())]
      return []
    case 'start_nav':
      return nav.startNavigation(userId, a, deps)
    case 'pick_plan':
      return nav.pickPlan(userId, a, Number(b), deps)
    case 'refresh':
      return nav.refreshRealtime(userId, deps)
    case 'change_place':
      return places.askPlaceInput()
    case 'pick_dest':
      return places.pickDestination(userId, a, Number(b), deps)
    case 'research':
      return places.research(userId, deps)
    case 'save_place':
      return places.savePlace(userId, a, b, deps)
    case 'set_transfer':
      return places.setTransfer(userId, a, b, deps)
    default:
      return []
  }
}

/**
 * @param {object} event LINE webhook 事件
 * @param {object} overrides 測試時替換 store、now、maas、geocode、realtime
 * @returns {Promise<object[]>} 要回覆的訊息
 */
export async function handleEvent(event, overrides = {}) {
  const deps = { ...defaultDeps, ...overrides }
  const userId = event.source?.userId
  if (!userId) return [] // 群組等沒有 userId 的來源不處理

  // 加入好友（或解除封鎖）：歡迎訊息 + 使用說明
  if (event.type === 'follow') return [textMessage(TEXT.welcome), ...guide()]
  if (event.type === 'postback') return onPostback(userId, event.postback.data, deps)
  if (event.type !== 'message') return []

  const m = event.message
  if (m.type === 'text') return onText(userId, m.text, deps)
  if (m.type === 'location') {
    return nav.onLocation(userId, { lat: m.latitude, lon: m.longitude }, deps)
  }
  // 圖片、貼圖、影片、語音、檔案等：提示只支援文字與位置
  return [textMessage(TEXT.unsupported, locationQuickReply())]
}
