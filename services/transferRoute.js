// 慣用轉乘站：分段查詢路線，再接成一條
//
// MaaS 查整趟路線時，常常不會給「搭捷運到某一站再轉公車」這種走法，
// 但是分開查「起點 → 轉乘站」和「轉乘站 → 終點」都查得到，所以在這裡自己接起來。
//
// 完整的走法有三段：
//   起點 →（公車）→ 出發地的轉乘站 →（捷運）→ 目的地的轉乘站 →（公車）→ 終點
// 只設定其中一個轉乘站時，就只有兩段。

import {
  requestRoutes,
  getTransitSections,
  isMrtSection,
  BUS_AND_MRT,
  MRT_ONLY,
  EXTRA_QUERY,
} from './maasRequest.js'
import { meters } from '../utils/distance.js'
import { metersToMrt, normalizeMrtName } from '../utils/staticData.js'

const ONE_MINUTE = 60 * 1000
const TAIWAN_TIME_OFFSET = 8 * 60 * ONE_MINUTE // 台灣比標準時間（UTC）快 8 小時

const NEAR_STATION_METERS = 800 // 離車站 800 公尺內，算是在車站附近
const WALK_LIMIT = 15 // 每一段的起點和終點，最多各走 15 分鐘
const STATION_WALK_LIMIT = 5 // 搭捷運到轉乘站時，下車後最多走 5 分鐘
const MAX_LATE_TIME = 10 * ONE_MINUTE // 捷運班次剛開走 10 分鐘內，可以改搭下一班

// ---------- 時間換算 ----------
// Render 的主機用的是標準時間，不是台灣時間，所以要自己指定時區

/** 把「2026-12-24T17:40:00」變成毫秒，方便計算 */
function toMilliseconds(timeText) {
  const withoutZone = timeText.slice(0, 19) // 只留前 19 個字，去掉後面的時區
  return Date.parse(`${withoutZone}+08:00`) // +08:00 是台灣時區
}

/** 把毫秒變回「2026-12-24T17:40:00」 */
function toTimeText(milliseconds) {
  return new Date(milliseconds + TAIWAN_TIME_OFFSET).toISOString().slice(0, 19)
}

// ---------- 檢查路線 ----------

/** 這條路線是不是一開始就搭捷運 */
function startsWithMrt(route) {
  const transitSections = getTransitSections(route)
  return isMrtSection(transitSections[0])
}

/** 這條路線最後是不是搭捷運，而且真的在指定的車站下車 */
function arrivesByMrtAt(route, station) {
  const lastSection = getTransitSections(route).at(-1) // at(-1) 是最後一個
  if (!isMrtSection(lastSection)) return false
  const stationName = normalizeMrtName(lastSection.arrival?.place?.name ?? '')
  return stationName === station.name
}

// ---------- 決定要分成哪幾段 ----------

/** 起點是不是已經在這個車站附近 */
function isNearStation(origin, station) {
  return meters(origin.lat, origin.lon, station.lat, station.lon) <= NEAR_STATION_METERS
}

/** 決定要不要先到出發地的轉乘站，不需要時回傳 null */
function chooseBoardStation(origin, boardStation, transferStation) {
  if (!boardStation) return null
  if (isNearStation(origin, boardStation)) return null // 已經在那一站了
  if (transferStation && boardStation.name === transferStation.name) return null // 兩邊是同一站
  return boardStation
}

/**
 * 決定要查哪幾段路
 * @returns {Array<{from, to, transit?, lastWalkLimit?, isAcceptable?}>}
 *   isAcceptable 是檢查路線合不合格的函式；不需要用到轉乘站時，回傳空陣列
 */
function planLegs(origin, destination, { via: transferStation, boardAt }) {
  // 已經在目的地的轉乘站附近，直接查整趟就好
  if (transferStation && isNearStation(origin, transferStation)) return []

  const boardStation = chooseBoardStation(origin, boardAt, transferStation)
  if (!transferStation && !boardStation) return []

  const legs = []
  if (boardStation) {
    legs.push({ from: origin, to: boardStation })
  }

  if (!transferStation) {
    // 只有出發地的轉乘站：到那一站後要搭捷運
    legs.push({ from: boardStation, to: destination, isAcceptable: startsWithMrt })
    return legs
  }

  // 已經在捷運站（或附近）就只查捷運；離捷運站太遠時，可以先搭公車過去
  const canWalkToMrt = boardStation !== null || metersToMrt(origin) <= NEAR_STATION_METERS
  legs.push({
    from: boardStation ?? origin,
    to: transferStation,
    transit: canWalkToMrt ? MRT_ONLY : BUS_AND_MRT,
    lastWalkLimit: STATION_WALK_LIMIT,
    isAcceptable: (route) => arrivesByMrtAt(route, transferStation),
  })
  legs.push({ from: transferStation, to: destination })
  return legs
}

// ---------- 挑選每一段的班次 ----------

/**
 * 算出搭這條路線的出發和到達時間
 * MaaS 有時會給幾分鐘前已經開走的班次，這時假設改搭下一班，時間往後延
 */
function createCandidate(route, readyTime) {
  const startTime = toMilliseconds(route.start_time)
  const endTime = toMilliseconds(route.end_time)
  const lateTime = Math.max(0, readyTime - startTime) // 晚了多久，沒有晚就是 0
  return {
    route: route,
    lateTime: lateTime,
    startTime: startTime + lateTime,
    endTime: endTime + lateTime,
  }
}

/** 這個班次搭不搭得到 */
function canCatch(candidate, isFirstLeg) {
  if (isFirstLeg) return true
  if (candidate.lateTime === 0) return true
  // 已經開走的公車搭不到；捷運很快就有下一班，晚 10 分鐘內可以接受
  return startsWithMrt(candidate.route) && candidate.lateTime <= MAX_LATE_TIME
}

/** 從查到的路線中，選出最早到達的；都不合格時回傳 null */
function chooseEarliest(routes, leg, readyTime, isFirstLeg) {
  let best = null
  for (const route of routes) {
    if (leg.isAcceptable && !leg.isAcceptable(route)) continue

    const candidate = createCandidate(route, readyTime)
    if (!canCatch(candidate, isFirstLeg)) continue

    if (best === null || candidate.endTime < best.endTime) best = candidate
  }
  return best
}

// ---------- 接成一條路線 ----------

/** 依序查詢每一段並接起來；有任何一段接不上就回傳 null */
async function connectLegs(legs, now, tools) {
  let readyTime = now // 可以開始搭下一段的時間
  let startTime = null // 整趟的出發時間
  const sections = []

  for (const leg of legs) {
    const isFirstLeg = startTime === null
    const options = {
      ...EXTRA_QUERY,
      walkLimit: WALK_LIMIT,
      lastWalkLimit: leg.lastWalkLimit,
      transit: leg.transit,
    }
    if (!isFirstLeg) {
      options.departTime = toTimeText(readyTime) // 從上一段到達的時間開始查
    }

    const result = await requestRoutes(leg.from, leg.to, options, tools)
    const best = chooseEarliest(result.routes, leg, readyTime, isFirstLeg)
    if (best === null) return null

    if (isFirstLeg) {
      startTime = best.startTime
    } else {
      // 兩段之間要等車，補上一段等待時間（單位是秒）
      const waitSeconds = (best.startTime - readyTime) / 1000
      sections.push({ type: 'waiting', travelSummary: { duration: waitSeconds } })
    }
    sections.push(...best.route.sections)
    readyTime = best.endTime
  }

  // 除了第一段，每一段的起點都是轉乘站
  const stationNames = legs.slice(1).map((leg) => leg.from.name)
  return {
    via: stationNames.join('、'),
    start_time: toTimeText(startTime),
    end_time: toTimeText(readyTime),
    travel_time: (readyTime - startTime) / 1000,
    sections: sections,
  }
}

/**
 * 查詢經過慣用轉乘站的路線
 * @param {{lat, lon}} origin 起點
 * @param {{lat, lon}} destination 終點
 * @param {object} deps
 * @param {{name, lat, lon}} [deps.via] 目的地的轉乘站
 * @param {{name, lat, lon}} [deps.boardAt] 出發地的轉乘站
 * @param {Function} [deps.now] 測試時用來指定現在時間
 * @returns {Promise<object | null>} 格式和 MaaS 的路線一樣，多一個 via（轉乘站名稱）；
 *   沒有設定轉乘站或接不起來時是 null
 */
export async function findTransferRoute(origin, destination, deps) {
  const legs = planLegs(origin, destination, deps)
  if (legs.length === 0) return null

  const getNow = deps.now ?? Date.now
  try {
    return await connectLegs(legs, getNow(), deps)
  } catch {
    // 查詢失敗的原因已經記錄過了。這只是額外的走法，失敗也不影響其他方案
    return null
  }
}
