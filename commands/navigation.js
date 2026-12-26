// 導航：從選目的地到搭完最後一段車
//
// 流程：
//   1. 選目的地（startNavigation）
//   2. 10 分鐘內分享位置（onLocation），機器人列出最多 3 個方案
//   3. 選方案（pickPlan），機器人回覆第一段車的到站資訊
//   4. 換車時再分享一次位置（onLocation）
//        在方案的某一站附近   → 回覆那一段車的到站資訊
//        不在方案的任何站附近 → 重新規劃
//   5. 12 小時沒有再分享位置，就當作已經抵達
//
// 導航狀態（nav）存在使用者資料裡，欄位有：
//   slot 目的地是哪個欄位、dest 目的地、expiresAt 什麼時候過期、
//   stage 目前的階段（await_location 等待位置、choosing 選方案中、navigating 導航中）、
//   plans 列出的方案、setId 這組方案的編號、
//   plan 選定的方案、planNo 選定的是第幾個、segIndex 目前在第幾段車

import { randomUUID } from 'node:crypto'
import { metersBetween, estimateWalkMinutes } from '../utils/distance.js'
import { getTransitSegments } from '../utils/planFormat.js'
import { formatQueryTime } from '../utils/queryTime.js'
import { omit } from '../utils/userStore.js'
import { flexMessage } from '../templates/flex.js'
import { buildSavedPlacesBubble, PLACE_SLOTS, findSlotLabel } from '../templates/places.js'
import { buildPlanCarousel } from '../templates/plan.js'
import { findPlans } from './routePlanning.js'
import { replySegment, findOtherFirstBuses } from './segmentReply.js'
import {
  TEXT,
  textMessage,
  locationMessage,
  locationQuickReply,
  withQuickReply,
} from './messages.js'

export const FIRST_LOCATION_MS = 10 * 60 * 1000 // 選目的地後，10 分鐘內要分享位置
export const ARRIVAL_MS = 12 * 60 * 60 * 1000 // 12 小時沒有新的位置，就當作已經抵達

const MAX_WALK_MINUTES = 10 // 走路 10 分鐘內會到，就不用搭車

// 離上車站 500 公尺內，算是在這一站
// 捷運站的座標是車站中心，出口可能離中心 300 公尺以上，所以不能設太小
const NEAR_STOP_METERS = 500

// 離公車站牌 100 公尺內，算是已經在站牌，不用再傳站牌位置
const AT_STOP_METERS = 100

// ---------- 小工具 ----------

/** 取得還沒過期的導航狀態，沒有在導航時回傳 null */
async function getActiveNav(userId, { store, now }) {
  const state = await store.getState(userId)
  if (!state.nav || state.nav.expiresAt <= now()) return null
  return state.nav
}

/** 修改導航狀態，changes 是要更新的欄位，其他欄位不變 */
function updateNav(userId, { store }, changes) {
  return store.updateState(userId, (state) => ({
    ...state,
    nav: { ...state.nav, ...changes },
  }))
}

/** 是不是已經在站牌旁邊 */
function isAtStop(origin, stop) {
  return metersBetween(origin, stop) <= AT_STOP_METERS
}

/** 走路就能到的回覆：目的地的位置和步行時間 */
function replyWalk(destination, minutes) {
  const messages = [
    locationMessage(destination.name, destination.address, destination.lat, destination.lon),
    textMessage(TEXT.walkOnly(destination.name, minutes)),
  ]
  return withQuickReply(messages, locationQuickReply())
}

/** 回覆選定方案中，某一段車的到站資訊 */
function replyPlanSegment(nav, segmentIndex, atStop, deps) {
  // 還在第一段時，才列出其他方案的公車；已經上路就不能改方案了
  const isFirstSegment = segmentIndex === 0
  const others = isFirstSegment && nav.planNo ? findOtherFirstBuses(nav, nav.planNo) : []
  return replySegment(nav.plan.segments[segmentIndex], deps, {
    atStop: atStop,
    planNumber: nav.planNo,
    others: others,
  })
}

// ---------- 選目的地 ----------

/**
 * 顯示「我的目的地」卡片，一個地點都沒有設定時，提示要先設定
 * @param {string} [intro] 要在卡片前面多說的一句話
 */
export async function showSavedPlaces(userId, { store }, intro) {
  const places = await store.getPlaces(userId)
  const hasAnyPlace = PLACE_SLOTS.some((slot) => places[slot.key])
  if (!hasAnyPlace) return [textMessage(TEXT.noPlaces)]

  const messages = []
  if (intro) messages.push(textMessage(intro))
  messages.push(flexMessage('我的目的地', buildSavedPlacesBubble(places)))
  return messages
}

/** 按了某個地點的「開始導航」，請使用者分享位置 */
export async function startNavigation(userId, slot, { store, now }) {
  const label = findSlotLabel(slot)
  const places = await store.getPlaces(userId)
  const destination = places[slot]
  if (!label || !destination) return [textMessage(TEXT.slotEmpty(label ?? '這個地點'))]

  // 整個換成新的導航狀態，不留下上一次的方案
  const nav = {
    slot: slot,
    dest: destination,
    stage: 'await_location',
    expiresAt: now() + FIRST_LOCATION_MS,
  }
  await store.updateState(userId, (state) => ({ ...state, nav: nav }))
  return [textMessage(TEXT.navStart(destination.name), locationQuickReply())]
}

// ---------- 收到位置 ----------

/**
 * 找出目前在方案的哪一段車，從 startIndex 開始往後找
 * 還在等車時會找到同一段；下車走到轉乘站後，會找到下一段
 * @returns {number} 第幾段（從 0 開始），都不在附近時是 -1
 */
function findNearbySegment(segments, origin, startIndex) {
  for (let i = startIndex; i < segments.length; i++) {
    if (metersBetween(origin, segments[i].board) <= NEAR_STOP_METERS) return i
  }
  return -1
}

/**
 * 只留下導航需要的方案資料，因為 Google 試算表一格最多只能存 5 萬字
 * 不會儲存使用者的座標，只記住「是不是已經在第一段的站牌」
 */
function createSavedPlan(plan, origin) {
  const segments = getTransitSegments(plan) // 步行的部分用不到
  return {
    totalMinutes: plan.totalMinutes,
    segments: segments,
    atStop: isAtStop(origin, segments[0]?.board),
  }
}

/** 規劃方案，並回覆方案卡 */
async function replyPlans(userId, origin, nav, isReplan, deps) {
  const { store, now } = deps

  let result
  try {
    const places = await store.getPlaces(userId)
    result = await findPlans(origin, nav, places, deps)
  } catch {
    return [textMessage(TEXT.routeFailed, locationQuickReply())]
  }
  if (result.noService) return [textMessage(TEXT.noService)]
  if (result.plans.length === 0) return [textMessage(TEXT.noRoute)]

  const setId = randomUUID().slice(0, 8) // 按到舊卡片時，編號會不一樣，就知道已經過期
  await updateNav(userId, deps, {
    stage: 'choosing',
    plan: null,
    planNo: null,
    plans: result.plans.map((plan) => createSavedPlan(plan, origin)),
    setId: setId,
    expiresAt: now() + ARRIVAL_MS,
  })

  const planCards = buildPlanCarousel(result.plans, {
    destName: nav.dest.name,
    queryTime: formatQueryTime(new Date(now())),
    setId: setId,
  })
  const messages = []
  if (isReplan) messages.push(textMessage(TEXT.offPlan))
  messages.push(flexMessage(`前往 ${nav.dest.name} 的方案`, planCards))
  return messages
}

/** 收到使用者分享的位置 */
export async function onLocation(userId, origin, deps) {
  const { store, now } = deps
  const nav = await getActiveNav(userId, deps)

  // 沒有在導航：請使用者先選目的地，不會儲存位置
  if (!nav) {
    await store.updateState(userId, (state) => omit(state, 'nav'))
    return showSavedPlaces(userId, deps, TEXT.pickDestFirst)
  }

  // 走路就能到：不用規劃路線（MaaS 一定會安排搭車，不會叫你走路）
  const walkMinutes = estimateWalkMinutes(origin, nav.dest)
  if (walkMinutes <= MAX_WALK_MINUTES) {
    await updateNav(userId, deps, { stage: 'navigating', expiresAt: now() + ARRIVAL_MS })
    return replyWalk(nav.dest, walkMinutes)
  }

  // 已經選好方案，而且在方案的某一站附近：回覆那一段車的到站資訊
  const hasChosenPlan = nav.stage === 'navigating' && Boolean(nav.plan)
  if (hasChosenPlan) {
    const segments = nav.plan.segments
    const segmentIndex = findNearbySegment(segments, origin, nav.segIndex ?? 0)
    if (segmentIndex !== -1) {
      await updateNav(userId, deps, { segIndex: segmentIndex, expiresAt: now() + ARRIVAL_MS })
      const atStop = isAtStop(origin, segments[segmentIndex].board)
      return replyPlanSegment(nav, segmentIndex, atStop, deps)
    }
  }

  // 還沒選方案，或是已經離開原本的方案：規劃新的方案
  return replyPlans(userId, origin, nav, hasChosenPlan, deps)
}

// ---------- 選方案 ----------

/** 按了方案卡的「選這個」。planNumber 是第幾個方案，從 1 開始；可以重新選別的方案 */
export async function pickPlan(userId, setId, planNumber, deps) {
  const nav = await getActiveNav(userId, deps)
  const isSameSet = nav !== null && nav.setId === setId
  const chosenPlan = isSameSet ? nav.plans?.[planNumber - 1] : null
  if (!chosenPlan) return [textMessage(TEXT.expired)]

  const changes = { stage: 'navigating', plan: chosenPlan, planNo: planNumber, segIndex: 0 }
  await updateNav(userId, deps, changes)

  if (chosenPlan.segments.length === 0) {
    return replyWalk(nav.dest, chosenPlan.totalMinutes) // 整趟都是步行
  }
  return replyPlanSegment({ ...nav, ...changes }, 0, chosenPlan.atStop, deps)
}

/** 按了「更新到站時間」，重新查詢目前這一段車。不需要分享位置 */
export async function refreshRealtime(userId, deps) {
  const nav = await getActiveNav(userId, deps)
  const segmentIndex = nav?.segIndex ?? 0
  const isNavigating = nav?.stage === 'navigating'
  if (!isNavigating || !nav.plan?.segments[segmentIndex]) return [textMessage(TEXT.expired)]

  await updateNav(userId, deps, { expiresAt: deps.now() + ARRIVAL_MS })
  return replyPlanSegment(nav, segmentIndex, true, deps) // true：站牌位置已經傳過，不用再傳
}
