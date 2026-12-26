// 公車到站資訊：把 TDX 的資料變成「5 分」「進站中」「未發車」等文字

import { fetchBusEta } from '../services/busEta.js'
import { NO_INFO, formatQueryTime } from './queryTime.js'

// TDX 的公車狀態代碼（StopStatus）
export const BUS_STATUS = {
  NORMAL: 0, // 正常行駛
  NOT_DEPARTED: 1, // 尚未發車
  NOT_STOPPING: 2, // 交通管制，不停靠
  LAST_BUS_PASSED: 3, // 末班車已過
  NOT_OPERATING: 4, // 今天沒有行駛
}

// 狀態代碼要顯示的文字。卡片的寬度有限，最多 3 個字才不會被截斷
export const BUS_STATUS_TEXT = {
  [BUS_STATUS.NOT_DEPARTED]: '未發車',
  [BUS_STATUS.NOT_STOPPING]: '不停靠',
  [BUS_STATUS.LAST_BUS_PASSED]: '已收班',
  [BUS_STATUS.NOT_OPERATING]: '未營運',
}

/**
 * 把公車狀態變成文字
 * @param {number} stopStatus 狀態代碼
 * @param {number | null} estimateSeconds 還有幾秒到站
 */
export function busStatusText(stopStatus, estimateSeconds) {
  if (stopStatus !== BUS_STATUS.NORMAL) {
    return BUS_STATUS_TEXT[stopStatus] ?? NO_INFO
  }
  if (estimateSeconds == null) return NO_INFO // == null 代表是 null 或 undefined
  if (estimateSeconds < 60) return '進站中'
  return `${Math.floor(estimateSeconds / 60)} 分`
}

// ---------- 這一段可以搭哪些公車 ----------

/** 找出這一段可以搭的公車，重複的只留一筆 */
function getBusOptions(segment) {
  let options = segment.busOptions ?? []
  if (options.length === 0) {
    // 找不到站牌資料時，只能列出路線名稱，不會有到站時間
    options = segment.routes.map((routeName) => ({
      routeName: routeName,
      destination: '',
      boardUID: null,
    }))
  }

  const seenKeys = new Set()
  const uniqueOptions = []
  for (const option of options) {
    const key = `${option.routeName}|${option.boardUID}|${option.direction}`
    if (seenKeys.has(key)) continue
    seenKeys.add(key)
    uniqueOptions.push(option)
  }
  return uniqueOptions
}

/** 找出這一段的上車站牌編號，查詢到站時間要用 */
export function getBoardUIDs(segment) {
  const stopUIDs = getBusOptions(segment).map((option) => option.boardUID)
  return stopUIDs.filter((stopUID) => stopUID) // 去掉沒有編號的
}

// ---------- 整理到站時間 ----------

/** 從 TDX 的資料裡，找出這班公車的那一筆 */
function findEtaRow(etaRows, option) {
  return etaRows.find((row) => {
    if (row.StopUID !== option.boardUID) return false
    if (row.RouteName?.Zh_tw !== option.routeName) return false
    // 知道方向的話，方向也要一樣
    return option.direction == null || row.Direction === option.direction
  })
}

/** 排序用：快到站的排前面，沒有到站時間的排後面 */
function compareArrival(a, b) {
  return getArrivalOrder(a) - getArrivalOrder(b)
}

/** 還有幾秒到站；未發車、無資訊等當作最大的數字，排序時會在最後面 */
function getArrivalOrder(bus) {
  const hasTime = bus.stopStatus === BUS_STATUS.NORMAL && bus.estimateSeconds != null
  return hasTime ? bus.estimateSeconds : Number.MAX_SAFE_INTEGER
}

/**
 * 整理這一段每班公車的到站資訊，快到站的排前面
 * @param {object} segment 公車段
 * @param {object[]} etaRows TDX 的到站資料
 * @returns {Array<{route, destination, stopStatus, estimateSeconds, text}>}
 */
export function createBusList(segment, etaRows) {
  const buses = getBusOptions(segment).map((option) => {
    const row = findEtaRow(etaRows, option)
    const stopStatus = row?.StopStatus ?? null
    const estimateSeconds = row?.EstimateTime ?? null
    return {
      route: option.routeName,
      destination: option.destination ? `往 ${option.destination}` : '',
      stopStatus: stopStatus,
      estimateSeconds: estimateSeconds,
      text: row ? busStatusText(stopStatus, estimateSeconds) : NO_INFO,
    }
  })
  return buses.sort(compareArrival)
}

/** 最快到站的公車還有幾秒，都沒有到站時間時是 Infinity（無限大） */
export function soonestSeconds(realtime) {
  let soonest = Infinity
  for (const bus of realtime.buses) {
    if (bus.estimateSeconds != null && bus.estimateSeconds < soonest) {
      soonest = bus.estimateSeconds
    }
  }
  return soonest
}

// ---------- 查詢 ----------

/**
 * 一次查詢好幾段公車的到站資訊，合併成一次查詢可以節省 API 次數
 * @param {object[]} segments 公車段
 * @param {{fetchEta?: Function}} [deps] 測試時代替呼叫 API 的函式
 * @returns {Promise<Array<{stopName, queryTime, buses, error: boolean}>>}
 *   順序和 segments 一樣；查詢失敗時 error 是 true，每班車都顯示「無資訊」
 */
export async function getBusRealtimeMany(segments, deps = {}) {
  const fetchEta = deps.fetchEta ?? fetchBusEta

  const stopUIDs = new Set() // Set 不會重複，同一個站牌只查一次
  for (const segment of segments) {
    for (const stopUID of getBoardUIDs(segment)) stopUIDs.add(stopUID)
  }

  let etaRows = []
  let hasError = false
  if (stopUIDs.size > 0) {
    try {
      etaRows = await fetchEta([...stopUIDs])
    } catch {
      hasError = true
    }
  }

  const queryTime = formatQueryTime()
  return segments.map((segment) => ({
    stopName: segment.board.name,
    queryTime: queryTime,
    buses: createBusList(segment, etaRows),
    error: hasError,
  }))
}

/** 查詢一段公車的到站資訊 */
export async function getBusRealtime(segment, deps) {
  const results = await getBusRealtimeMany([segment], deps)
  return results[0]
}
