// 查詢公車還要多久到站（TDX 公車預估到站 API）
// 這裡只負責取得資料，把資料變成「5 分」「未發車」等文字是在 utils/busRealtime.js

import { tdxGet } from './tdx.js'
import { log } from '../utils/logger.js'

const CACHE_TIME = 20 * 1000 // 同一組站牌 20 秒內不重複查詢，因為 TDX 每分鐘只能呼叫 5 次
const REQUEST_TIMEOUT = 10 * 1000 // 最多等 10 秒

// 站牌編號的前三個字代表縣市
const CITY_BY_PREFIX = {
  TPE: 'Taipei', // 台北市
  NWT: 'NewTaipei', // 新北市
}

// 暫存查過的結果。Map 像一本字典，用 key 查 value
const cache = new Map() // 「縣市:站牌編號」 → { savedAt: 儲存時間, data: 資料 }

/** 把站牌依縣市分組，例如 { Taipei: ['TPE1', 'TPE2'], NewTaipei: ['NWT1'] } */
function groupStopsByCity(stopUIDs) {
  const stopsByCity = {}
  const uniqueUIDs = new Set(stopUIDs) // Set 是不會重複的清單
  for (const stopUID of uniqueUIDs) {
    const city = CITY_BY_PREFIX[stopUID.slice(0, 3)]
    if (!city) continue // 不是台北或新北的站牌，跳過

    if (!stopsByCity[city]) stopsByCity[city] = []
    stopsByCity[city].push(stopUID)
  }
  return stopsByCity
}

/** 查詢一個縣市裡多個站牌的到站資料 */
async function fetchCityEta(city, stopUIDs) {
  // 20 秒內查過同一組站牌，直接用上次的結果
  const cacheKey = `${city}:${stopUIDs.join(',')}`
  const cached = cache.get(cacheKey)
  if (cached && Date.now() - cached.savedAt < CACHE_TIME) return cached.data

  // 查詢條件，例如：StopUID eq 'TPE1' or StopUID eq 'TPE2'（eq 是「等於」）
  const conditions = stopUIDs.map((stopUID) => `StopUID eq '${stopUID}'`)
  const params = { $filter: conditions.join(' or ') }

  try {
    const data = await tdxGet(`/basic/v2/Bus/EstimatedTimeOfArrival/City/${city}`, params, {
      timeout: REQUEST_TIMEOUT,
      maxRetries: 0, // 使用者正在等回覆，失敗就不重試
    })
    cache.set(cacheKey, { savedAt: Date.now(), data: data })
    await log('tdx-bus-eta', {
      city: city,
      stops: stopUIDs.length,
      status: 'success',
      resultCount: data.length,
    })
    return data
  } catch (error) {
    const record = {
      city: city,
      stops: stopUIDs.length,
      status: 'error',
      error: { message: error.message, statusCode: error.response?.status ?? null },
    }
    await log('tdx-bus-eta', record).catch(() => {}) // 紀錄寫入失敗就算了
    throw error
  }
}

/**
 * 查詢多個站牌的到站資料，同一個縣市合併成一次呼叫
 * @param {string[]} stopUIDs 站牌編號
 * @returns {Promise<object[]>} TDX 的原始到站資料
 * @throws 查詢失敗時丟出錯誤，由呼叫的人決定要顯示什麼
 */
export async function fetchBusEta(stopUIDs) {
  const stopsByCity = groupStopsByCity(stopUIDs)
  const results = []
  for (const city in stopsByCity) {
    const sortedUIDs = stopsByCity[city].sort() // 排序後，同一組站牌的 cacheKey 才會一樣
    const cityResults = await fetchCityEta(city, sortedUIDs)
    results.push(...cityResults) // ... 是把陣列拆開，一個一個放進去
  }
  return results
}
