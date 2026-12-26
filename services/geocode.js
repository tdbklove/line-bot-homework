// 把地點名稱或地址變成座標（TDX 空間查詢 API）
// 這裡只負責取得資料，判斷輸入的是地址還是地名是在 utils/placeQuery.js

import { tdxGet } from './tdx.js'
import { log } from '../utils/logger.js'

const API_PATH = '/advanced/V3/Map/GeoCode/Coordinate'
const REQUEST_TIMEOUT = 10 * 1000 // 最多等 10 秒
const NOT_FOUND = 404 // TDX 查不到資料時回傳的狀態碼

/** 從「POINT (121.51 25.04)」這種文字取出座標，格式不對時回傳 null */
function parsePoint(geometry) {
  // 括號裡的兩個數字，第一個是經度 lon，第二個是緯度 lat
  const match = /POINT\s*\(\s*([\d.]+)\s+([\d.]+)\s*\)/.exec(geometry ?? '')
  if (match === null) return null
  return { lon: Number(match[1]), lat: Number(match[2]) }
}

/** 把 TDX 的一筆結果整理成 { name, address, lat, lon }，沒有座標或名稱時回傳 null */
function toPlace(row) {
  const name = (row.Name ?? row.Address ?? '').trim() // trim() 會去掉前後的空白
  const address = (row.Address ?? '').trim()
  const point = parsePoint(row.Geometry)
  if (name === '' || point === null) return null
  return { name: name, address: address, lat: point.lat, lon: point.lon }
}

/**
 * 查詢座標
 * @param {'Markname' | 'Address'} kind Markname 用名稱查，Address 用地址查
 * @param {string} keyword 要查的文字
 */
async function queryPlaces(kind, keyword) {
  try {
    // encodeURIComponent 把中文變成網址可以用的格式
    const path = `${API_PATH}/${kind}/${encodeURIComponent(keyword)}`
    const data = await tdxGet(path, {}, { timeout: REQUEST_TIMEOUT, maxRetries: 0 })

    const places = []
    if (Array.isArray(data)) {
      for (const row of data) {
        const place = toPlace(row)
        if (place) places.push(place)
      }
    }
    await log('tdx-geocode', { kind, keyword, status: 'success', resultCount: places.length })
    return places
  } catch (error) {
    const statusCode = error.response?.status ?? null
    if (statusCode === NOT_FOUND) return [] // 查不到不算錯誤，當作沒有結果

    const record = {
      kind: kind,
      keyword: keyword,
      status: 'error',
      error: { message: error.message, statusCode: statusCode },
    }
    await log('tdx-geocode', record).catch(() => {}) // 紀錄寫入失敗就算了
    throw error
  }
}

/** 用地點名稱查詢，例如「台北車站」，可能有多筆結果 */
export function geocodeMarkname(keyword) {
  return queryPlaces('Markname', keyword)
}

/** 用地址查詢 */
export function geocodeAddress(address) {
  return queryPlaces('Address', address)
}
