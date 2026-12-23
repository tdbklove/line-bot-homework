import { tdxGet } from './tdx.js'
import { log } from '../utils/logger.js'
import { meters } from '../utils/distance.js'
import { metersToMrt } from '../utils/staticData.js'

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
 * @param {{get?: Function, write?: Function, via?: {name: string, lat: number, lon: number}, now?: () => number}} [deps]
 *   get、write：測試時可替換 API 呼叫與紀錄
 *   via：慣用轉乘站，另外查「搭捷運到這一站再換車」並加入結果
 * @returns {Promise<{status: 'success' | 'no_route' | 'no_service', routes: object[], walkLimit: number, extraMrt?: number}>}
 *   no_service：目前時段沒有大眾運輸（例如已過末班車）
 *   walkLimit：查到路線時用的步行上限（分鐘）
 *   extraMrt：有補查捷運時，補到幾條路線
 *   API 異常時會丟出錯誤，呼叫端要和「沒有路線」分開處理
 */
export default async function routing(origin, destination, deps = {}) {
  const [result, viaRoute] = await Promise.all([
    routeWithRetry(origin, destination, deps),
    deps.via ? routeVia(origin, deps.via, destination, deps) : null,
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

/**
 * 分兩段查詢再接起來：起點 → 搭捷運到慣用轉乘站，轉乘站 → 目的地（從捷運到站的時間開始查）
 *   MaaS 查整趟時常常不給這種走法，但分開查兩段都有
 * @returns {Promise<object | null>} 和 MaaS 相同格式的路線（多一個 via 站名），接不起來時為 null
 */
async function routeVia(origin, via, destination, deps) {
  // 已經在轉乘站附近：直接查整趟就好
  if (meters(origin.lat, origin.lon, via.lat, via.lon) <= WALK_TO_MRT_METERS) return null
  const walkLimit = WALK_LIMITS[0]
  try {
    const now = (deps.now ?? Date.now)()
    const transit = metersToMrt(origin) <= WALK_TO_MRT_METERS ? TRANSIT.mrt : TRANSIT.all
    const toStation = await routeOnce(origin, via, walkLimit, deps, { ...EXTRA, transit })
    const first = toStation.routes
      .filter((r) => r.sections.findLast((s) => s.type === 'transit')?.transport?.mode === 'MRT')
      .map((route) => {
        // MaaS 會給幾分鐘前已經開走的班次，改搭下一班，時間往後順延
        const late = Math.max(0, now - toMs(route.start_time))
        return { route, start: toMs(route.start_time) + late, end: toMs(route.end_time) + late }
      })
      .sort((a, b) => a.end - b.end)[0]
    if (!first) return null

    const depart = toLocal(first.end)
    const toDest = await routeOnce(via, destination, walkLimit, deps, { ...EXTRA, depart })
    const second = toDest.routes
      .filter((r) => toMs(r.start_time) >= first.end) // 到站前就開走的班次搭不到
      .sort((a, b) => toMs(a.end_time) - toMs(b.end_time))[0]
    if (!second) return null

    const wait = (toMs(second.start_time) - first.end) / 1000
    return {
      via: via.name,
      start_time: toLocal(first.start),
      end_time: second.end_time,
      travel_time: (toMs(second.end_time) - first.start) / 1000,
      sections: [
        ...first.route.sections,
        { type: 'waiting', travelSummary: { duration: wait } },
        ...second.sections,
      ],
    }
  } catch {
    return null // 錯誤已在 routeOnce 記錄；不影響整趟查詢的結果
  }
}

// 額外的查詢：使用者在等回覆，所以不重試
const EXTRA = { timeout: 10000, maxRetries: 0 }

async function routeOnce(
  origin,
  destination,
  walkLimit,
  { get = tdxGet, write = log } = {},
  { transit = TRANSIT.all, depart, ...options } = { timeout: 20000, maxRetries: 1 },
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
    last_mile_time: walkLimit,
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
