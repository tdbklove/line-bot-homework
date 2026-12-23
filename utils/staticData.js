// 靜態資料查詢：載入 db/index/ 的索引，提供站牌、路線、捷運站數的查詢函式
// 索引由 utils/buildIndex.js 產生；只讀不寫
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { meters } from './distance.js'

const INDEX_DIR = fileURLToPath(new URL('../db/index/', import.meta.url))

let data = null

/**
 * 載入索引（只在第一次呼叫時讀檔）
 * 找不到索引時丟出錯誤，提示先執行 npm run build-index
 */
export function load() {
  if (data) return data
  try {
    const read = (f) => JSON.parse(fs.readFileSync(INDEX_DIR + f, 'utf8'))
    const busRoutes = read('busRoutes.json')
    data = {
      busRoutes: new Map(busRoutes.map((r) => [r.id, r])),
      busStops: read('busStops.json'),
      mrt: read('mrt.json'),
    }
  } catch (error) {
    throw new Error(`靜態資料索引讀取失敗，請先執行 npm run build-index（${error.message}）`, {
      cause: error,
    })
  }
  return data
}

// ---------- 公車 ----------

/**
 * 依站名找站牌（完全相同的站名）
 * @param {string} name 站名
 * @param {{lat?: number, lon?: number, radius?: number}} near 有給座標時，只回傳半徑內的站牌
 * @returns {Array<{uid: string, name: string, lat: number, lon: number, distance?: number}>}
 */
export function findStopsByName(name, { lat, lon, radius = 300 } = {}) {
  const { busStops } = load()
  const result = []
  for (const [uid, s] of Object.entries(busStops)) {
    if (s.name !== name) continue
    if (lat != null && lon != null) {
      const d = meters(lat, lon, s.lat, s.lon)
      if (d > radius) continue
      result.push({ uid, ...s, distance: Math.round(d) })
    } else {
      result.push({ uid, ...s })
    }
  }
  return result.sort((a, b) => (a.distance ?? 0) - (b.distance ?? 0))
}

/**
 * 找座標附近的站牌，依距離由近到遠
 * @returns {Array<{uid: string, name: string, lat: number, lon: number, distance: number}>}
 */
export function findNearbyStops(lat, lon, radius = 300) {
  const { busStops } = load()
  const result = []
  for (const [uid, s] of Object.entries(busStops)) {
    const d = meters(lat, lon, s.lat, s.lon)
    if (d <= radius) result.push({ uid, ...s, distance: Math.round(d) })
  }
  return result.sort((a, b) => a.distance - b.distance)
}

/**
 * 一班可達：找出從上車站牌搭到下車站牌的所有公車
 * 同一子路線、同一方向，下車站在上車站之後（以站序陣列索引判斷，不用 StopSequence）
 * 對向站牌是不同的 StopUID，方向相反的路線會因順序不符被排除
 * @param {string[]} boardUIDs 上車站牌候選（例如同名、同路口的站牌）
 * @param {string[]} alightUIDs 下車站牌候選
 * @returns {Array<{routeId, routeName, subRouteName, direction, destination, boardUID, alightUID, stopCount}>}
 *   stopCount = 下車站索引 − 上車站索引（搭乘經過的站數）；同一子路線只留站數最少的組合
 */
export function findBusRoutesBetween(boardUIDs, alightUIDs) {
  const { busStops, busRoutes } = load()
  const alightSet = new Set(alightUIDs)
  const best = new Map()

  for (const boardUID of boardUIDs) {
    for (const routeId of busStops[boardUID]?.routes ?? []) {
      const route = busRoutes.get(routeId)
      const boardIdx = route.stops.indexOf(boardUID)
      // 從上車站之後找第一個符合的下車站
      const alightIdx = route.stops.findIndex((uid, i) => i > boardIdx && alightSet.has(uid))
      if (alightIdx === -1) continue

      const stopCount = alightIdx - boardIdx
      const old = best.get(routeId)
      if (!old || stopCount < old.stopCount) {
        best.set(routeId, {
          routeId,
          routeName: route.routeName,
          subRouteName: route.subRouteName,
          direction: route.direction,
          destination: route.destination,
          boardUID,
          alightUID: route.stops[alightIdx],
          stopCount,
        })
      }
    }
  }

  return [...best.values()].sort((a, b) => a.stopCount - b.stopCount)
}

// ---------- 捷運 ----------

/**
 * 捷運站名統一：去掉「捷運」前綴與「站」後綴（OpenFun 的站名有「站」，TDX 沒有）
 * 「台北車站」的「站」是站名的一部分，不去掉
 */
export const normalizeMrtName = (name) => name.replace(/^捷運/, '').replace(/(?<!車)站$/, '')

/**
 * 依站名找捷運站號（同名可能有多個，例如大坪林 G04、Y07）
 * @returns {string[]} 站號
 */
export function findMrtStationIDs(name) {
  const { mrt } = load()
  const key = normalizeMrtName(name)
  return Object.entries(mrt.stations)
    .filter(([, s]) => s.name === key)
    .map(([id]) => id)
}

/** 離某個位置最近的捷運站距離（公尺）；不含機場捷運 */
export const metersToMrt = ({ lat, lon }) =>
  Math.min(...Object.values(load().mrt.stations).map((s) => meters(lat, lon, s.lat, s.lon)))

/** 站號查站點資料（站名、路線、座標） */
export const getMrtStation = (id) => load().mrt.stations[id] ?? null

/** 路線查名稱與顏色 */
export const getMrtLine = (lineID) => load().mrt.lines[lineID] ?? null

/** 路線名稱查路線代號，例如「松山新店線」→ G；找不到（例如機場捷運）回傳 null */
export function findMrtLineID(lineName) {
  const entry = Object.entries(load().mrt.lines).find(([, l]) => l.name === lineName)
  return entry ? entry[0] : null
}

/** 捷運站對應的公車站牌 UID */
export const getBusStopsNearMrt = (id) => load().mrt.busLinks[id] ?? []

// 建立捷運圖：站號 → [{ to, line }]（相鄰站）
let graph = null
function mrtGraph() {
  if (graph) return graph
  const ride = {}
  for (const [a, b, line] of load().mrt.edges) {
    ;(ride[a] ??= []).push({ to: b, line })
    ;(ride[b] ??= []).push({ to: a, line })
  }
  graph = { ride }
  return graph
}

/**
 * 同一路線上兩站相距幾站（沿路線行駛），無法連通時回傳 null
 */
export function mrtHops(line, a, b) {
  const n = countMrtStations([{ line, from: a, to: b }])
  return n == null ? null : n - 1
}

/** 同一路線上的相鄰站號 */
export function getMrtLineNeighbors(id, line) {
  return (mrtGraph().ride[id] ?? []).filter((e) => e.line === line).map((e) => e.to)
}

/**
 * 計算一段捷運路線的站數
 * @param {Array<{line: string, from: string, to: string}>} legs 每段的路線與上下車站號
 * @returns {number | null} 總站數（含起點）；某段無法在該路線上連通時回傳 null
 */
export function countMrtStations(legs) {
  const { ride } = mrtGraph()
  let total = 1
  for (const leg of legs) {
    // 只沿著同一路線找最短距離
    const dist = { [leg.from]: 0 }
    const queue = [leg.from]
    while (queue.length > 0) {
      const id = queue.shift()
      for (const e of ride[id] ?? []) {
        if (e.line !== leg.line || dist[e.to] != null) continue
        dist[e.to] = dist[id] + 1
        queue.push(e.to)
      }
    }
    if (dist[leg.to] == null) return null
    total += dist[leg.to]
  }
  return total
}
