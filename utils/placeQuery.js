// 地點查詢（交接文件 4.1）：判斷輸入是地址、地標名稱，或 Google 地圖連結
// 原則：查不到就請使用者換名稱或改輸入地址，不自動改用其他方式查詢
import { geocodeMarkname, geocodeAddress } from '../services/geocode.js'

export const MAX_CANDIDATES = 3

/**
 * 有門牌號碼，或「縣市/區」後面接路、街，就當作地址
 * 例：新北市泰山區工專路84號、泰山區明志路二段 → 地址；台北車站、明志科技大學 → 地標
 */
export function isAddress(text) {
  return /\d+\s*號/.test(text) || /[市縣區鄉鎮].*(路|街|大道)/.test(text)
}

/**
 * 從完整的 Google 地圖網址取出座標，取不到回傳 null
 * 支援 @lat,lon、!3dlat!4dlon、q= / query= / ll= / destination= 參數
 */
export function parseGoogleMapsUrl(text) {
  const url = /https?:\/\/\S+/.exec(text)?.[0]
  if (!url || !/google\.[^/]+\/maps|maps\.google\./.test(url)) return null
  const decoded = decodeURIComponent(url)
  const patterns = [
    /!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/, // 地點精確座標，優先於畫面中心
    /[?&](?:q|query|ll|destination)=(-?\d+\.\d+),\s*(-?\d+\.\d+)/,
    /@(-?\d+\.\d+),(-?\d+\.\d+)/,
  ]
  for (const p of patterns) {
    const m = p.exec(decoded)
    if (m) {
      const lat = Number(m[1])
      const lon = Number(m[2])
      if (Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
        const name = /\/maps\/place\/([^/@]+)/.exec(decoded)?.[1]?.replace(/\+/g, ' ')
        return { name: name || `${lat.toFixed(5)}, ${lon.toFixed(5)}`, address: '', lat, lon }
      }
    }
  }
  return null
}

/** 無法解析的地圖短網址（交接文件：share.google.com 短網址無法解析） */
export const isShortMapUrl = (text) =>
  /https?:\/\/(share\.google|maps\.app\.goo\.gl|goo\.gl\/maps)/.test(text)

/**
 * @returns {Promise<{status: 'found' | 'not_found' | 'short_url', candidates: object[]}>}
 * @throws 服務異常時丟出錯誤，由呼叫端顯示「服務暫時無法使用」
 */
export async function searchPlace(text, deps = {}) {
  const { markname = geocodeMarkname, address = geocodeAddress } = deps
  const keyword = text.trim()

  const fromUrl = parseGoogleMapsUrl(keyword)
  if (fromUrl) return { status: 'found', candidates: [fromUrl] }
  if (isShortMapUrl(keyword)) return { status: 'short_url', candidates: [] }

  if (isAddress(keyword)) {
    // 只比對到行政區或路名（沒有門牌）的結果太粗略，視為查不到
    const results = (await address(keyword)).filter((r) => /號/.test(r.address))
    const candidates = results.slice(0, MAX_CANDIDATES).map((r) => ({ ...r, name: r.address }))
    return { status: candidates.length ? 'found' : 'not_found', candidates }
  }

  // 同名地點（例如捷運站的各出入口）座標相近，只留不重複的名稱
  const seen = new Set()
  const candidates = (await markname(keyword))
    .filter((r) => !seen.has(r.name) && seen.add(r.name))
    .slice(0, MAX_CANDIDATES)
  return { status: candidates.length ? 'found' : 'not_found', candidates }
}
