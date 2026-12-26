// 用公車的即時到站時間，修正方案的總時間
//
// MaaS 的時間是照時刻表算的，而且沒有算進第一班公車的等車時間。
// 所以要查第一班公車實際多久會到，加進總時間後重新排序。

import { fetchBusEta } from '../services/busEta.js'
import { BUS_STATUS, getBoardUIDs, createBusList } from './busRealtime.js'
import { getFirstTransit } from './planFormat.js'
import { sortPlans } from './planSort.js'

export const NOT_DEPARTED_WAIT_MINUTES = 15 // 還沒發車又沒有預估時間時，先當作要等 15 分鐘

// 這些狀態代表現在搭不到
const NO_SERVICE_STATUSES = [
  BUS_STATUS.NOT_STOPPING,
  BUS_STATUS.LAST_BUS_PASSED,
  BUS_STATUS.NOT_OPERATING,
]

/** 取得方案的第一段公車；第一段是捷運時回傳 null */
function getFirstBus(plan) {
  const firstTransit = getFirstTransit(plan)
  if (firstTransit?.kind !== 'bus') return null
  return firstTransit
}

/** 收集所有方案第一段公車的站牌編號，不重複 */
function collectStopUIDs(plans) {
  const stopUIDs = new Set()
  for (const plan of plans) {
    const firstBus = getFirstBus(plan)
    if (!firstBus) continue
    for (const stopUID of getBoardUIDs(firstBus)) stopUIDs.add(stopUID)
  }
  return [...stopUIDs]
}

// ---------- 判斷公車狀態 ----------

/** 找出最快到站的公車，都沒有預估時間時回傳 null */
function findNextBus(buses) {
  let nextBus = null
  for (const bus of buses) {
    // 還沒發車的公車，有時也會有預估時間
    const isRunning =
      bus.stopStatus === BUS_STATUS.NORMAL || bus.stopStatus === BUS_STATUS.NOT_DEPARTED
    if (!isRunning || bus.estimateSeconds == null) continue
    if (nextBus === null || bus.estimateSeconds < nextBus.estimateSeconds) nextBus = bus
  }
  return nextBus
}

/** 有沒有還沒發車的公車 */
function hasNotDeparted(buses) {
  return buses.some((bus) => bus.stopStatus === BUS_STATUS.NOT_DEPARTED)
}

/** 是不是每一班公車都搭不到了 */
function isAllEnded(buses) {
  if (buses.length === 0) return false
  return buses.every((bus) => NO_SERVICE_STATUSES.includes(bus.stopStatus))
}

/** 方案卡上顯示的文字，例如「下一班：307 約 5 分到站」 */
function describeNextBus(buses, nextBus) {
  if (nextBus) {
    const minutes = Math.floor(nextBus.estimateSeconds / 60)
    const arrivalText = minutes < 1 ? '進站中' : `約 ${minutes} 分到站`
    if (nextBus.stopStatus === BUS_STATUS.NORMAL) return `下一班：${nextBus.route} ${arrivalText}`
    return `下一班：${nextBus.route} 未發車，${arrivalText}`
  }
  if (hasNotDeparted(buses)) return `下一班：未發車（等車約 ${NOT_DEPARTED_WAIT_MINUTES} 分，估計）`
  return '下一班：無即時資訊'
}

// ---------- 修正時間 ----------

/** 走到第一個站牌要幾分鐘 */
function getWalkMinutesBefore(plan, targetSegment) {
  let minutes = 0
  for (const segment of plan.segments) {
    if (segment === targetSegment) break
    if (segment.kind === 'walk') minutes += segment.minutes
  }
  return minutes
}

/** 修改等車時間，總時間也跟著增加或減少 */
function changeWaitMinutes(plan, segment, waitMinutes) {
  const oldWaitMinutes = segment.waitMinutes ?? 0
  plan.totalMinutes += waitMinutes - oldWaitMinutes
  segment.waitMinutes = waitMinutes
}

/** 用到站資料修正一個方案 */
function updatePlan(plan, firstBus, buses) {
  const nextBus = findNextBus(buses)
  firstBus.nextBus = describeNextBus(buses, nextBus)

  if (nextBus) {
    // 公車 10 分鐘後到、走路要 3 分鐘，走到站牌後就是再等 7 分鐘
    const arrivalMinutes = Math.ceil(nextBus.estimateSeconds / 60)
    const waitMinutes = arrivalMinutes - getWalkMinutesBefore(plan, firstBus)
    changeWaitMinutes(plan, firstBus, Math.max(0, waitMinutes))
    firstBus.realtime = true // 記下這是即時資料，排序時會用到
  } else if (hasNotDeparted(buses)) {
    changeWaitMinutes(plan, firstBus, NOT_DEPARTED_WAIT_MINUTES)
  }
}

/**
 * 用即時到站時間修正所有方案，再重新排序
 * 第一班公車已經搭不到的方案會被拿掉，除非沒有其他方案
 *
 * @param {object[]} plans utils/route.js 選出的方案，內容會直接被修改
 * @param {{fetchEta?: Function}} [deps] 測試時代替呼叫 API 的函式
 * @param {Array<{plan, reason}>} [dropped] 被拿掉的方案和原因會加到這裡，用來寫紀錄
 * @returns {Promise<object[]>} 修正並排序後的方案；查詢失敗時只排序
 */
export async function calibratePlans(plans, deps = {}, dropped = []) {
  const fetchEta = deps.fetchEta ?? fetchBusEta
  const stopUIDs = collectStopUIDs(plans)
  if (stopUIDs.length === 0) return sortPlans(plans) // 沒有公車要查

  let etaRows
  try {
    etaRows = await fetchEta(stopUIDs)
  } catch {
    return sortPlans(plans) // 查不到就維持 MaaS 的時間
  }

  const usablePlans = []
  const endedPlans = [] // 第一班公車已經搭不到的方案
  for (const plan of plans) {
    const firstBus = getFirstBus(plan)
    if (!firstBus) {
      usablePlans.push(plan) // 先搭捷運的方案不用修正
      continue
    }
    const buses = createBusList(firstBus, etaRows)
    updatePlan(plan, firstBus, buses)
    if (isAllEnded(buses)) {
      endedPlans.push(plan)
    } else {
      usablePlans.push(plan)
    }
  }

  if (usablePlans.length === 0) return sortPlans(endedPlans)
  for (const plan of endedPlans) {
    dropped.push({ plan: plan, reason: '第一段公車已收班或未營運' })
  }
  return sortPlans(usablePlans)
}
