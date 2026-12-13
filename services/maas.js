import { tdxGet } from './tdx.js'
import { log } from '../utils/logger.js'

/**
 * 呼叫 TDX MaaS 規劃大眾運輸路線（只負責呼叫 API，路線判斷在 utils/route.js）
 * @param {{lat: number, lon: number}} origin 起點
 * @param {{lat: number, lon: number}} destination 目的地
 * @returns {Promise<{status: 'success' | 'no_route', routes: object[]}>}
 *   API 異常時會丟出錯誤，呼叫端要和「沒有路線」分開處理
 */
export default async (origin, destination) => {
  // TDX 參數一律用逗號分隔的字串，不能傳陣列
  const params = {
    origin: `${origin.lat},${origin.lon}`,
    destination: `${destination.lat},${destination.lon}`,
    gc: 1, // 1 最短時間
    top: 10, // 多取一些候選，經過同路線合併與剔除後最多顯示 3 個
    transit: '5,6', // 公車、捷運
    transfer_time: '5,15',
    // 起訖接駁只能步行（使用者不開車），5.7 步行超過 10 分鐘需要搭車接駁
    first_mile_mode: 0,
    first_mile_time: 10,
    last_mile_mode: 0,
    last_mile_time: 10,
  }

  try {
    const data = await tdxGet('/maas/routing', params, { timeout: 20000, maxRetries: 1 })
    const routes = data?.data?.routes ?? []
    const status = routes.length > 0 ? 'success' : 'no_route'

    await log('maas', { params, status, resultCount: routes.length, results: data })

    return { status, routes }
  } catch (error) {
    await log('maas', {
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
