// 剔除不適合的方案，並決定方案的先後順序

import { getFirstTransit } from './planFormat.js'

export const MAX_BUS_SEGMENTS = 2 // 公車最多搭 2 段
export const MANY_BUS_FASTER_MINUTES = 30 // 公車超過 2 段時，要比其他方案快 30 分鐘以上才保留
export const LONG_WALK_EXTRA_MINUTES = 15 // 比走最少的方案多走 15 分鐘以上，算是步行較長
export const SIMILAR_TIME_MINUTES = 10 // 總時間差不到 10 分鐘，算是差不多快

// ---------- 剔除 ----------

/** 剔除公車段數太多的方案 */
function removeManyBuses(plans, dropped) {
  // 先找出公車 2 段以內的方案中，最快的要幾分鐘。一個都沒有時是 Infinity（無限大）
  let fastestMinutes = Infinity
  for (const plan of plans) {
    if (plan.busCount <= MAX_BUS_SEGMENTS && plan.totalMinutes < fastestMinutes) {
      fastestMinutes = plan.totalMinutes
    }
  }

  const kept = []
  for (const plan of plans) {
    const isFewBuses = plan.busCount <= MAX_BUS_SEGMENTS
    const isMuchFaster = fastestMinutes - plan.totalMinutes >= MANY_BUS_FASTER_MINUTES
    if (isFewBuses || isMuchFaster) {
      kept.push(plan)
    } else {
      dropped.push({ plan: plan, reason: `公車 ${plan.busCount} 段` })
    }
  }
  return kept
}

/** 剔除走太多路的方案；如果剔除後剩不到 2 個，就留著並標示「步行較長」 */
function removeLongWalks(plans, dropped) {
  const shortestWalk = Math.min(...plans.map((plan) => plan.walkMinutes))
  const normalPlans = []
  const longWalkPlans = []
  for (const plan of plans) {
    if (plan.walkMinutes - shortestWalk < LONG_WALK_EXTRA_MINUTES) {
      normalPlans.push(plan)
    } else {
      longWalkPlans.push(plan)
    }
  }

  if (normalPlans.length >= 2) {
    for (const plan of longWalkPlans) {
      dropped.push({ plan: plan, reason: `步行 ${plan.walkMinutes} 分` })
    }
    return normalPlans
  }
  for (const plan of longWalkPlans) {
    plan.longWalk = true
  }
  return [...normalPlans, ...longWalkPlans]
}

// ---------- 多久能上車 ----------

/** 從出發到坐上第一班車要幾分鐘：走到車站的時間 + 等車的時間 */
export function boardMinutes(plan) {
  let minutes = 0
  for (const segment of plan.segments) {
    if (segment.kind !== 'walk') {
      return minutes + (segment.waitMinutes ?? 0) // 遇到第一班車就結束
    }
    minutes += segment.minutes
  }
  return minutes
}

/**
 * 知不知道多久能上車
 *   捷運：班次很多，走到車站就算能上車
 *   公車：要查到即時的到站時間才知道（utils/planCalibration.js 會把 realtime 設為 true）
 */
function isBoardTimeKnown(plan) {
  const firstTransit = getFirstTransit(plan)
  if (!firstTransit) return false
  return firstTransit.kind === 'mrt' || firstTransit.realtime === true
}

// ---------- 排序 ----------
// 給 sort() 用的比較函式：回傳負數代表 a 排前面，正數代表 b 排前面，0 代表一樣

/** 排序用：總時間短的排前面 */
function compareTotalTime(a, b) {
  return a.totalMinutes - b.totalMinutes
}

/** 排序用：轉乘少的排前面，一樣就比總時間 */
function compareTransfers(a, b) {
  if (a.transfers !== b.transfers) return a.transfers - b.transfers
  return compareTotalTime(a, b)
}

/** 排序用：快上車的排前面，一樣就比轉乘。不知道多久能上車的排在後面 */
function compareBoardTime(a, b) {
  const isKnownA = isBoardTimeKnown(a)
  const isKnownB = isBoardTimeKnown(b)
  if (isKnownA && !isKnownB) return -1
  if (!isKnownA && isKnownB) return 1

  if (isKnownA && isKnownB) {
    const difference = boardMinutes(a) - boardMinutes(b)
    if (difference !== 0) return difference
  }
  return compareTransfers(a, b)
}

/**
 * 把時間差不多的方案分成一組，組內再用 compare 排序
 * 每一組以最快的方案為準，和它差不到 10 分鐘的都算同一組
 */
function sortByTimeGroup(plans, compare) {
  let remaining = [...plans].sort(compareTotalTime)
  const result = []
  while (remaining.length > 0) {
    const limit = remaining[0].totalMinutes + SIMILAR_TIME_MINUTES
    const group = remaining.filter((plan) => plan.totalMinutes < limit)
    remaining = remaining.filter((plan) => plan.totalMinutes >= limit)
    result.push(...group.sort(compare))
  }
  return result
}

/** 分成一般和步行較長兩部分，分別排序，步行較長的放在最後 */
function sortWithLongWalkLast(plans, compare) {
  const normalPlans = plans.filter((plan) => !plan.longWalk)
  const longWalkPlans = plans.filter((plan) => plan.longWalk)
  return [...sortByTimeGroup(normalPlans, compare), ...sortByTimeGroup(longWalkPlans, compare)]
}

/**
 * 最後顯示的順序（已經查過公車即時到站）
 *   1. 步行較長的排最後
 *   2. 總時間差 10 分鐘以上：快的排前面
 *   3. 總時間差不多：先比誰快上車，再比誰轉乘少
 */
export function sortPlans(plans) {
  return sortWithLongWalkLast(plans, compareBoardTime)
}

/**
 * 挑選方案時的順序（還沒查公車即時到站）
 * 這時還不知道公車多久會到，如果比誰快上車，很快的公車方案會被捷運擠掉，所以只比轉乘
 */
export function sortBeforeRealtime(plans) {
  return sortWithLongWalkLast(plans, compareTransfers)
}

/**
 * 剔除不適合的方案，再排序
 * @param {object[]} plans
 * @param {Array<{plan, reason}>} [dropped] 被剔除的方案和原因會加到這裡，用來寫紀錄
 */
export function filterAndSort(plans, dropped = []) {
  const withFewBuses = removeManyBuses(plans, dropped)
  const withShortWalks = removeLongWalks(withFewBuses, dropped)
  return sortBeforeRealtime(withShortWalks)
}
