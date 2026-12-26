// 查詢不常變動的資料：公車站牌、公車路線、捷運站、捷運路線
//
// 資料來自 db/index/ 資料夾裡的三個檔案（由 utils/buildIndex.js 產生），這裡只讀取，不會修改。

import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { meters } from './distance.js'

const INDEX_DIR = fileURLToPath(new URL('../db/index/', import.meta.url))
const DEFAULT_RADIUS = 300 // 沒有指定範圍時，找 300 公尺內的站牌

// ---------- 載入資料 ----------

let savedData = null // 讀過一次就存在這裡，不用每次重新讀檔

/** 讀取一個 JSON 檔 */
function readIndexFile(filename) {
  return JSON.parse(fs.readFileSync(INDEX_DIR + filename, 'utf8'))
}

/**
 * 載入所有資料，只有第一次會真的讀檔
 * @returns {{busRoutes: Map, busStops: object, mrt: object}}
 *   busRoutes：路線編號 → 路線；busStops：站牌編號 → 站牌；mrt：捷運的車站、路線等資料
 */
export function load() {
  if (savedData) return savedData

  try {
    // 把路線做成 Map（像字典），之後用編號就能馬上找到
    const busRoutes = new Map()
    for (const route of readIndexFile('busRoutes.json')) {
      busRoutes.set(route.id, route)
    }
    savedData = {
      busRoutes: busRoutes,
      busStops: readIndexFile('busStops.json'),
      mrt: readIndexFile('mrt.json'),
    }
  } catch (error) {
    throw new Error(`靜態資料索引讀取失敗，請先執行 npm run build-index（${error.message}）`, {
      cause: error, // 保留原本的錯誤，方便查原因
    })
  }
  return savedData
}

// ---------- 公車站牌 ----------

/** 排序用：距離近的排前面，沒有距離的當作 0 */
function compareDistance(a, b) {
  return (a.distance ?? 0) - (b.distance ?? 0)
}

/**
 * 用站名找站牌，站名要完全一樣。同一個站名通常有好幾個站牌（馬路兩邊各一個）
 * @param {string} name 站名
 * @param {{lat?: number, lon?: number, radius?: number}} [near] 有給座標時，只找附近的站牌
 * @returns {Array<{uid, name, lat, lon, distance?}>} uid 是站牌編號，distance 是距離（公尺）
 */
export function findStopsByName(name, near = {}) {
  const { lat, lon, radius = DEFAULT_RADIUS } = near
  const hasPosition = lat != null && lon != null // != null 代表不是 null 也不是 undefined
  const busStops = load().busStops

  const result = []
  for (const uid in busStops) {
    const stop = busStops[uid]
    if (stop.name !== name) continue

    if (!hasPosition) {
      result.push({ uid: uid, ...stop })
      continue
    }
    const distance = meters(lat, lon, stop.lat, stop.lon)
    if (distance <= radius) {
      result.push({ uid: uid, ...stop, distance: Math.round(distance) })
    }
  }
  return result.sort(compareDistance)
}

/** 找出某個座標附近的所有站牌，近的排前面 */
export function findNearbyStops(lat, lon, radius = DEFAULT_RADIUS) {
  const busStops = load().busStops
  const result = []
  for (const uid in busStops) {
    const stop = busStops[uid]
    const distance = meters(lat, lon, stop.lat, stop.lon)
    if (distance <= radius) {
      result.push({ uid: uid, ...stop, distance: Math.round(distance) })
    }
  }
  return result.sort(compareDistance)
}

// ---------- 公車路線 ----------

let savedRouteNames = null // 整理過一次就存在這裡

/** 台北和新北有沒有這條公車路線，用來找出已經停駛的公車 */
export function hasBusRoute(routeName) {
  if (!savedRouteNames) {
    savedRouteNames = new Set()
    for (const route of load().busRoutes.values()) {
      savedRouteNames.add(route.routeName)
      savedRouteNames.add(route.subRouteName) // 例如「624綠野香坡」這種支線名稱
    }
  }
  return savedRouteNames.has(routeName)
}

/** 從上車站往後找第一個可以下車的站，回傳它是第幾站；找不到時是 -1 */
function findAlightIndex(route, boardIndex, alightUIDs) {
  for (let i = boardIndex + 1; i < route.stops.length; i++) {
    if (alightUIDs.includes(route.stops[i])) return i
  }
  return -1
}

/**
 * 找出不用轉乘、可以從上車站直接搭到下車站的公車
 *
 * route.stops 是這條路線依序經過的站牌，下車站要排在上車站後面才搭得到。
 * 反方向的公車順序相反，所以會自動被排除。
 *
 * @param {string[]} boardUIDs 可以上車的站牌編號
 * @param {string[]} alightUIDs 可以下車的站牌編號
 * @returns {Array<{routeId, routeName, subRouteName, direction, destination, boardUID, alightUID, stopCount}>}
 *   direction 是去程或回程、destination 是終點站、stopCount 是要搭幾站；站數少的排前面
 */
export function findBusRoutesBetween(boardUIDs, alightUIDs) {
  const { busStops, busRoutes } = load()
  const bestByRoute = new Map() // 路線編號 → 站數最少的搭法

  for (const boardUID of boardUIDs) {
    const routeIds = busStops[boardUID]?.routes ?? [] // 會經過這個站牌的路線
    for (const routeId of routeIds) {
      const route = busRoutes.get(routeId)
      const boardIndex = route.stops.indexOf(boardUID)
      const alightIndex = findAlightIndex(route, boardIndex, alightUIDs)
      if (alightIndex === -1) continue // 這條路線到不了

      const stopCount = alightIndex - boardIndex
      const currentBest = bestByRoute.get(routeId)
      if (currentBest && currentBest.stopCount <= stopCount) continue // 原本的比較好

      bestByRoute.set(routeId, {
        routeId: routeId,
        routeName: route.routeName,
        subRouteName: route.subRouteName,
        direction: route.direction,
        destination: route.destination,
        boardUID: boardUID,
        alightUID: route.stops[alightIndex],
        stopCount: stopCount,
      })
    }
  }

  const result = [...bestByRoute.values()]
  return result.sort((a, b) => a.stopCount - b.stopCount)
}

// ---------- 捷運站 ----------
// 每個捷運站都有站號，例如大坪林是 G04（松山新店線）和 Y07（環狀線），英文字母代表路線

/**
 * 統一捷運站名的寫法：去掉前面的「捷運」和後面的「站」
 * 「捷運大坪林站」和「大坪林」都會變成「大坪林」
 */
export function normalizeMrtName(name) {
  const withoutPrefix = name.replace(/^捷運/, '')
  // (?<!車) 的意思是前面不能是「車」，因為「台北車站」的「站」是站名的一部分，不能去掉
  return withoutPrefix.replace(/(?<!車)站$/, '')
}

/** 用站名找站號，轉乘站會有好幾個，例如大坪林是 ['G04', 'Y07'] */
export function findMrtStationIDs(name) {
  const stations = load().mrt.stations
  const targetName = normalizeMrtName(name)
  const stationIDs = []
  for (const stationID in stations) {
    if (stations[stationID].name === targetName) stationIDs.push(stationID)
  }
  return stationIDs
}

/** 用站號找車站資料（站名、路線、座標），找不到時回傳 null */
export function getMrtStation(stationID) {
  return load().mrt.stations[stationID] ?? null
}

/** 某個座標離最近的捷運站有幾公尺，不包含機場捷運 */
export function metersToMrt({ lat, lon }) {
  let shortest = Infinity // Infinity 是無限大，第一次比較一定會被換掉
  for (const station of Object.values(load().mrt.stations)) {
    const distance = meters(lat, lon, station.lat, station.lon)
    if (distance < shortest) shortest = distance
  }
  return shortest
}

/** 捷運站附近的公車站牌編號 */
export function getBusStopsNearMrt(stationID) {
  return load().mrt.busLinks[stationID] ?? []
}

// ---------- 捷運路線 ----------

/** 用路線代號找路線的名稱和顏色，例如 G 是松山新店線；找不到時回傳 null */
export function getMrtLine(lineID) {
  return load().mrt.lines[lineID] ?? null
}

/** 用路線名稱找代號，例如「松山新店線」是 G；找不到（例如機場捷運）時回傳 null */
export function findMrtLineID(lineName) {
  const lines = load().mrt.lines
  for (const lineID in lines) {
    if (lines[lineID].name === lineName) return lineID
  }
  return null
}

let savedNeighbors = null // 整理過一次就存在這裡

/**
 * 整理每個捷運站的隔壁站
 * @returns {object} 站號 → [{ to: 隔壁站的站號, line: 路線 }]
 */
function getNeighborMap() {
  if (savedNeighbors) return savedNeighbors

  savedNeighbors = {}
  // edges 的每一筆是 [站號, 隔壁站的站號, 路線]
  for (const [stationA, stationB, line] of load().mrt.edges) {
    if (!savedNeighbors[stationA]) savedNeighbors[stationA] = []
    if (!savedNeighbors[stationB]) savedNeighbors[stationB] = []
    savedNeighbors[stationA].push({ to: stationB, line: line })
    savedNeighbors[stationB].push({ to: stationA, line: line })
  }
  return savedNeighbors
}

/** 找出同一條路線上的隔壁站，回傳站號 */
export function getMrtLineNeighbors(stationID, line) {
  const neighbors = getNeighborMap()[stationID] ?? []
  const sameLine = neighbors.filter((neighbor) => neighbor.line === line)
  return sameLine.map((neighbor) => neighbor.to)
}

/**
 * 計算同一條路線上，兩站之間要搭幾站
 *
 * 做法是從起點一圈一圈往外找：先找隔壁站（1 站），再找隔壁的隔壁（2 站），直到找到終點。
 *
 * @returns {number | null} 站數，同一站是 0；這條路線到不了時是 null
 */
export function mrtHops(line, fromID, toID) {
  const hopsTo = { [fromID]: 0 } // 站號 → 從起點過去要幾站。[fromID] 是用變數當欄位名稱
  const waiting = [fromID] // 等著往外找的車站

  while (waiting.length > 0) {
    const stationID = waiting.shift() // shift() 會拿走第一個
    for (const neighborID of getMrtLineNeighbors(stationID, line)) {
      if (hopsTo[neighborID] !== undefined) continue // 已經找過了
      hopsTo[neighborID] = hopsTo[stationID] + 1
      waiting.push(neighborID)
    }
  }
  return hopsTo[toID] ?? null
}

/**
 * 計算一趟捷運總共經過幾站，包含起點
 * @param {Array<{line: string, from: string, to: string}>} legs 每一段的路線和上下車站號
 * @returns {number | null} 站數；有任何一段到不了時是 null
 */
export function countMrtStations(legs) {
  let total = 1 // 起點也算一站
  for (const leg of legs) {
    const hops = mrtHops(leg.line, leg.from, leg.to)
    if (hops === null) return null
    total += hops
  }
  return total
}
