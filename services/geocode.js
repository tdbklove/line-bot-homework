// TDX 空間查詢：地標名稱或地址 → 座標（只負責呼叫 API）
// TODO: 地址與地標查詢的來源（TDX、Google、Photon 三擇一或組合）待決（待決 #2），目前使用 TDX
import { tdxGet } from './tdx.js'
import { log } from '../utils/logger.js'

const BASE = '/advanced/V3/Map/GeoCode/Coordinate'

// "POINT (121.51 25.04)" → { lat, lon }
function parsePoint(geometry) {
  const m = /POINT\s*\(\s*([\d.]+)\s+([\d.]+)\s*\)/.exec(geometry ?? '')
  return m ? { lon: Number(m[1]), lat: Number(m[2]) } : null
}

async function query(kind, keyword) {
  try {
    const data = await tdxGet(
      `${BASE}/${kind}/${encodeURIComponent(keyword)}`,
      {},
      {
        timeout: 10000,
        maxRetries: 0,
      },
    )
    const results = (Array.isArray(data) ? data : [])
      .map((r) => ({
        name: (r.Name ?? r.Address ?? '').trim(),
        address: (r.Address ?? '').trim(),
        ...parsePoint(r.Geometry),
      }))
      .filter((r) => r.lat != null && r.name)
    await log('tdx-geocode', { kind, keyword, status: 'success', resultCount: results.length })
    return results
  } catch (error) {
    // TDX 查無資料時回 404，視為沒有結果
    if (error.response?.status === 404) return []
    await log('tdx-geocode', {
      kind,
      keyword,
      status: 'error',
      error: { message: error.message, statusCode: error.response?.status ?? null },
    }).catch(() => {})
    throw error
  }
}

/** 地標名稱查詢，可能有多筆 */
export const geocodeMarkname = (keyword) => query('Markname', keyword)

/** 地址查詢 */
export const geocodeAddress = (address) => query('Address', address)
