// 設定常用地點和慣用轉乘站
//
// 設定地點的流程：
//   輸入地點 → 搜尋 → 找到好幾個時，選其中一個 → 選擇存成住家、公司或其他 → 儲存
//
// 設定慣用轉乘站的流程：
//   輸入「轉乘站 站名」→ 選擇要用在哪個地點 → 儲存

import { randomUUID } from 'node:crypto'
import { searchPlace } from '../utils/placeQuery.js'
import { omit } from '../utils/userStore.js'
import { findMrtStationIDs, getMrtStation } from '../utils/staticData.js'
import { flexMessage } from '../templates/flex.js'
import { buildMyPlacesBubble, buildDestinationBubble, findSlotLabel } from '../templates/places.js'
import { TEXT, textMessage, slotQuickReply, transferQuickReply } from './messages.js'

const PENDING_TIME = 10 * 60 * 1000 // 搜尋結果和還沒儲存的地點，保留 10 分鐘
const CLEAR_WORDS = ['取消', '清除', '無'] // 「轉乘站 取消」代表要取消設定

/** 產生 8 個字的編號。按到舊卡片的按鈕時，編號會對不起來，就知道已經過期 */
function createId() {
  return randomUUID().slice(0, 8)
}

// ---------- 我的地點 ----------

/** 顯示「我的地點」卡片 */
export async function showMyPlaces(userId, { store }) {
  const places = await store.getPlaces(userId)
  return [flexMessage('我的地點', buildMyPlacesBubble(places))]
}

/** 按了「變更地點」，請使用者輸入地點 */
export function askPlaceInput() {
  return [textMessage(TEXT.askPlaceInput)]
}

// ---------- 搜尋地點 ----------

/** 先記住選好的地點，再問要存成住家、公司還是其他 */
async function askSlot(userId, place, { store, now }) {
  const id = createId()
  const pendingSave = { id: id, place: place, expiresAt: now() + PENDING_TIME }
  await store.updateState(userId, (state) => ({ ...state, pendingSave: pendingSave }))
  return [textMessage(TEXT.askSlot(place.name), slotQuickReply(id))]
}

/**
 * 搜尋使用者輸入的地點（名稱、地址或 Google 地圖網址）
 * 正在導航時也可以搜尋，不會影響導航
 */
export async function searchAndAsk(userId, keyword, deps) {
  const { store, now } = deps
  const search = deps.search ?? searchPlace

  let result
  try {
    result = await search(keyword, deps.geocode)
  } catch {
    return [textMessage(TEXT.searchFailed)]
  }

  if (result.status === 'short_url') return [textMessage(TEXT.shortUrl)]
  if (result.status === 'not_found') return [textMessage(TEXT.notFound(keyword))]

  const candidates = result.candidates
  if (candidates.length === 1) return askSlot(userId, candidates[0], deps) // 只有一個，不用選

  // 有好幾個，先記住搜尋結果，再讓使用者選
  const searchId = createId()
  const searchState = {
    id: searchId,
    candidates: candidates,
    expiresAt: now() + PENDING_TIME,
  }
  await store.updateState(userId, (state) => ({ ...state, search: searchState }))
  const bubble = buildDestinationBubble(candidates, { searchId: searchId })
  return [flexMessage('請選擇目的地', bubble)]
}

/** 從搜尋結果選了第幾個地點（number 從 1 開始） */
export async function pickDestination(userId, searchId, number, deps) {
  const { store, now } = deps
  const state = await store.getState(userId)
  const search = state.search

  const isValid = search && search.id === searchId && search.expiresAt >= now()
  const place = isValid ? search.candidates[number - 1] : null // 陣列從 0 開始數，所以減 1
  if (!place) return [textMessage(TEXT.expired)]

  await store.updateState(userId, (oldState) => omit(oldState, 'search'))
  return askSlot(userId, place, deps)
}

/** 搜尋結果都不是，請使用者重新輸入 */
export async function research(userId, { store }) {
  await store.updateState(userId, (state) => omit(state, 'search'))
  return [textMessage(TEXT.askPlaceInput)]
}

/** 儲存地點。slot 是 home、company、other，或是 cancel（取消） */
export async function savePlace(userId, pendingId, slot, { store, now }) {
  const state = await store.getState(userId)
  const pendingSave = state.pendingSave

  const isValid = pendingSave && pendingSave.id === pendingId && pendingSave.expiresAt >= now()
  if (!isValid) return [textMessage(TEXT.expired)]

  await store.updateState(userId, (oldState) => omit(oldState, 'pendingSave'))
  if (slot === 'cancel') return [textMessage(TEXT.cancelled)]

  const label = findSlotLabel(slot)
  if (!label) return [textMessage(TEXT.expired)]

  // 整個換成新的地點，所以原本設定的轉乘站也會一起清除
  const { name, address, lat, lon } = pendingSave.place
  await store.setPlace(userId, slot, { name, address, lat, lon })

  const places = await store.getPlaces(userId)
  return [
    textMessage(TEXT.saved(label, name)),
    flexMessage('我的地點', buildMyPlacesBubble(places)),
  ]
}

// ---------- 慣用轉乘站 ----------

/** 輸入了「轉乘站 站名」，詢問要用在哪個地點 */
export function askTransfer(stationName) {
  if (!stationName) return [textMessage(TEXT.askTransfer)]
  if (CLEAR_WORDS.includes(stationName)) {
    return [textMessage(TEXT.askClearTransfer, transferQuickReply(''))]
  }

  const stationIDs = findMrtStationIDs(stationName.replace('臺', '台'))
  if (stationIDs.length === 0) return [textMessage(TEXT.transferNotFound(stationName))]

  // 轉乘站有好幾個站號，但站名都一樣，用第一個就好
  const stationID = stationIDs[0]
  const station = getMrtStation(stationID)
  return [textMessage(TEXT.askTransferSlot(station.name), transferQuickReply(stationID))]
}

/** 儲存慣用轉乘站，它會和地點存在一起。stationID 是空白時代表取消設定 */
export async function setTransfer(userId, slot, stationID, { store }) {
  const label = findSlotLabel(slot)
  if (!label) return [textMessage(TEXT.expired)]

  const places = await store.getPlaces(userId)
  const place = places[slot]
  if (!place) return [textMessage(TEXT.slotEmpty(label))]

  if (!stationID) {
    await store.setPlace(userId, slot, omit(place, 'transfer'))
    return [textMessage(TEXT.transferCleared(label))]
  }

  const station = getMrtStation(stationID)
  if (!station) return [textMessage(TEXT.expired)]
  await store.setPlace(userId, slot, { ...place, transfer: station.name })
  return [textMessage(TEXT.transferSaved(label, station.name))]
}
