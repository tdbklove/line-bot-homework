// TDX 公車預估到站（只負責呼叫 API；狀態轉文字在 utils/realtime.js）
import { tdxGet } from './tdx.js'
import { log } from '../utils/logger.js'

const CACHE_MS = 20 * 1000 // 同一組站牌 20 秒內不重複查詢（TDX 每分鐘只能呼叫 5 次）
const cache = new Map()

// 站牌 UID 開頭代表縣市：TPE 台北市、NWT 新北市
const CITY_BY_PREFIX = { TPE: 'Taipei', NWT: 'NewTaipei' }

/**
 * 查詢多個站牌的預估到站資料，同一縣市只呼叫一次 API
 * @param {string[]} stopUIDs 站牌 UID
 * @returns {Promise<object[]>} TDX EstimatedTimeOfArrival 原始資料
 * @throws API 異常時丟出錯誤，呼叫端決定如何顯示
 */
export async function fetchBusEta(stopUIDs) {
  const byCity = {}
  for (const uid of new Set(stopUIDs)) {
    const city = CITY_BY_PREFIX[uid.slice(0, 3)]
    if (city) (byCity[city] ??= []).push(uid)
  }

  const results = []
  for (const [city, uids] of Object.entries(byCity)) {
    results.push(...(await fetchCity(city, uids.sort())))
  }
  return results
}

async function fetchCity(city, uids) {
  const key = `${city}:${uids.join(',')}`
  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.data

  const params = { $filter: uids.map((uid) => `StopUID eq '${uid}'`).join(' or ') }
  try {
    const data = await tdxGet(`/basic/v2/Bus/EstimatedTimeOfArrival/City/${city}`, params, {
      timeout: 10000,
      maxRetries: 0, // 使用者在等回覆，不等 429 重試
    })
    cache.set(key, { at: Date.now(), data })
    await log('tdx-bus-eta', {
      city,
      stops: uids.length,
      status: 'success',
      resultCount: data.length,
    })
    return data
  } catch (error) {
    await log('tdx-bus-eta', {
      city,
      stops: uids.length,
      status: 'error',
      error: { message: error.message, statusCode: error.response?.status ?? null },
    }).catch(() => {})
    throw error
  }
}
