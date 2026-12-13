// 即時資料（交接文件第 6 節）：公車到站、捷運到站，轉成要顯示的文字
// 原則：資料缺漏時顯示「無資訊」，不得以 0 分鐘代替；每則回覆都標示查詢時間
import { fetchBusEta } from '../services/busEta.js'
import { fetchMetroArrival } from '../services/openfun.js'
import {
  findMrtStationIDs,
  getMrtStation,
  normalizeMrtName,
  mrtHops,
  getMrtLineNeighbors,
} from './staticData.js'

export const NO_INFO = '無資訊'
const UPSTREAM_STATIONS = 2 // 捷運時間線卡：上車站之前再顯示幾站

/** 查詢時間，台北時間 HH:mm:ss */
export const formatQueryTime = (date = new Date()) =>
  date.toLocaleTimeString('zh-TW', { timeZone: 'Asia/Taipei', hour12: false })

// ---------- 公車 ----------

/**
 * 6.1 公車 StopStatus（TDX 官方定義）→ 顯示文字
 * 公車卡的狀態欄寬度約 3 個中文字（md 粗體），文字一律不超過 3 個字，避免被截斷
 */
export const BUS_STATUS_TEXT = {
  1: '未發車', // 尚未發車
  2: '不停靠', // 交管不停靠
  3: '已收班', // 末班車已過
  4: '未營運', // 今日未營運
}

/**
 * TODO: StopStatus 1（未發車）有時附預估秒數（例如下一班發車後的預估），目前不顯示
 */
export function busStatusText(stopStatus, estimateSeconds) {
  if (stopStatus === 0) {
    if (estimateSeconds == null) return NO_INFO
    if (estimateSeconds < 60) return '進站中'
    return `${Math.floor(estimateSeconds / 60)} 分`
  }
  return BUS_STATUS_TEXT[stopStatus] ?? NO_INFO // 找不到班次紀錄或未知狀態
}

// 排序：有預估時間的由近到遠，其他（未發車、無資訊…）排後面
const busOrder = (b) =>
  b.stopStatus === 0 && b.estimateSeconds != null ? b.estimateSeconds : Infinity

/**
 * 公車段的到站資訊（4.5 方案先搭公車）
 * @param {object} seg utils/route.js 方案中的公車段（需要 busOptions）
 * @param {{fetchEta?: Function}} deps 測試時可替換 API 呼叫
 * @returns {Promise<{stopName, queryTime, buses: Array<{route, destination, stopStatus, estimateSeconds, text}>, error: boolean}>}
 *   API 異常時 error = true，所有班次顯示「無資訊」，不中斷回覆
 */
export async function getBusRealtime(seg, { fetchEta = fetchBusEta } = {}) {
  const all = seg.busOptions?.length
    ? seg.busOptions
    : // TDX 站牌比對不到時，只能列出 MaaS 的路線名稱，沒有即時資料
      seg.routes.map((routeName) => ({ routeName, destination: '', boardUID: null }))

  // 不同子路線可能同名且共用站牌（例如兩條 905），同路線、同站牌、同方向只留一筆
  const seen = new Set()
  const options = all.filter((o) => {
    const key = `${o.routeName}|${o.boardUID}|${o.direction}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })

  let rows = []
  let error = false
  const uids = options.map((o) => o.boardUID).filter(Boolean)
  if (uids.length > 0) {
    try {
      rows = await fetchEta(uids)
    } catch {
      error = true
    }
  }

  const buses = options.map((o) => {
    // 同站牌、同路線、同方向的那一筆；找不到就是無資訊
    const row = rows.find(
      (r) =>
        r.StopUID === o.boardUID &&
        r.RouteName?.Zh_tw === o.routeName &&
        (o.direction == null || r.Direction === o.direction),
    )
    const stopStatus = row?.StopStatus ?? null
    const estimateSeconds = row?.EstimateTime ?? null
    return {
      route: o.routeName,
      // 6.3 方向文字：往 + 終點站名（靜態站序最後一站）
      destination: o.destination ? `往 ${o.destination}` : '',
      stopStatus,
      estimateSeconds,
      text: row ? busStatusText(stopStatus, estimateSeconds) : NO_INFO,
    }
  })

  // TODO: 同路線不同公車要列出全部，還是只列前幾班（待決 #4），目前全部列出
  buses.sort((a, b) => busOrder(a) - busOrder(b))
  return { stopName: seg.board.name, queryTime: formatQueryTime(), buses, error }
}

// ---------- 捷運 ----------

/**
 * 6.2 捷運倒數 → 顯示文字
 * CountDown：mm:ss、「列車進站」、「資料擷取中」
 */
export function mrtCountdownText(countDown) {
  if (!countDown) return NO_INFO
  if (/^\d{1,2}:\d{2}$/.test(countDown)) return countDown
  if (countDown === '列車進站') return '進站中'
  return NO_INFO // 資料擷取中或其他未知狀態
}

// 站名在指定路線上的站號（板橋 → BL07 或 Y16）
const idOnLine = (name, line) =>
  findMrtStationIDs(name).find((id) => getMrtStation(id).line === line) ?? null

/**
 * 判斷列車目的地 dest 是否為「從 board 往 alight」的方向：alight 位於 board 與 dest 之間
 */
export function isSameDirection(line, board, alight, dest) {
  const total = mrtHops(line, board, dest)
  const a = mrtHops(line, board, alight)
  const b = mrtHops(line, alight, dest)
  return total != null && a != null && b != null && a > 0 && a + b === total
}

/**
 * 捷運段的到站資訊（4.5 方案先搭捷運），供時間線卡使用
 * @param {object} seg utils/route.js 方案中的捷運段
 * @param {{fetchArrival?: Function}} deps 測試時可替換 API 呼叫
 * @returns {Promise<{lineName, lineColor, destination, stations: Array<{name, text}>, queryTime, error: boolean}>}
 *   stations：上車站之前的幾站到上車站（依行駛順序，最後一個是上車站），每站顯示往同方向的下一班
 */
export async function getMrtRealtime(seg, { fetchArrival = fetchMetroArrival } = {}) {
  const base = {
    lineName: seg.lineName,
    lineColor: seg.lineColor,
    destination: '',
    stations: [{ name: seg.board.name, text: NO_INFO }],
    queryTime: formatQueryTime(),
    error: false,
  }

  const board = seg.board.id ?? idOnLine(seg.board.name, seg.line)
  const alight = seg.alight.id ?? idOnLine(seg.alight.name, seg.line)
  if (!seg.line || !board || !alight) return base // 機場捷運等無資料路線

  let rows
  try {
    rows = await fetchArrival()
  } catch {
    return { ...base, error: true }
  }

  // 這個站往同方向的列車（OpenFun 站名有「站」，同名站會混有其他路線，用目的地所在路線區分）
  const arrivalAt = (stationID) => {
    const name = getMrtStation(stationID).name
    return rows.find((r) => {
      if (normalizeMrtName(r.StationName) !== name) return false
      const dest = idOnLine(normalizeMrtName(r.DestinationName), seg.line)
      return dest && isSameDirection(seg.line, stationID, alight, dest)
    })
  }

  // 上車站往回推幾站（離下車站越來越遠的方向）
  const stationIDs = [board]
  for (let i = 0; i < UPSTREAM_STATIONS; i++) {
    const cur = stationIDs[0]
    const prev = getMrtLineNeighbors(cur, seg.line).find(
      (n) => mrtHops(seg.line, n, alight) > mrtHops(seg.line, cur, alight),
    )
    if (!prev) break
    stationIDs.unshift(prev)
  }

  const boardRow = arrivalAt(board)
  return {
    ...base,
    destination: boardRow ? `往 ${normalizeMrtName(boardRow.DestinationName)}` : '',
    stations: stationIDs.map((id) => {
      const row = arrivalAt(id)
      return { name: getMrtStation(id).name, text: mrtCountdownText(row?.CountDown) }
    }),
  }
}

/**
 * 方案第一段大眾運輸的即時資訊（4.5 / 4.6）
 * @returns {Promise<{kind: 'bus' | 'mrt' | 'walk', segment: object | null, data: object | null}>}
 */
export async function getFirstSegmentRealtime(plan, deps = {}) {
  const seg = plan.segments.find((s) => s.kind !== 'walk')
  if (!seg) return { kind: 'walk', segment: null, data: null }
  if (seg.kind === 'mrt')
    return { kind: 'mrt', segment: seg, data: await getMrtRealtime(seg, deps) }
  return { kind: 'bus', segment: seg, data: await getBusRealtime(seg, deps) }
}
