// OpenFun 台北捷運列車到站（只負責呼叫 API；狀態轉文字在 utils/realtime.js）
// /trains/arrival 一次回傳全線所有車站，每個站與方向只有一班（交接文件 6.2）
import axios from 'axios'
import { log } from '../utils/logger.js'

const ARRIVAL_URL = 'https://metro-taipei.api.openfun.dev/trains/arrival'
const CACHE_MS = 20 * 1000 // 20 秒內共用同一份資料（OpenFun 有每日額度）

let cache = null

/**
 * 取得全線列車到站資料
 * @returns {Promise<Array<{StationName, DestinationName, CountDown, NowDateTime}>>}
 * @throws API 異常時丟出錯誤（不含 request 與 token）
 */
export async function fetchMetroArrival() {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.data

  try {
    const { data } = await axios.get(ARRIVAL_URL, {
      headers: { Authorization: `Bearer ${process.env.OPENFUN_TOKEN}` },
      timeout: 10000,
    })
    cache = { at: Date.now(), data }
    await log('openfun-arrival', { status: 'success', resultCount: data.length })
    return data
  } catch (error) {
    const status = error.response?.status ?? null
    await log('openfun-arrival', {
      status: 'error',
      error: { message: error.message, statusCode: status, response: error.response?.data ?? null },
    }).catch(() => {})
    // axios 錯誤物件帶有 Authorization header，只保留需要的資訊
    const clean = new Error(`OpenFun /trains/arrival 失敗：${status ?? error.code ?? ''}`)
    clean.response = error.response ? { status, data: error.response.data } : undefined
    throw clean
  }
}

export default fetchMetroArrival
