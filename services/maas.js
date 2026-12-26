// 路線規劃：決定要向 MaaS 查幾次、用什麼條件查，把找到的路線收集起來
//
// 查詢的順序：
//   1. 查整趟路線，步行最多 15 分鐘；找不到就放寬到 30 分鐘再查一次
//   2. 同時查「經過慣用轉乘站」的走法（有設定才查，見 services/transferRoute.js）
//   3. 如果完全沒有捷運，再補查一次捷運
//
// 這裡只收集路線，要顯示哪幾條、怎麼排序是在 utils/route.js

import { requestRoutes, hasMrt, EXTRA_QUERY } from './maasRequest.js'
import { findTransferRoute } from './transferRoute.js'

// 走到車站最多幾分鐘，依序嘗試
// 不能設太小：學校校區裡走到站牌要 10 分鐘以上，設 10 分鐘會查不到任何路線
export const WALK_LIMITS = [15, 30]

// 補查捷運時的步行上限
// 實際測試：同一趟路用 15 分鐘查只有公車，改用 10 分鐘查就出現捷運
export const MRT_WALK_LIMIT = 10

/** 查詢整趟路線，找不到路線時放寬步行時間再查 */
async function findWholeRoutes(origin, destination, deps) {
  let result
  for (const walkLimit of WALK_LIMITS) {
    result = await requestRoutes(origin, destination, { walkLimit: walkLimit }, deps)
    result.walkLimit = walkLimit
    if (result.status !== 'no_route') break // 有結果了，不用再放寬
  }
  return result
}

/** 補查捷運，只留下有搭捷運的路線；查詢失敗時回傳空陣列 */
async function findExtraMrtRoutes(origin, destination, deps) {
  try {
    const options = { ...EXTRA_QUERY, walkLimit: MRT_WALK_LIMIT }
    const result = await requestRoutes(origin, destination, options, deps)
    return result.routes.filter(hasMrt)
  } catch {
    return [] // 失敗的原因已經記錄過了，不影響原本查到的路線
  }
}

/**
 * 規劃路線
 * @param {{lat: number, lon: number}} origin 起點
 * @param {{lat: number, lon: number}} destination 終點
 * @param {object} [deps]
 * @param {{name, lat, lon}} [deps.via] 目的地的慣用轉乘站
 * @param {{name, lat, lon}} [deps.boardAt] 出發地的慣用轉乘站
 * @param {Function} [deps.get] 測試時代替呼叫 API 的函式
 * @param {Function} [deps.write] 測試時代替寫紀錄的函式
 * @param {Function} [deps.now] 測試時用來指定現在時間
 * @returns {Promise<{status: string, routes: object[], walkLimit: number, extraMrt?: number}>}
 *   status：success 有路線、no_route 找不到路線、no_service 現在沒有車可以搭
 *   walkLimit：這次用的步行上限（分鐘）
 *   extraMrt：補查到幾條捷運路線，沒有補查就沒有這個欄位
 * @throws 服務異常時丟出錯誤，要和「找不到路線」分開處理
 */
export default async function routing(origin, destination, deps = {}) {
  // Promise.all 會同時查兩邊，等兩邊都完成再繼續，比一個一個查快
  const [result, transferRoute] = await Promise.all([
    findWholeRoutes(origin, destination, deps),
    findTransferRoute(origin, destination, deps),
  ])

  if (transferRoute) {
    // 整趟查不到路線時，經過轉乘站的走法還是可以搭，所以算成功
    result.status = 'success'
    result.routes = [...result.routes, transferRoute]
    return result
  }

  // 沒有查到路線，或是已經有捷運了，就不用補查
  if (result.status !== 'success' || result.routes.some(hasMrt)) return result

  const mrtRoutes = await findExtraMrtRoutes(origin, destination, deps)
  result.routes = [...result.routes, ...mrtRoutes]
  result.extraMrt = mrtRoutes.length
  return result
}
