// 合併相似的方案，並挑出不同的走法
//
// MaaS 常常給好幾條幾乎一樣的路線，例如只差在相鄰的站牌下車。
// 如果都列出來，三張方案卡會看起來都一樣，所以要先合併。

import { meters } from './distance.js'
import { findStopsByName, findBusRoutesBetween } from './staticData.js'
import { getTransitSegments } from './planFormat.js'

export const NEARBY_STOP_METERS = 400 // 兩個站牌相距 400 公尺內，算是相鄰的站
const STOP_MATCH_METERS = 300 // MaaS 和 TDX 的站牌座標會有一點誤差，300 公尺內同名就當作同一站

// ---------- 上下車站都一樣的方案 ----------

/** 找出某一站的所有站牌編號 */
function findStopUIDs(place) {
  const area = { lat: place.lat, lon: place.lon, radius: STOP_MATCH_METERS }
  const stops = findStopsByName(place.name, area)
  return stops.map((stop) => stop.uid)
}

/**
 * MaaS 每次只給一條公車路線，這裡補上同一站可以搭的其他公車
 * 結果放在 segment.routes（路線名稱）和 segment.busOptions（查詢到站時間用的資料）
 */
function addOtherBuses(segment) {
  const boardUIDs = findStopUIDs(segment.board)
  const alightUIDs = findStopUIDs(segment.alight)
  if (boardUIDs.length === 0 || alightUIDs.length === 0) {
    segment.busOptions = [] // 找不到站牌時，只留下 MaaS 給的那條路線
    return
  }

  segment.busOptions = findBusRoutesBetween(boardUIDs, alightUIDs)
  for (const option of segment.busOptions) {
    if (!segment.routes.includes(option.routeName)) segment.routes.push(option.routeName)
  }
}

/**
 * 上下車站都一樣的方案只留最快的，並補上可以搭的其他公車
 * 例如三條公車都是從甲站到乙站，會合併成同一個方案
 */
export function mergeSameItinerary(plans) {
  const planByKey = new Map() // 識別文字 → 最快的方案
  for (const plan of plans) {
    const existing = planByKey.get(plan.key)
    if (!existing) {
      planByKey.set(plan.key, plan)
      continue
    }
    const isFaster = plan.totalMinutes < existing.totalMinutes
    const kept = isFaster ? plan : existing
    const removed = isFaster ? existing : plan
    if (!kept.via && removed.via) kept.via = removed.via // 保留「經過慣用轉乘站」的標示
    planByKey.set(plan.key, kept)
  }

  const merged = [...planByKey.values()]
  for (const plan of merged) {
    for (const segment of plan.segments) {
      if (segment.kind === 'bus') addOtherBuses(segment)
    }
  }
  return merged
}

// ---------- 只差在相鄰站牌的方案 ----------

/** 兩個站牌是不是在附近 */
function isNearbyStop(stopA, stopB) {
  if (stopA.lat == null || stopB.lat == null) return false // 沒有座標就無法判斷
  return meters(stopA.lat, stopA.lon, stopB.lat, stopB.lon) <= NEARBY_STOP_METERS
}

/** 兩段是不是搭一樣的車：捷運看路線，公車只要有一條路線相同就算 */
function isSameRide(segmentA, segmentB) {
  if (segmentA.kind !== segmentB.kind) return false
  if (segmentA.kind === 'mrt') {
    const lineA = segmentA.line ?? segmentA.lineName
    const lineB = segmentB.line ?? segmentB.lineName
    return lineA === lineB
  }
  return segmentA.routes.some((route) => segmentB.routes.includes(route))
}

/** 兩個方案是不是每一段都搭一樣的車，只差在相鄰的站牌上下車 */
export function isNearbyVariant(planA, planB) {
  const segmentsA = getTransitSegments(planA)
  const segmentsB = getTransitSegments(planB)
  if (segmentsA.length !== segmentsB.length) return false

  for (let i = 0; i < segmentsA.length; i++) {
    const a = segmentsA[i]
    const b = segmentsB[i]
    if (!isSameRide(a, b)) return false
    if (!isNearbyStop(a.board, b.board)) return false
    if (!isNearbyStop(a.alight, b.alight)) return false
  }
  return true
}

/**
 * 只差在相鄰站牌的方案，只留最快的
 * @param {object[]} plans
 * @param {Array<{plan, reason}>} [dropped] 被拿掉的方案和原因會加到這裡，用來寫紀錄
 */
export function mergeNearbyVariants(plans, dropped = []) {
  // 先排序，快的會先被留下來
  const sortedPlans = [...plans].sort((a, b) => a.totalMinutes - b.totalMinutes)
  const kept = []
  for (const plan of sortedPlans) {
    const similarPlan = kept.find((keptPlan) => isNearbyVariant(keptPlan, plan))
    if (!similarPlan) {
      kept.push(plan)
      continue
    }
    if (!similarPlan.via && plan.via) similarPlan.via = plan.via
    dropped.push({ plan: plan, reason: '相鄰站的變化' })
  }
  return kept
}

// ---------- 挑出不同的走法 ----------

/**
 * 方案的主要走法：有捷運就看搭哪幾條捷運，沒有捷運就看第一段搭哪些公車
 * 走法一樣的方案會得到一樣的文字，例如 M:G>O 是松山新店線轉中和新蘆線
 */
export function corridorOf(plan) {
  const transitSegments = getTransitSegments(plan)
  const mrtSegments = transitSegments.filter((segment) => segment.kind === 'mrt')
  if (mrtSegments.length > 0) {
    const lines = mrtSegments.map((segment) => segment.line ?? segment.lineName)
    return `M:${lines.join('>')}`
  }

  const firstBus = transitSegments[0]
  if (!firstBus) return 'walk'
  return `B:${[...firstBus.routes].sort().join('/')}`
}

/**
 * 挑出最多幾個方案，優先選走法不同的，不夠再用走法相同的補滿
 * @param {object[]} sortedPlans 已經排好順序的方案
 * @param {number} maxCount 最多選幾個
 * @param {Array<{plan, reason}>} [dropped] 沒選上的方案和原因會加到這裡
 * @returns {object[]} 選上的方案，維持原本的順序
 */
export function pickDiverse(sortedPlans, maxCount, dropped = []) {
  const chosen = []
  const usedCorridors = []

  // 第一輪：每種走法只選排最前面的一個
  for (const plan of sortedPlans) {
    const corridor = corridorOf(plan)
    if (chosen.length < maxCount && !usedCorridors.includes(corridor)) {
      chosen.push(plan)
      usedCorridors.push(corridor)
    }
  }
  // 第二輪：還有空位，就依順序補上
  for (const plan of sortedPlans) {
    if (chosen.length < maxCount && !chosen.includes(plan)) chosen.push(plan)
  }

  for (const plan of sortedPlans) {
    if (!chosen.includes(plan)) {
      dropped.push({ plan: plan, reason: '超過 3 個方案（同一種走法）' })
    }
  }
  return sortedPlans.filter((plan) => chosen.includes(plan))
}
