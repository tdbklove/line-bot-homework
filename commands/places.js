// 地點設定（交接文件 3.4、4.1）
//   輸入地點 → 查詢 → （多筆時）選候選 → 選住家/公司/其他 → 儲存
import { randomUUID } from 'node:crypto'
import { searchPlace } from '../utils/placeQuery.js'
import { omit } from '../utils/userStore.js'
import { buildMyPlacesBubble, buildDestinationBubble, PLACE_SLOTS } from '../templates/places.js'
import { flexMessage } from '../templates/flex.js'
import { TEXT, textMessage, slotQuickReply } from './messages.js'

const PENDING_MS = 10 * 60 * 1000 // 搜尋結果與待儲存地點 10 分鐘內有效
const newId = () => randomUUID().slice(0, 8)
const slotLabel = (key) => PLACE_SLOTS.find((s) => s.key === key)?.label

/** 我的地點卡 */
export async function showMyPlaces(userId, { store }) {
  const places = await store.getPlaces(userId)
  return [flexMessage('我的地點', buildMyPlacesBubble(places))]
}

/** 我的地點卡的「變更地點」 */
export const askPlaceInput = () => [textMessage(TEXT.askPlaceInput)]

/** 候選選定後，詢問要存到哪個欄位 */
async function askSlot(userId, place, { store, now }) {
  const id = newId()
  await store.updateState(userId, (s) => ({
    ...s,
    pendingSave: { id, place, expiresAt: now() + PENDING_MS },
  }))
  return [textMessage(TEXT.askSlot(place.name), slotQuickReply(id))]
}

/**
 * 使用者輸入文字（地點名稱、地址或 Google 地圖網址）
 * TODO: 導航中傳送文字是否一律視為更新地點（待決 #1），目前一律當作地點查詢，不影響導航狀態
 */
export async function searchAndAsk(userId, keyword, deps) {
  const { store, now, search = searchPlace } = deps
  let result
  try {
    result = await search(keyword, deps.geocode)
  } catch {
    return [textMessage(TEXT.searchFailed)]
  }

  if (result.status === 'short_url') return [textMessage(TEXT.shortUrl)]
  if (result.status === 'not_found') return [textMessage(TEXT.notFound(keyword))]
  if (result.candidates.length === 1) return askSlot(userId, result.candidates[0], deps)

  const searchId = newId()
  await store.updateState(userId, (s) => ({
    ...s,
    search: { id: searchId, candidates: result.candidates, expiresAt: now() + PENDING_MS },
  }))
  return [flexMessage('請選擇目的地', buildDestinationBubble(result.candidates, { searchId }))]
}

/** 目的地候選卡的「選這個」：pick_dest:<searchId>:<n> */
export async function pickDestination(userId, searchId, n, deps) {
  const { store, now } = deps
  const { search } = await store.getState(userId)
  const place = search?.candidates?.[n - 1]
  if (!search || search.id !== searchId || search.expiresAt < now() || !place) {
    return [textMessage(TEXT.expired)]
  }
  await store.updateState(userId, (s) => omit(s, 'search'))
  return askSlot(userId, place, deps)
}

/** 目的地候選卡的「都不是」 */
export async function research(userId, { store }) {
  await store.updateState(userId, (s) => omit(s, 'search'))
  return [textMessage(TEXT.askPlaceInput)]
}

/** 快速回覆選欄位：save_place:<pendingId>:<slot|cancel> */
export async function savePlace(userId, pendingId, slot, { store, now }) {
  const { pendingSave } = await store.getState(userId)
  if (!pendingSave || pendingSave.id !== pendingId || pendingSave.expiresAt < now()) {
    return [textMessage(TEXT.expired)]
  }
  await store.updateState(userId, (s) => omit(s, 'pendingSave'))
  if (slot === 'cancel') return [textMessage(TEXT.cancelled)]

  const label = slotLabel(slot)
  if (!label) return [textMessage(TEXT.expired)]
  const { name, address, lat, lon } = pendingSave.place
  await store.setPlace(userId, slot, { name, address, lat, lon })
  const places = await store.getPlaces(userId)
  return [
    textMessage(TEXT.saved(label, name)),
    flexMessage('我的地點', buildMyPlacesBubble(places)),
  ]
}
