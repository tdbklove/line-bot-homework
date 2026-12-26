// 從 MaaS 給的路線中，挑出最多 3 個方案
//
// 處理的順序：
//   1. 整理格式（planFormat.js）
//   2. 合併相似的方案（planMerge.js）
//   3. 剔除不適合的方案並排序（planSort.js）
//   4. 挑出走法不同的方案（planMerge.js）
//   5. 確認「經過慣用轉乘站」的方案有列出來
//
// 這裡只做計算，不會呼叫 API。

import { normalizeRoute } from './planFormat.js'
import { mergeSameItinerary, mergeNearbyVariants, pickDiverse } from './planMerge.js'
import { filterAndSort, sortBeforeRealtime, MAX_BUS_SEGMENTS } from './planSort.js'

export const MAX_PLANS = 3 // 最多顯示 3 個方案
export const VIA_MAX_SLOWER_MINUTES = 45 // 轉乘站方案比最快的慢 45 分鐘以上，就不特別保留

/** 要不要特別把轉乘站方案加進來 */
function shouldKeepTransferPlan(transferPlan, chosenPlans) {
  if (!transferPlan) return false // 沒有轉乘站方案
  if (chosenPlans.includes(transferPlan)) return false // 已經選上了
  if (transferPlan.busCount > MAX_BUS_SEGMENTS) return false // 公車太多段
  if (chosenPlans.length === 0) return true

  const fastestMinutes = Math.min(...chosenPlans.map((plan) => plan.totalMinutes))
  return transferPlan.totalMinutes - fastestMinutes < VIA_MAX_SLOWER_MINUTES
}

/**
 * 使用者有設定慣用轉乘站時，確保那個方案會列出來；已經有 3 個方案時，換掉最後一個
 * @param {object[]} chosenPlans 選上的方案
 * @param {object[]} allPlans 剔除之前的所有方案
 * @param {Array<{plan, reason}>} dropped 被剔除的方案和原因
 */
function keepTransferPlan(chosenPlans, allPlans, dropped) {
  const transferPlan = allPlans.find((plan) => plan.via)
  if (!shouldKeepTransferPlan(transferPlan, chosenPlans)) return chosenPlans

  // 它剛才被記錄成剔除，現在要保留，所以刪掉那筆紀錄
  const droppedIndex = dropped.findIndex((item) => item.plan === transferPlan)
  if (droppedIndex !== -1) dropped.splice(droppedIndex, 1)

  // 留一個位置給轉乘站方案
  const keptPlans = chosenPlans.slice(0, MAX_PLANS - 1)
  for (const plan of chosenPlans.slice(MAX_PLANS - 1)) {
    dropped.push({ plan: plan, reason: '超過 3 個方案' })
  }
  return sortBeforeRealtime([...keptPlans, transferPlan])
}

/**
 * 從 MaaS 的路線挑出方案
 * @param {object[]} maasRoutes services/maas.js 查到的路線
 * @param {Array<{plan, reason}>} [dropped] 被剔除的方案和原因會加到這裡，用來寫紀錄
 * @returns {object[]} 最多 3 個方案，最好的排第一
 */
export function planRoutes(maasRoutes, dropped = []) {
  if (!maasRoutes || maasRoutes.length === 0) return []

  const plans = maasRoutes.map(normalizeRoute)
  const mergedPlans = mergeNearbyVariants(mergeSameItinerary(plans), dropped)
  const sortedPlans = filterAndSort(mergedPlans, dropped)
  const chosenPlans = pickDiverse(sortedPlans, MAX_PLANS, dropped)
  return keepTransferPlan(chosenPlans, mergedPlans, dropped)
}
