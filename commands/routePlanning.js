// 規劃從目前位置到目的地的方案
//
// 流程：
//   1. 找出出發地和目的地設定的慣用轉乘站
//   2. 向 MaaS 查詢路線（services/maas.js）
//   3. 挑出最多 3 個方案（utils/route.js）
//   4. 用公車的即時到站時間修正，再排序（utils/planCalibration.js）

import maas from '../services/maas.js'
import { planRoutes } from '../utils/route.js'
import { describePlan } from '../utils/planFormat.js'
import { calibratePlans } from '../utils/planCalibration.js'
import { metersBetween } from '../utils/distance.js'
import { findMrtStationIDs, getMrtStation } from '../utils/staticData.js'
import { PLACE_SLOTS } from '../templates/places.js'

export const NEAR_PLACE_METERS = 800 // 離常用地點 800 公尺內，算是從那裡出發

// ---------- 慣用轉乘站 ----------

/** 找出地點設定的轉乘站，沒有設定時回傳 null */
function getTransferStation(place) {
  if (!place?.transfer) return null
  const stationIDs = findMrtStationIDs(place.transfer)
  return getMrtStation(stationIDs[0])
}

/**
 * 從常用地點附近出發時，也使用那個地點的轉乘站
 * 例如從住家去公司，會先到住家的轉乘站搭捷運
 */
function findDepartureStation(places, destinationSlot, origin) {
  let nearestPlace = null
  let nearestMeters = Infinity // 無限大，第一次比較一定會被換掉
  for (const slot of PLACE_SLOTS) {
    const place = places[slot.key]
    if (slot.key === destinationSlot || !place?.transfer) continue // 目的地不算、沒有設定的不算

    const distance = metersBetween(origin, place)
    if (distance < nearestMeters) {
      nearestPlace = place
      nearestMeters = distance
    }
  }

  if (nearestMeters > NEAR_PLACE_METERS) return null // 不在任何常用地點附近
  return getTransferStation(nearestPlace)
}

// ---------- 紀錄 ----------

/**
 * 把規劃結果顯示在 Render 的 Logs，方案看起來很奇怪時可以查原因
 * 只寫站名和路線，不寫座標，保護使用者的隱私
 */
function logPlans(destination, result, plans, dropped) {
  let title = `[路線規劃] ${destination.name}：MaaS ${result.routes.length} 條`
  if (result.walkLimit) {
    const hasExtraQuery = result.extraMrt != null
    const extraText = hasExtraQuery ? `，補查捷運 ${result.extraMrt} 條` : ''
    title += `（步行上限 ${result.walkLimit} 分${extraText}）`
  }

  const lines = [title]
  plans.forEach((plan, index) => {
    const viaText = plan.via ? '（慣用轉乘站）' : ''
    lines.push(`  方案${index + 1} ${describePlan(plan)}${viaText}`)
  })
  for (const item of dropped) {
    lines.push(`  剔除（${item.reason}） ${describePlan(item.plan)}`)
  }
  console.log(lines.join('\n')) // \n 是換行
}

// ---------- 規劃 ----------

/**
 * 規劃方案
 * @param {{lat, lon}} origin 目前位置
 * @param {object} nav 導航狀態，dest 是目的地、slot 是目的地的欄位（home 等）
 * @param {object} places 使用者的常用地點
 * @param {object} deps 測試時可以用 maas、realtime 換成假的函式
 * @returns {Promise<{noService: boolean, plans: object[]}>} noService 是現在沒有車可以搭
 * @throws 路線規劃服務異常時丟出錯誤
 */
export async function findPlans(origin, nav, places, deps) {
  const queryRoutes = deps.maas ?? maas
  const destination = nav.dest

  const options = {}
  const transferStation = getTransferStation(destination)
  if (transferStation) options.via = transferStation
  const departureStation = findDepartureStation(places, nav.slot, origin)
  if (departureStation) options.boardAt = departureStation

  const target = { lat: destination.lat, lon: destination.lon }
  const result = await queryRoutes(origin, target, options)
  if (result.status !== 'success') {
    console.log(`[路線規劃] ${destination.name}：${result.status}`)
    return { noService: result.status === 'no_service', plans: [] }
  }

  const dropped = [] // 被剔除的方案和原因，寫紀錄用
  const chosenPlans = planRoutes(result.routes, dropped)
  const plans = await calibratePlans(chosenPlans, deps.realtime, dropped)
  logPlans(destination, result, plans, dropped)
  return { noService: false, plans: plans }
}
