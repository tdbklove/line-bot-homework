// 向 TDX 的路線規劃 API（MaaS）查詢一次路線
//
// MaaS 就像 Google 地圖的路線規劃：給起點和終點，回傳幾條搭車路線。
// 這個檔案只負責「查一次」，要查幾次、怎麼組合是在 services/maas.js 和 services/transferRoute.js

import { tdxGet } from './tdx.js'
import { log } from '../utils/logger.js'
import { hasBusRoute } from '../utils/staticData.js'

const NO_SERVICE_CODE = 40001 // TDX 的錯誤代碼，實際測試是「現在沒有車可以搭」

// 要搭哪些交通工具：5 是公車，6 是捷運
export const BUS_AND_MRT = '5,6'
export const MRT_ONLY = '6'

// 額外的查詢最多等 10 秒，失敗也不重試，因為使用者正在等回覆
export const EXTRA_QUERY = { timeout: 10 * 1000, maxRetries: 0 }

// ---------- 剔除停駛的公車 ----------
// MaaS 的資料比較舊，會給已經停駛的公車（例如 2023 年停駛的 248），所以要自己檢查

/**
 * 這一段是不是已經停駛的公車：台北或新北的公車，但是站牌資料裡沒有這條路線
 * 公路客運和其他縣市的公車本來就不在我們的資料裡，無法判斷，所以不檢查
 */
function isStoppedBus(section) {
  if (section.type !== 'transit' || section.transport?.mode !== 'Bus') return false

  const agencyID = section.agency?.agency_id ?? '' // 業者編號，例如 TPE_0907
  const isLocalBus = agencyID.startsWith('TPE_') || agencyID.startsWith('NWT_') // 台北、新北
  if (!isLocalBus) return false

  const routeName = section.transport.shortName || section.transport.name
  return !hasBusRoute(routeName)
}

/** 去掉有搭到停駛公車的路線，並在 Logs 顯示去掉了哪些公車 */
function removeStoppedBuses(routes) {
  const usableRoutes = []
  const stoppedNames = new Set() // Set 不會重複，同一條公車只顯示一次
  for (const route of routes) {
    const stoppedBus = (route.sections ?? []).find(isStoppedBus)
    if (stoppedBus) {
      stoppedNames.add(stoppedBus.transport.shortName || stoppedBus.transport.name)
    } else {
      usableRoutes.push(route)
    }
  }
  if (stoppedNames.size > 0) {
    console.log(`[路線規劃] 剔除停駛的公車：${[...stoppedNames].join('、')}`)
  }
  return usableRoutes
}

// ---------- 查詢 ----------

/** 組合要傳給 MaaS 的查詢條件 */
function buildParams(origin, destination, options) {
  const params = {
    origin: `${origin.lat},${origin.lon}`,
    destination: `${destination.lat},${destination.lon}`,
    gc: 1, // 1 = 時間最短的優先
    top: 10, // 最多給 10 條，多拿一些再從裡面挑
    transit: options.transit ?? BUS_AND_MRT,

    // 轉乘時可以等 0～30 分鐘
    //   最少設 0：捷運常常等 1～2 分鐘就有車，設太大會把這種路線排除
    //   最多設 30：有些公車很久才一班，設太小會只剩下繞遠路的方案
    transfer_time: '0,30',

    // first_mile 是從起點走到車站，last_mile 是從車站走到終點
    first_mile_mode: 0, // 0 = 步行
    first_mile_time: options.walkLimit, // 最多走幾分鐘
    last_mile_mode: 0,
    last_mile_time: options.lastWalkLimit ?? options.walkLimit,
  }
  if (options.departTime) {
    params.depart = options.departTime // 沒有指定出發時間，就是現在出發
  }
  return params
}

/** 把查詢失敗的原因寫進紀錄檔 */
async function logRequestError(write, params, error) {
  const record = {
    params: params,
    status: 'error',
    error: {
      message: error.message,
      statusCode: error.response?.status ?? null,
      response: error.response?.data ?? null,
    },
  }
  try {
    await write('maas', record)
  } catch (logError) {
    console.error('Log 寫入失敗：', logError.message)
  }
  console.error('路線規劃失敗：', error.message)
}

/**
 * 查詢一次路線
 * @param {{lat: number, lon: number}} origin 起點
 * @param {{lat: number, lon: number}} destination 終點
 * @param {object} options
 * @param {number} options.walkLimit 從起點走到車站、從車站走到終點，各最多幾分鐘
 * @param {number} [options.lastWalkLimit] 最後一段步行要用不同的上限時才填
 * @param {string} [options.transit] 搭哪些交通工具，沒填就是公車和捷運
 * @param {string} [options.departTime] 出發時間，例如 2026-12-24T17:40:00，只能填未來的時間
 * @param {number} [options.timeout] 最多等幾毫秒
 * @param {number} [options.maxRetries] 呼叫太頻繁時，最多重試幾次
 * @param {{get?: Function, write?: Function}} [tools] 測試時用假的函式代替呼叫 API 和寫紀錄
 * @returns {Promise<{status: 'success' | 'no_route' | 'no_service', routes: object[]}>}
 *   success 有路線、no_route 找不到路線、no_service 現在沒有車可以搭
 * @throws 服務異常時丟出錯誤
 */
export async function requestRoutes(origin, destination, options, tools = {}) {
  const get = tools.get ?? tdxGet
  const write = tools.write ?? log
  const params = buildParams(origin, destination, options)
  const requestSettings = {
    timeout: options.timeout ?? 20 * 1000,
    maxRetries: options.maxRetries ?? 1,
  }

  try {
    const data = await get('/maas/routing', params, requestSettings)
    const routes = removeStoppedBuses(data?.data?.routes ?? [])
    const status = routes.length > 0 ? 'success' : 'no_route'
    await write('maas', { params, status, resultCount: routes.length, results: data })
    return { status: status, routes: routes }
  } catch (error) {
    // 已過末班車或還沒有首班車時，TDX 會回傳錯誤 40001，而不是空的路線
    // 這不是服務故障，所以回傳 no_service，不丟出錯誤
    if (error.response?.data?.error?.code === NO_SERVICE_CODE) {
      await write('maas', { params, status: 'no_service', response: error.response.data })
      return { status: 'no_service', routes: [] }
    }
    await logRequestError(write, params, error)
    throw error
  }
}

// ---------- 讀取路線內容 ----------
// 一條路線（route）由好幾段（section）組成，type 是這一段在做什麼：
//   pedestrian 步行、waiting 等車、transit 搭車

/** 取出路線中搭車的部分 */
export function getTransitSections(route) {
  const sections = route.sections ?? []
  return sections.filter((section) => section.type === 'transit')
}

/** 這一段是不是搭捷運 */
export function isMrtSection(section) {
  return section?.transport?.mode === 'MRT'
}

/** 這條路線有沒有搭到捷運 */
export function hasMrt(route) {
  const sections = route.sections ?? []
  return sections.some(isMrtSection) // some：只要有一個符合就是 true
}
