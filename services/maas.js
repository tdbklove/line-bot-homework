import { tdxGet } from './tdx.js'
import { log } from '../utils/logger.js'

const NO_SERVICE_CODE = 40001

// 起訖接駁只能步行（使用者不開車），步行上限：
//   先用 15 分鐘查；10 分鐘時，校園等離站牌較遠的地方整條路線都查不到
//   （實測校區內走到站牌約 10 分鐘出頭就回傳 0 條路線）
//   15 分鐘還是 0 條路線時，放寬到 30 分鐘再查一次
export const WALK_LIMITS = [15, 30]

/**
 * 呼叫 TDX MaaS 規劃大眾運輸路線（只負責呼叫 API，路線判斷在 utils/route.js）
 * @param {{lat: number, lon: number}} origin 起點
 * @param {{lat: number, lon: number}} destination 目的地
 * @param {{get?: Function, write?: Function}} [deps] 測試時可替換 API 呼叫與紀錄
 * @returns {Promise<{status: 'success' | 'no_route' | 'no_service', routes: object[], walkLimit: number}>}
 *   no_service：目前時段沒有大眾運輸（例如已過末班車）
 *   walkLimit：查到路線時用的步行上限（分鐘）
 *   API 異常時會丟出錯誤，呼叫端要和「沒有路線」分開處理
 */
export default async function routing(origin, destination, deps = {}) {
  let result
  for (const walkLimit of WALK_LIMITS) {
    result = { ...(await routeOnce(origin, destination, walkLimit, deps)), walkLimit }
    if (result.status !== 'no_route') break
  }
  return result
}

async function routeOnce(origin, destination, walkLimit, { get = tdxGet, write = log } = {}) {
  // TDX 參數一律用逗號分隔的字串，不能傳陣列
  const params = {
    origin: `${origin.lat},${origin.lon}`,
    destination: `${destination.lat},${destination.lon}`,
    gc: 1, // 1 最短時間
    top: 10, // 多取一些候選，經過同路線合併與剔除後最多顯示 3 個
    transit: '5,6', // 公車、捷運
    // 轉乘等車 0–30 分鐘
    //   下限 0：捷運幾分鐘就一班，設 5 分鐘時，等 1～2 分鐘就能上車的捷運轉乘會整條路線被排除
    //   上限 30：設 15 分鐘時，班距長的客運轉乘會整條路線被排除，只剩繞遠路的方案
    transfer_time: '0,30',
    first_mile_mode: 0,
    first_mile_time: walkLimit,
    last_mile_mode: 0,
    last_mile_time: walkLimit,
  }

  try {
    const data = await get('/maas/routing', params, { timeout: 20000, maxRetries: 1 })
    const routes = data?.data?.routes ?? []
    const status = routes.length > 0 ? 'success' : 'no_route'

    await write('maas', { params, status, resultCount: routes.length, results: data })

    return { status, routes }
  } catch (error) {
    // 實測：已過末班車、還沒有首班車時，TDX 不回傳空路線，而是回 40001「API spec params is wrong」
    // （同一組參數白天可以查到路線），視為目前沒有車可搭，不當成服務故障
    if (error.response?.data?.error?.code === NO_SERVICE_CODE) {
      await write('maas', { params, status: 'no_service', response: error.response.data })
      return { status: 'no_service', routes: [] }
    }

    await write('maas', {
      params,
      status: 'error',
      error: {
        message: error.message,
        statusCode: error.response?.status ?? null,
        response: error.response?.data ?? null,
      },
    }).catch((logError) => {
      console.error('Log 寫入失敗：', logError.message)
    })

    console.error('路線規劃失敗：', error.message)
    throw error
  }
}
