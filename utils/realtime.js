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
import { sortPlans } from './route.js'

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

/** 公車段可搭的路線；同路線、同站牌、同方向只留一筆（例如兩條同名的 905 共用站牌） */
function busOptionsOf(seg) {
  const all = seg.busOptions?.length
    ? seg.busOptions
    : // TDX 站牌比對不到時，只能列出 MaaS 的路線名稱，沒有即時資料
      seg.routes.map((routeName) => ({ routeName, destination: '', boardUID: null }))
  const seen = new Set()
  return all.filter((o) => {
    const key = `${o.routeName}|${o.boardUID}|${o.direction}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

const boardUIDsOf = (seg) =>
  busOptionsOf(seg)
    .map((o) => o.boardUID)
    .filter(Boolean)

/** 把 TDX 到站資料對到公車段的每條路線，依到站時間排序 */
function busesFromRows(seg, rows) {
  const buses = busOptionsOf(seg).map((o) => {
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
  return buses.sort((a, b) => busOrder(a) - busOrder(b))
}

/**
 * 公車段的到站資訊（4.5 方案先搭公車）
 * @param {object} seg utils/route.js 方案中的公車段（需要 busOptions）
 * @param {{fetchEta?: Function}} deps 測試時可替換 API 呼叫
 * @returns {Promise<{stopName, queryTime, buses: Array<{route, destination, stopStatus, estimateSeconds, text}>, error: boolean}>}
 *   API 異常時 error = true，所有班次顯示「無資訊」，不中斷回覆
 */
export async function getBusRealtime(seg, deps) {
  return (await getBusRealtimeMany([seg], deps))[0]
}

/**
 * 多個公車段的到站資訊，所有站牌合併成一次查詢（同縣市一次 API 呼叫）
 * @returns {Promise<object[]>} 和 segs 同順序，格式同 getBusRealtime()
 */
export async function getBusRealtimeMany(segs, { fetchEta = fetchBusEta } = {}) {
  let rows = []
  let error = false
  const uids = [...new Set(segs.flatMap(boardUIDsOf))]
  if (uids.length > 0) {
    try {
      rows = await fetchEta(uids)
    } catch {
      error = true
    }
  }
  const queryTime = formatQueryTime()
  return segs.map((seg) => ({
    stopName: seg.board.name,
    queryTime,
    buses: busesFromRows(seg, rows),
    error,
  }))
}

/** 最快到站班次的秒數（有預估時間的才算），用來排序多張到站卡 */
export const soonestSeconds = (data) =>
  Math.min(...data.buses.map((b) => b.estimateSeconds ?? Infinity))

// ---------- 方案校正 ----------

// 第一段公車未發車、又沒有預估時間時，等車時間先以 15 分鐘估算（使用者決定）
export const NOT_DEPARTED_WAIT_MINUTES = 15

// 第一段公車全部是這些狀態時，方案目前搭不到（2 交管不停靠、3 末班已過、4 今日未營運）
const NO_SERVICE_STATUS = new Set([2, 3, 4])

/**
 * 下一班車：有預估時間的班次中最快的一班（未發車但已有預估時間的也算）
 * @returns {{route, seconds, departed: boolean} | null}
 */
function nextBusOf(buses) {
  const timed = buses
    .filter((b) => (b.stopStatus === 0 || b.stopStatus === 1) && b.estimateSeconds != null)
    .sort((a, b) => a.estimateSeconds - b.estimateSeconds)
  if (!timed.length) return null
  return {
    route: timed[0].route,
    seconds: timed[0].estimateSeconds,
    departed: timed[0].stopStatus === 0,
  }
}

/** 沒有任何班次有預估時間，但至少一條路線是未發車 */
const isNotDeparted = (buses) => buses.some((b) => b.stopStatus === 1)

/** 方案卡上第一段公車的即時狀態文字 */
function nextBusText(buses, next) {
  if (next) {
    const min = Math.floor(next.seconds / 60)
    const when = min < 1 ? '進站中' : `約 ${min} 分到站`
    return `下一班：${next.route} ${next.departed ? when : `未發車，${when}`}`
  }
  if (isNotDeparted(buses)) return `下一班：未發車（等車約 ${NOT_DEPARTED_WAIT_MINUTES} 分，估計）`
  return '下一班：無即時資訊'
}

/** 改寫第一段的等車時間，總時間跟著調整 */
function setWait(plan, seg, wait) {
  plan.totalMinutes += wait - (seg.waitMinutes ?? 0)
  seg.waitMinutes = wait
}

/**
 * 用即時到站資料校正方案（MaaS 的等車時間來自時刻表估算，可能和實際差很多）
 *   第一段大眾運輸是公車的方案：查詢上車站牌的即時到站，
 *   等車時間改為「下一班到站時間 − 走到站牌的時間」，重新計算總時間並重新排序；
 *   第一段公車全部已收班、未營運、不停靠的方案，有其他方案時拿掉
 * 只顯示倒數、不判斷趕不趕得上（交接文件核心原則）；查詢失敗時維持 MaaS 的估算
 * @returns {Promise<object[]>} 校正後的方案（會修改傳入的方案物件）
 */
export async function calibratePlans(plans, { fetchEta = fetchBusEta } = {}, dropped = []) {
  const firstBus = (p) => {
    const seg = p.segments.find((s) => s.kind !== 'walk')
    return seg?.kind === 'bus' ? seg : null
  }
  const uids = [...new Set(plans.flatMap((p) => (firstBus(p) ? boardUIDsOf(firstBus(p)) : [])))]
  if (!uids.length) return plans

  let rows
  try {
    rows = await fetchEta(uids) // 同縣市合併成一次查詢
  } catch {
    return plans
  }

  const usable = []
  const noService = []
  for (const plan of plans) {
    const seg = firstBus(plan)
    if (!seg) {
      usable.push(plan)
      continue
    }
    const buses = busesFromRows(seg, rows)
    const next = nextBusOf(buses)
    seg.nextBus = nextBusText(buses, next)
    if (next) {
      const walkBefore = plan.segments
        .slice(0, plan.segments.indexOf(seg))
        .reduce((sum, s) => sum + (s.kind === 'walk' ? s.minutes : 0), 0)
      setWait(plan, seg, Math.max(0, Math.ceil(next.seconds / 60) - walkBefore))
      seg.realtime = true
    } else if (isNotDeparted(buses)) {
      // MaaS 的第一段等車一律是 0，未發車時總時間會算得太短
      setWait(plan, seg, NOT_DEPARTED_WAIT_MINUTES)
    }
    const ended = buses.length > 0 && buses.every((b) => NO_SERVICE_STATUS.has(b.stopStatus))
    ;(ended ? noService : usable).push(plan)
  }

  if (!usable.length) return sortPlans(noService)
  for (const p of noService) dropped.push({ plan: p, reason: '第一段公車已收班或未營運' })
  return sortPlans(usable)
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
