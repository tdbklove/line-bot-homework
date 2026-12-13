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
 * 5.2 一班可達：找出從上車站牌搭到下車站牌的所有公車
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
 */
export const normalizeMrtName = (name) => name.replace(/^捷運/, '').replace(/站$/, '')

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

/** 站號查站點資料（站名、路線、座標） */
export const getMrtStation = (id) => load().mrt.stations[id] ?? null

/** 路線查名稱與顏色 */
export const getMrtLine = (lineID) => load().mrt.lines[lineID] ?? null

/** 路線名稱查路線代號，例如「松山新店線」→ G；找不到（例如機場捷運）回傳 null */
export function findMrtLineID(lineName) {
  const entry = Object.entries(load().mrt.lines).find(([, l]) => l.name === lineName)
  return entry ? entry[0] : null
}

/**
 * 兩個站號之間的轉乘時間（分鐘），沒有資料時回傳 null
 * TODO: TransferTime 單位待驗證（待決 #14），目前視為分鐘
 */
export function getMrtTransferMinutes(a, b) {
  const t = load().mrt.transfers.find(([x, y]) => (x === a && y === b) || (x === b && y === a))
  return t ? t[2] : null
}

/** 5.6 捷運站對應的公車站牌 UID */
export const getBusStopsNearMrt = (id) => load().mrt.busLinks[id] ?? []

// 建立捷運圖：站號 → [{ to, line }]（相鄰站）與 站號 → [站號]（不同站號的轉乘）
let graph = null
function mrtGraph() {
  if (graph) return graph
  const { mrt } = load()
  const ride = {}
  const walk = {}
  for (const [a, b, line] of mrt.edges) {
    ;(ride[a] ??= []).push({ to: b, line })
    ;(ride[b] ??= []).push({ to: a, line })
  }
  for (const [a, b] of mrt.transfers) {
    ;(walk[a] ??= []).push(b)
    ;(walk[b] ??= []).push(a)
  }
  graph = { ride, walk }
  return graph
}

/**
 * 5.5 捷運最少站數路線
 * 站數 = 經過的車站數（含起點），轉乘站只算一次；站數相同時轉乘較少者優先
 * 例：新店區公所 → 丹鳳 = 綠 3 站 > 環狀 11 站 > 橘 3 站 = 17 站
 * TODO: 支線（蘆洲、小碧潭、新北投）在分岔站換車未計為轉乘
 * @param {string} fromID 起點站號
 * @param {string} toID 終點站號
 * @param {{maxTransfers?: number}} options 轉乘次數上限，避免為了少幾站而多次轉乘
 * @returns {{stations: number, transfers: number, legs: Array<{line, from, to, stations}>} | null}
 *   legs[i].stations：該段經過的站數（第一段含起點）
 */
export function findMrtFewestStations(fromID, toID, { maxTransfers = Infinity } = {}) {
  const { ride, walk } = mrtGraph()
  if (!ride[fromID] || !ride[toID]) return null

  // 狀態 = 站號 + 目前搭乘的路線 + 已轉乘次數；成本 = [站數, 轉乘數]
  // 用簡單的優先佇列（資料量小，直接排序）
  const key = (n) => `${n.id}|${n.line ?? ''}|${n.transfers}`
  const start = { id: fromID, line: null, hops: 0, transfers: 0, prev: null }
  const queue = [start]
  const done = new Set()

  while (queue.length > 0) {
    queue.sort((a, b) => a.hops - b.hops || a.transfers - b.transfers)
    const cur = queue.shift()
    const k = key(cur)
    if (done.has(k)) continue
    done.add(k)

    if (cur.id === toID) return toLegs(cur)

    for (const e of ride[cur.id] ?? []) {
      const changed = cur.line !== null && cur.line !== e.line
      const transfers = cur.transfers + (changed ? 1 : 0)
      if (transfers > maxTransfers) continue
      queue.push({ id: e.to, line: e.line, hops: cur.hops + 1, transfers, prev: cur })
    }
    // 不同站號的轉乘（例如 G04 大坪林 → Y07 大坪林）不算站數
    for (const to of walk[cur.id] ?? []) {
      queue.push({ ...cur, id: to, prev: cur })
    }
  }
  return null
}

// 把搜尋結果的鏈結轉成每段路線
function toLegs(end) {
  const steps = []
  for (let n = end; n; n = n.prev) steps.unshift(n)

  const legs = []
  for (let i = 1; i < steps.length; i++) {
    const a = steps[i - 1]
    const b = steps[i]
    if (b.hops === a.hops) continue // 轉乘步行，不是搭乘
    const last = legs.at(-1)
    if (last && last.line === b.line && last.to === a.id) {
      last.to = b.id
      last.stations += 1
    } else {
      legs.push({ line: b.line, from: a.id, to: b.id, stations: 1 })
    }
  }
  if (legs.length > 0) legs[0].stations += 1 // 第一段含起點站
  return { stations: end.hops + 1, transfers: end.transfers, legs }
}

/**
 * 依站名計算最少站數路線（同名多站號時，取所有組合中最好的）
 * @returns 同 findMrtFewestStations，找不到時回傳 null
 */
export function findMrtFewestStationsByName(fromName, toName) {
  let best = null
  for (const a of findMrtStationIDs(fromName)) {
    for (const b of findMrtStationIDs(toName)) {
      const r = findMrtFewestStations(a, b)
      if (
        r &&
        (!best ||
          r.stations < best.stations ||
          (r.stations === best.stations && r.transfers < best.transfers))
      ) {
        best = r
      }
    }
  }
  return best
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
 * 計算一段捷運路線的站數（用來比較 MaaS 建議路線與最少站數路線）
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
