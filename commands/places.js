// 地點設定
//   輸入地點 → 查詢 → （多筆時）選候選 → 選住家/公司/其他 → 儲存
import { randomUUID } from 'node:crypto'
import { searchPlace } from '../utils/placeQuery.js'
import { omit } from '../utils/userStore.js'
import { buildMyPlacesBubble, buildDestinationBubble, PLACE_SLOTS } from '../templates/places.js'
import { flexMessage } from '../templates/flex.js'
import { findMrtStationIDs, getMrtStation } from '../utils/staticData.js'
import { TEXT, textMessage, slotQuickReply, transferQuickReply } from './messages.js'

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
 * 導航中輸入文字也一律當作地點查詢，不影響導航狀態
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

const CLEAR_WORDS = new Set(['取消', '清除', '無'])

/** 文字指令「轉乘站 <站名>」：詢問要用在哪個地點 */
export function askTransfer(name) {
  if (!name) return [textMessage(TEXT.askTransfer)]
  if (CLEAR_WORDS.has(name)) return [textMessage(TEXT.askTransferSlot(), transferQuickReply(''))]
  const id = findMrtStationIDs(name.replace('臺', '台'))[0]
  if (!id) return [textMessage(TEXT.transferNotFound(name))]
  return [textMessage(TEXT.askTransferSlot(getMrtStation(id).name), transferQuickReply(id))]
}

/** 快速回覆選地點：set_transfer:<slot>:<站號，空白代表取消> */
export async function setTransfer(userId, slot, stationID, { store }) {
  const label = slotLabel(slot)
  if (!label) return [textMessage(TEXT.expired)]
  const place = (await store.getPlaces(userId))[slot]
  if (!place) return [textMessage(TEXT.slotEmpty(label))]

  // 轉乘站跟著地點存；地點換掉時一起清除
  const name = stationID ? getMrtStation(stationID)?.name : null
  if (stationID && !name) return [textMessage(TEXT.expired)]
  const { transfer: _old, ...rest } = place // eslint-disable-line no-unused-vars
  await store.setPlace(userId, slot, name ? { ...rest, transfer: name } : rest)
  return [textMessage(name ? TEXT.transferSaved(label, name) : TEXT.transferCleared(label))]
}
