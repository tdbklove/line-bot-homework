// 查詢台北捷運列車還要多久到站（OpenFun API）
// 這裡只負責取得資料，把資料變成要顯示的文字是在 utils/mrtRealtime.js
//
// 這個 API 一次會回傳所有車站的資料，每個車站的每個方向只有最近的一班車

import axios from 'axios'
import { log } from '../utils/logger.js'

const ARRIVAL_URL = 'https://metro-taipei.api.openfun.dev/trains/arrival'
const CACHE_TIME = 20 * 1000 // 20 秒內用同一份資料，因為 OpenFun 每天有使用次數限制
const REQUEST_TIMEOUT = 10 * 1000 // 最多等 10 秒

let cache = null // 上次查到的結果：{ savedAt: 儲存時間, data: 資料 }

/**
 * 整理錯誤內容。axios 的錯誤物件裡有權杖，直接印出來會外洩，所以只留下需要的資訊
 */
function createSafeError(error, statusCode) {
  const safeError = new Error(`OpenFun /trains/arrival 失敗：${statusCode ?? error.code ?? ''}`)
  if (error.response) {
    safeError.response = { status: statusCode, data: error.response.data }
  }
  return safeError
}

/**
 * 取得所有捷運站的列車到站資料
 * @returns {Promise<Array<{StationName, DestinationName, CountDown, NowDateTime}>>}
 *   StationName 車站、DestinationName 終點站、CountDown 倒數時間
 * @throws 查詢失敗時丟出錯誤
 */
export async function fetchMetroArrival() {
  if (cache && Date.now() - cache.savedAt < CACHE_TIME) return cache.data

  try {
    const response = await axios.get(ARRIVAL_URL, {
      headers: { Authorization: `Bearer ${process.env.OPENFUN_TOKEN}` },
      timeout: REQUEST_TIMEOUT,
    })
    const data = response.data
    cache = { savedAt: Date.now(), data: data }
    await log('openfun-arrival', { status: 'success', resultCount: data.length })
    return data
  } catch (error) {
    const statusCode = error.response?.status ?? null
    const record = {
      status: 'error',
      error: {
        message: error.message,
        statusCode: statusCode,
        response: error.response?.data ?? null,
      },
    }
    await log('openfun-arrival', record).catch(() => {}) // 紀錄寫入失敗就算了
    throw createSafeError(error, statusCode)
  }
}

export default fetchMetroArrival
