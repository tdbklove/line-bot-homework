// 搜尋地點：判斷使用者輸入的是地址、地點名稱，還是 Google 地圖網址，再去查座標
// 查不到時請使用者換個說法，不會自動改用別的方式查，避免找到錯的地點

import { geocodeMarkname, geocodeAddress } from '../services/geocode.js'

export const MAX_CANDIDATES = 3 // 最多列出 3 個地點讓使用者選

// ---------- 判斷輸入的類型 ----------

/**
 * 是不是地址：有門牌號碼，或是「縣市區」後面有路或街
 * 新北市泰山區工專路84號 → 是地址；台北車站 → 不是地址
 */
export function isAddress(text) {
  const hasHouseNumber = /\d+\s*號/.test(text)
  const hasRoadAfterDistrict = /[市縣區鄉鎮].*(路|街|大道)/.test(text)
  return hasHouseNumber || hasRoadAfterDistrict
}

/** 是不是 Google 地圖的短網址，這種網址裡沒有座標，無法使用 */
export function isShortMapUrl(text) {
  return /https?:\/\/(share\.google|maps\.app\.goo\.gl|goo\.gl\/maps)/.test(text)
}

// ---------- 讀取 Google 地圖網址 ----------

// 座標在網址裡的幾種寫法，依序嘗試。(-?\d+\.\d+) 是一個有小數點的數字
const COORDINATE_PATTERNS = [
  /!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/, // 地點的精確座標，最準所以排第一
  /[?&](?:q|query|ll|destination)=(-?\d+\.\d+),\s*(-?\d+\.\d+)/, // 例如 ?q=25.04,121.51
  /@(-?\d+\.\d+),(-?\d+\.\d+)/, // 地圖畫面的中心點
]

/** 從網址取出座標，找不到時回傳 null */
function findCoordinates(url) {
  for (const pattern of COORDINATE_PATTERNS) {
    const match = pattern.exec(url)
    if (match === null) continue

    const lat = Number(match[1])
    const lon = Number(match[2])
    // 緯度最大 90、經度最大 180，超過就不是座標
    if (Math.abs(lat) <= 90 && Math.abs(lon) <= 180) return { lat: lat, lon: lon }
  }
  return null
}

/** 從網址取出地點名稱，找不到時用座標當名稱 */
function findPlaceName(url, point) {
  const match = /\/maps\/place\/([^/@]+)/.exec(url)
  if (match) {
    const name = match[1].replace(/\+/g, ' ') // 網址裡的空白會寫成 +
    if (name !== '') return name
  }
  return `${point.lat.toFixed(5)}, ${point.lon.toFixed(5)}` // toFixed(5) 是取到小數第 5 位
}

/**
 * 從完整的 Google 地圖網址取出地點
 * @returns {{name, address, lat, lon} | null} 不是地圖網址或沒有座標時是 null
 */
export function parseGoogleMapsUrl(text) {
  const urlMatch = /https?:\/\/\S+/.exec(text)
  if (urlMatch === null) return null

  const url = urlMatch[0]
  const isGoogleMaps = /google\.[^/]+\/maps|maps\.google\./.test(url)
  if (!isGoogleMaps) return null

  const decodedUrl = decodeURIComponent(url) // 把 %E5%8F%B0 這種編碼變回中文
  const point = findCoordinates(decodedUrl)
  if (point === null) return null
  return {
    name: findPlaceName(decodedUrl, point),
    address: '',
    lat: point.lat,
    lon: point.lon,
  }
}

// ---------- 搜尋 ----------

/** 用地址搜尋，並用完整地址當作地點名稱 */
async function searchByAddress(keyword, queryAddress) {
  const results = await queryAddress(keyword)
  const candidates = []
  for (const place of results) {
    // 沒有門牌的結果太粗略（只找到某條路或某一區），不採用
    if (!place.address.includes('號')) continue
    candidates.push({ ...place, name: place.address })
  }
  return candidates.slice(0, MAX_CANDIDATES)
}

/** 用名稱搜尋，名稱一樣的只留第一個（例如捷運站的好幾個出口） */
async function searchByName(keyword, queryName) {
  const results = await queryName(keyword)
  const seenNames = new Set()
  const candidates = []
  for (const place of results) {
    if (seenNames.has(place.name)) continue
    seenNames.add(place.name)
    candidates.push(place)
  }
  return candidates.slice(0, MAX_CANDIDATES)
}

/**
 * 搜尋地點
 * @param {string} text 使用者輸入的文字
 * @param {{markname?: Function, address?: Function}} [deps] 測試時代替呼叫 API 的函式
 * @returns {Promise<{status: 'found' | 'not_found' | 'short_url', candidates: object[]}>}
 *   found 有找到、not_found 找不到、short_url 是無法使用的短網址
 * @throws 查詢服務異常時丟出錯誤
 */
export async function searchPlace(text, deps = {}) {
  const queryName = deps.markname ?? geocodeMarkname
  const queryAddress = deps.address ?? geocodeAddress
  const keyword = text.trim()

  const placeFromUrl = parseGoogleMapsUrl(keyword)
  if (placeFromUrl) return { status: 'found', candidates: [placeFromUrl] }
  if (isShortMapUrl(keyword)) return { status: 'short_url', candidates: [] }

  let candidates
  if (isAddress(keyword)) {
    candidates = await searchByAddress(keyword, queryAddress)
  } else {
    candidates = await searchByName(keyword, queryName)
  }

  const status = candidates.length > 0 ? 'found' : 'not_found'
  return { status: status, candidates: candidates }
}
