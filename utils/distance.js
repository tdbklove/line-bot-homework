// 計算兩個座標之間的直線距離

const MILES_PER_DEGREE = 60 * 1.1515 // 地球表面每 1 度大約是幾英里
const KILOMETERS_PER_MILE = 1.609344
const NAUTICAL_MILES_PER_MILE = 0.8684

/** 把角度變成弧度，JavaScript 的 Math.sin、Math.cos 都要用弧度計算 */
function toRadians(degrees) {
  return (Math.PI * degrees) / 180
}

/**
 * 計算兩個座標的距離
 * @param {number} lat1 位置一的緯度
 * @param {number} lon1 位置一的經度
 * @param {number} lat2 位置二的緯度
 * @param {number} lon2 位置二的經度
 * @param {string} [unit] 單位：K 公里、N 海里，不填是英里
 * @returns {number} 距離
 */
export function distance(lat1, lon1, lat2, lon2, unit) {
  if (lat1 === lat2 && lon1 === lon2) return 0

  // 用球面三角公式算出兩點在地球上相差幾度
  const radLat1 = toRadians(lat1)
  const radLat2 = toRadians(lat2)
  const radLonDifference = toRadians(lon1 - lon2)
  let cosine =
    Math.sin(radLat1) * Math.sin(radLat2) +
    Math.cos(radLat1) * Math.cos(radLat2) * Math.cos(radLonDifference)
  if (cosine > 1) cosine = 1 // 小數誤差可能讓結果稍微超過 1，超過會算不出來

  const degrees = (Math.acos(cosine) * 180) / Math.PI
  const miles = degrees * MILES_PER_DEGREE

  if (unit === 'K') return miles * KILOMETERS_PER_MILE
  if (unit === 'N') return miles * NAUTICAL_MILES_PER_MILE
  return miles
}

/** 計算兩個座標的距離，單位是公尺 */
export function meters(lat1, lon1, lat2, lon2) {
  return distance(lat1, lon1, lat2, lon2, 'K') * 1000
}

/**
 * 計算兩個地點的距離，單位是公尺
 * 地點沒有座標時回傳 Infinity（無限大），這樣就不會被當作在附近
 * @param {{lat, lon}} from
 * @param {{lat, lon}} to
 */
export function metersBetween(from, to) {
  if (to?.lat == null) return Infinity
  return meters(from.lat, from.lon, to.lat, to.lon)
}

// 走路的距離大約是直線距離的 1.3 倍，因為路會轉彎
const WALK_DETOUR_RATIO = 1.3
const WALK_METERS_PER_MINUTE = 70 // 每分鐘大約走 70 公尺

/**
 * 估算從一個地點走到另一個地點要幾分鐘，最少 1 分鐘
 * @param {{lat: number, lon: number}} from
 * @param {{lat: number, lon: number}} to
 */
export function estimateWalkMinutes(from, to) {
  const straightMeters = meters(from.lat, from.lon, to.lat, to.lon)
  const walkMeters = straightMeters * WALK_DETOUR_RATIO
  return Math.max(1, Math.round(walkMeters / WALK_METERS_PER_MINUTE))
}
