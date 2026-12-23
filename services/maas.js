import { tdxGet } from './tdx.js'
import { log } from '../utils/logger.js'
import { meters } from '../utils/distance.js'
import { metersToMrt, normalizeMrtName } from '../utils/staticData.js'

const NO_SERVICE_CODE = 40001

// 起訖接駁只能步行（使用者不開車），步行上限：
//   先用 15 分鐘查；10 分鐘時，校園等離站牌較遠的地方整條路線都查不到
//   （實測校區內走到站牌約 10 分鐘出頭就回傳 0 條路線）
//   15 分鐘還是 0 條路線時，放寬到 30 分鐘再查一次
export const WALK_LIMITS = [15, 30]
// 查到路線但完全沒有捷運時，用 10 分鐘補查一次，只取有捷運的路線
//   （實測同一趟用 15 分鐘查只有公車，用 10 分鐘查就有捷運）
export const MRT_WALK_LIMIT = 10

// 起點離捷運站這麼近（步行約 15 分鐘）時，到慣用轉乘站只查捷運；較遠時才讓 MaaS 接公車
const WALK_TO_MRT_METERS = 800
const TRANSIT = { all: '5,6', mrt: '6' } // 5 公車、6 捷運

const hasMrt = (route) => (route.sections ?? []).some((s) => s.transport?.mode === 'MRT')

/**
 * 呼叫 TDX MaaS 規劃大眾運輸路線（只負責呼叫 API，路線判斷在 utils/route.js）
 * @param {{lat: number, lon: number}} origin 起點
 * @param {{lat: number, lon: number}} destination 目的地
 * @param {{get?: Function, write?: Function, via?: Station, boardAt?: Station, now?: () => number}} [deps]
 *   get、write：測試時可替換 API 呼叫與紀錄
 *   via：目的地的慣用轉乘站，另外查「搭捷運到這一站再換車」並加入結果
 *   boardAt：出發地的慣用轉乘站，先到這一站再搭捷運
 *   Station：{name, lat, lon}
 * @returns {Promise<{status: 'success' | 'no_route' | 'no_service', routes: object[], walkLimit: number, extraMrt?: number}>}
 *   no_service：目前時段沒有大眾運輸（例如已過末班車）
 *   walkLimit：查到路線時用的步行上限（分鐘）
 *   extraMrt：有補查捷運時，補到幾條路線
 *   API 異常時會丟出錯誤，呼叫端要和「沒有路線」分開處理
 */
export default async function routing(origin, destination, deps = {}) {
  const [result, viaRoute] = await Promise.all([
    routeWithRetry(origin, destination, deps),
    routeVia(origin, destination, deps),
  ])
  if (viaRoute) {
    // MaaS 整趟查不到路線時，慣用轉乘站的走法仍然可以搭
    return { ...result, status: 'success', routes: [...result.routes, viaRoute] }
  }
  return addMrtRoutes(result, origin, destination, deps)
}

/** 依步行上限查詢，查不到路線時放寬再查 */
async function routeWithRetry(origin, destination, deps) {
  let result
  for (const walkLimit of WALK_LIMITS) {
    result = { ...(await routeOnce(origin, destination, walkLimit, deps)), walkLimit }
    if (result.status !== 'no_route') break
  }
  return result
}

/** 完全沒有捷運時補查一次 */
async function addMrtRoutes(result, origin, destination, deps) {
  if (
    result.status !== 'success' ||
    result.walkLimit <= MRT_WALK_LIMIT ||
    result.routes.some(hasMrt)
  ) {
    return result
  }

  // 補查失敗不影響已經查到的路線；使用者在等回覆，所以不重試
  let extra = []
  try {
    const more = await routeOnce(origin, destination, MRT_WALK_LIMIT, deps, EXTRA)
    extra = more.routes.filter(hasMrt)
  } catch {
    // 錯誤已在 routeOnce 記錄
  }
  return { ...result, routes: [...result.routes, ...extra], extraMrt: extra.length }
}

// ---------- 慣用轉乘站 ----------

// MaaS 的時間是台灣時間；Render 的主機時區是 UTC，要自己指定時區
const toMs = (time) => Date.parse(`${time.slice(0, 19)}+08:00`)
const toLocal = (ms) => new Date(ms + 8 * 3600 * 1000).toISOString().slice(0, 19)

const STATION_WALK_MINUTES = 5 // 到轉乘站的捷運要在那一站下車，不要在別站下車再走過去
const MAX_LATE_MS = 10 * 60 * 1000 // MaaS 會給幾分鐘前開走的捷運，順延到下一班；超過就不算

const transitOf = (route) => route.sections.filter((s) => s.type === 'transit')
const isMrt = (section) => section?.transport?.mode === 'MRT'
const startsWithMrt = (route) => isMrt(transitOf(route)[0])
const alightsAt = (station) => (route) => {
  const last = transitOf(route).at(-1)
  return isMrt(last) && normalizeMrtName(last.arrival?.place?.name ?? '') === station.name
}

/**
 * 要分段查詢的行程，沒有可用的慣用轉乘站時回傳空陣列
 *   起點 →（出發地的轉乘站）→ 搭捷運 →（目的地的轉乘站）→ 目的地
 */
function viaLegs(origin, destination, { via, boardAt }) {
  const near = (station) =>
    meters(origin.lat, origin.lon, station.lat, station.lon) <= WALK_TO_MRT_METERS
  if (via && near(via)) return [] // 已經在轉乘站附近：直接查整趟就好
  // 已經在出發地的轉乘站、或兩邊設成同一站時，不用另外查到那一站的車
  const board = boardAt && !near(boardAt) && boardAt.name !== via?.name ? boardAt : null
  if (!via && !board) return []

  const legs = []
  if (board) legs.push({ from: origin, to: board })
  if (via) {
    const onlyMrt = board || metersToMrt(origin) <= WALK_TO_MRT_METERS
    legs.push({
      from: board ?? origin,
      to: via,
      transit: onlyMrt ? TRANSIT.mrt : TRANSIT.all,
      lastWalk: STATION_WALK_MINUTES,
      accept: alightsAt(via),
    })
    legs.push({ from: via, to: destination })
  } else {
    legs.push({ from: board, to: destination, accept: startsWithMrt })
  }
  return legs
}

/**
 * 分段查詢再接起來，每一段都從上一段到站的時間開始查
 *   MaaS 查整趟時常常不給這種走法，但分開查每一段都有
 * @returns {Promise<object | null>} 和 MaaS 相同格式的路線（多一個 via 站名），接不起來時為 null
 */
async function routeVia(origin, destination, deps) {
  const legs = viaLegs(origin, destination, deps)
  if (!legs.length) return null

  const now = (deps.now ?? Date.now)()
  let time = now
  let start = null
  const sections = []
  try {
    for (const [i, leg] of legs.entries()) {
      const { transit, lastWalk, accept = () => true } = leg
      const options = { ...EXTRA, transit, lastWalk, ...(i > 0 ? { depart: toLocal(time) } : {}) }
      const { routes } = await routeOnce(leg.from, leg.to, WALK_LIMITS[0], deps, options)
      const best = routes
        .filter(accept)
        .map((route) => {
          const late = Math.max(0, time - toMs(route.start_time))
          return {
            route,
            late,
            start: toMs(route.start_time) + late,
            end: toMs(route.end_time) + late,
          }
        })
        // 到站前就開走的公車搭不到；捷運班次密集，順延到下一班
        .filter((c) => i === 0 || c.late === 0 || (startsWithMrt(c.route) && c.late <= MAX_LATE_MS))
        .sort((a, b) => a.end - b.end)[0]
      if (!best) return null

      if (i === 0) start = best.start
      else
        sections.push({ type: 'waiting', travelSummary: { duration: (best.start - time) / 1000 } })
      sections.push(...best.route.sections)
      time = best.end
    }
  } catch {
    return null // 錯誤已在 routeOnce 記錄；不影響整趟查詢的結果
  }
  return {
    via: legs
      .slice(1)
      .map((leg) => leg.from.name)
      .join('、'),
    start_time: toLocal(start),
    end_time: toLocal(time),
    travel_time: (time - start) / 1000,
    sections,
  }
}

// 額外的查詢：使用者在等回覆，所以不重試
const EXTRA = { timeout: 10000, maxRetries: 0 }

async function routeOnce(
  origin,
  destination,
  walkLimit,
  { get = tdxGet, write = log } = {},
  { transit = TRANSIT.all, depart, lastWalk = walkLimit, ...options } = {
    timeout: 20000,
    maxRetries: 1,
  },
) {
  // TDX 參數一律用逗號分隔的字串，不能傳陣列
  const params = {
    origin: `${origin.lat},${origin.lon}`,
    destination: `${destination.lat},${destination.lon}`,
    gc: 1, // 1 最短時間
    top: 10, // 多取一些候選，經過同路線合併與剔除後最多顯示 3 個
    transit,
    // 轉乘等車 0–30 分鐘
    //   下限 0：捷運幾分鐘就一班，設 5 分鐘時，等 1～2 分鐘就能上車的捷運轉乘會整條路線被排除
    //   上限 30：設 15 分鐘時，班距長的客運轉乘會整條路線被排除，只剩繞遠路的方案
    transfer_time: '0,30',
    first_mile_mode: 0,
    first_mile_time: walkLimit,
    last_mile_mode: 0,
    last_mile_time: lastWalk,
    ...(depart ? { depart } : {}), // 沒有指定時從現在出發；只接受未來的時間
  }

  try {
    const data = await get('/maas/routing', params, options)
    const routes = data?.data?.routes ?? []
    const status = routes.length > 0 ? 'success' : 'no_route'

    await write('maas', { params, status, resultCount: routes.length, results: data })

    return { status, routes }
  } catch (error) {
    // 實測：已過末班車、還沒有首班車時，TDX 不回傳空路線，而是回 40001「API spec params is wrong」
    // （同一組參數白天可以查到路線），視為目前沒有車可搭，不當成服務故障
    if (error.response?.data?.error?.code === NO_SERVICE_CODE) {
      await write('maas', { params, status: 'no_service', response: error.response.data })
      return { status: 'no_service', routes: [] }
    }

    await write('maas', {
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
