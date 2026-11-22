import axios from 'axios'
import { getToken } from './tdx.js'
import { log } from '../utils/logger.js'

const ROUTING_URL = 'https://tdx.transportdata.tw/api/maas/routing'

/**
 * 呼叫 TDX MaaS 規劃大眾運輸路線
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
    top: 5,
    transit: '5,6', // 初期只用公車、捷運
    transfer_time: '5,15',
    first_mile_mode: 0, // 0 步行
    last_mile_mode: 0,
  }

  try {
    const token = await getToken()
    const { data } = await axios.get(ROUTING_URL, {
      params,
      headers: { Authorization: `Bearer ${token}` },
      timeout: 15000,
    })

    const routes = data?.data?.routes ?? []
    const status = routes.length > 0 ? 'success' : 'no_route'

    await log('maas', {
      params,
      status,
      resultCount: routes.length,
      results: data,
    })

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
