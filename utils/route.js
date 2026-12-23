// 路線判斷：把 MaaS 回傳的路線整理成最多 3 個方案
// 流程：整理格式 → 同路線合併 → 相鄰站合併 → 剔除與排序 → 挑選不同走法 → 保留慣用轉乘站方案
// 只做計算，不呼叫 API；MaaS 由 services/maas.js 呼叫，即時到站由 utils/realtime.js 處理
import { meters } from './distance.js'
import { findStopsByName, findBusRoutesBetween, findMrtLineID, getMrtLine } from './staticData.js'

export const MAX_PLANS = 3
export const MAX_BUS_SEGMENTS = 2 // 公車最多 2 段
export const MANY_BUS_FASTER_MINUTES = 30 // 公車超過 2 段，但比其他方案快 30 分鐘以上時保留
export const NEARBY_STOP_METERS = 400 // 上下車站相距 400 公尺內、搭同樣路線，視為同一種走法
export const SIMILAR_TIME_MINUTES = 10 // 排序：總時間差不到 10 分鐘視為差不多
export const LONG_WALK_EXTRA_MINUTES = 15 // 步行比最短者多 15 分鐘以上剔除
export const VIA_MAX_SLOWER_MINUTES = 45 // 慣用轉乘站方案比最快的慢這麼多時，不特別保留
export const MAX_WALK_MINUTES = 10 // 步行 ≤ 10 分鐘視為可走路
// 直線距離換算步行時間：實際路線約為直線的 1.3 倍，步行速度每分鐘約 70 公尺
const WALK_DETOUR = 1.3
const WALK_METERS_PER_MINUTE = 70
const STOP_MATCH_METERS = 300 // MaaS 站牌座標與 TDX 同名站牌的比對半徑

const minutes = (seconds) => Math.round((seconds ?? 0) / 60)
const place = (p) => ({ name: p?.name ?? '', lat: p?.location?.lat, lon: p?.location?.lng })

/**
 * 估算兩點間的步行分鐘數（直線距離 × 繞路係數）
 * MaaS 一定會安排搭車、不會給純步行方案，所以是否走路就能到用估算值判斷
 */
export function estimateWalkMinutes(from, to) {
  const m = meters(from.lat, from.lon, to.lat, to.lon) * WALK_DETOUR
  return Math.max(1, Math.round(m / WALK_METERS_PER_MINUTE))
}

// ---------- 整理 MaaS 格式 ----------

/**
 * 把一條 MaaS 路線轉成方案
 * segments：
 *   walk { kind, minutes, to }                   連續的步行（含站內步行）合併成一段
 *   bus  { kind, minutes, waitMinutes, board, alight, routes, stopCount, headsign }
 *   mrt  { kind, minutes, waitMinutes, board, alight, line, lineName, lineColor, stations, headsign }
 * waitMinutes 是 MaaS 預估的等車時間（估計值）
 */
export function normalizeRoute(route) {
  const segments = []
  let wait = 0

  for (const s of route.sections ?? []) {
    const mins = minutes(s.travelSummary?.duration)

    if (s.type === 'waiting') {
      wait += mins
      continue
    }

    if (s.type === 'pedestrian' || s.type === 'pedestrian-station') {
      const last = segments.at(-1)
      if (last?.kind === 'walk') {
        last.minutes += mins
        last.to = place(s.arrival?.place)
      } else {
        segments.push({ kind: 'walk', minutes: mins, to: place(s.arrival?.place) })
      }
      continue
    }

    if (s.type === 'transit') {
      const t = s.transport ?? {}
      const base = {
        minutes: mins,
        waitMinutes: wait,
        board: place(s.departure?.place),
        alight: place(s.arrival?.place),
        headsign: t.headsign ?? '',
        departTime: s.departure?.time ?? null,
        arriveTime: s.arrival?.time ?? null,
      }
      wait = 0

      if (t.mode === 'MRT') {
        const line = findMrtLineID(t.name)
        segments.push({
          kind: 'mrt',
          ...base,
          line, // 機場捷運等不在資料內的路線為 null
          lineName: t.name ?? '',
          lineColor: line ? getMrtLine(line).color : t.route_color || '',
          stations: (s.intermediateStops?.length ?? 0) + 2, // 含上下車站
        })
      } else {
        segments.push({
          kind: 'bus',
          ...base,
          routes: [t.shortName || t.name || ''],
          stopCount: (s.intermediateStops?.length ?? 0) + 1,
        })
      }
      continue
    }
    // 其他類型（例如 drive）理論上不會出現，因為 first/last_mile_mode 已設為步行
  }

  return summarize({
    source: 'maas',
    totalMinutes: minutes(route.travel_time),
    longWalk: false,
    segments,
    ...(route.via ? { via: route.via } : {}), // 在慣用轉乘站換車的方案（services/maas.js）
  })
}

// 由 segments 計算方案的統計欄位
function summarize(plan) {
  const transit = plan.segments.filter((s) => s.kind !== 'walk')
  plan.busCount = transit.filter((s) => s.kind === 'bus').length
  // 轉乘數 = 大眾運輸段數 − 1（步行不計入）
  plan.transfers = Math.max(transit.length - 1, 0)
  plan.walkMinutes = plan.segments
    .filter((s) => s.kind === 'walk')
    .reduce((sum, s) => sum + s.minutes, 0)
  // 方案類型：忽略開頭走到站牌的步行，以第一個大眾運輸工具判斷；全程步行才是 walk
  plan.type = transit[0]?.kind ?? 'walk'
  plan.key = planKey(plan)
  return plan
}

// 行程識別：上車站 → 轉乘點 → 下車站，公車不看車號，捷運看路線
const planKey = (plan) =>
  plan.segments
    .filter((s) => s.kind !== 'walk')
    .map((s) =>
      s.kind === 'mrt'
        ? `M:${s.line ?? s.lineName}:${s.board.name}>${s.alight.name}`
        : `B:${s.board.name}>${s.alight.name}`,
    )
    .join('|') || 'walk'

// ---------- 同路線合併 ----------

/**
 * 同一行程只留最快的一個；公車段補上同站上下車的其他公車
 * 例：905 / 643 / 648 都從建業路到捷運新店區公所站，合併成同一段
 */
export function mergeSameItinerary(plans) {
  const byKey = new Map()
  for (const p of plans) {
    const old = byKey.get(p.key)
    const best = !old || p.totalMinutes < old.totalMinutes ? p : old
    best.via ??= p.via ?? old?.via
    byKey.set(p.key, best)
  }

  const merged = [...byKey.values()]
  for (const p of merged) {
    for (const seg of p.segments) {
      if (seg.kind === 'bus') addAlternativeBuses(seg)
    }
  }
  return merged
}

// 用站名 + 座標找 TDX 站牌，再找所有一班可達的公車
function addAlternativeBuses(seg) {
  const near = (pt) => ({ lat: pt.lat, lon: pt.lon, radius: STOP_MATCH_METERS })
  const board = findStopsByName(seg.board.name, near(seg.board)).map((s) => s.uid)
  const alight = findStopsByName(seg.alight.name, near(seg.alight)).map((s) => s.uid)
  if (board.length === 0 || alight.length === 0) {
    // MaaS 站名與 TDX 不一致時，只保留 MaaS 提供的公車
    seg.busOptions = []
    return
  }

  seg.busOptions = findBusRoutesBetween(board, alight)
  for (const name of seg.busOptions.map((r) => r.routeName)) {
    if (!seg.routes.includes(name)) seg.routes.push(name)
  }
}

// ---------- 剔除與排序 ----------

/**
 * 依公車段數與步行時間剔除方案，再排序
 * @param {object[]} plans
 * @param {Array<{plan, reason}>} [dropped] 收集被剔除的方案與原因（記錄用）
 */
export function filterAndSort(plans, dropped = []) {
  // 超過 2 段公車的剔除；比 2 段以內最快的方案快 30 分鐘以上，或沒有其他方案時保留
  const fastestFew = Math.min(
    ...plans.filter((p) => p.busCount <= MAX_BUS_SEGMENTS).map((p) => p.totalMinutes),
  )
  let list = []
  for (const p of plans) {
    if (p.busCount <= MAX_BUS_SEGMENTS || fastestFew - p.totalMinutes >= MANY_BUS_FASTER_MINUTES) {
      list.push(p)
    } else {
      dropped.push({ plan: p, reason: `公車 ${p.busCount} 段` })
    }
  }

  // 步行比最短者多 15 分鐘以上剔除；剔除後只剩一個時補回並標示「步行較長」
  const minWalk = Math.min(...list.map((p) => p.walkMinutes))
  const ok = list.filter((p) => p.walkMinutes - minWalk < LONG_WALK_EXTRA_MINUTES)
  const long = list.filter((p) => p.walkMinutes - minWalk >= LONG_WALK_EXTRA_MINUTES)
  if (ok.length <= 1) {
    for (const p of long) p.longWalk = true
    list = [...ok, ...long]
  } else {
    for (const p of long) dropped.push({ plan: p, reason: `步行 ${p.walkMinutes} 分` })
    list = ok
  }

  // 還沒查公車即時到站，先不比誰先上車，避免很快的公車方案在挑選時就被捷運擠掉
  return orderPlans(list, { compareBoarding: false })
}

/** 從出發到坐上第一班車的時間：前面的步行 + 等車（即時校正後即為下一班車到站時間） */
export function boardMinutes(plan) {
  let walk = 0
  for (const s of plan.segments) {
    if (s.kind === 'walk') walk += s.minutes
    else return walk + (s.waitMinutes ?? 0)
  }
  return walk
}

/**
 * 是否知道多久能上車
 *   捷運：班次密集且規律，走到車站就算能上車
 *   公車：要有即時預估到站時間（utils/realtime.js calibratePlans 設定）
 */
const hasBoardTime = (plan) => {
  const first = plan.segments.find((s) => s.kind !== 'walk')
  return first?.kind === 'mrt' || first?.realtime === true
}

/**
 * 方案排序
 *   1. 步行較長的排最後
 *   2. 總時間差 10 分鐘以上：快的排前面，不管轉乘次數
 *   3. 總時間差不多（以最快者為準，差不到 10 分鐘為一組）：最快上車的在前，再來轉乘少的在前
 *      先搭捷運的方案，走到車站就算能上車；先搭公車的方案，用即時到站時間計算
 *      MaaS 的第一段等車一律是 0（它把出發時間排在公車來之前），
 *      所以沒有即時預估時間的公車方案排在後面
 */
function orderPlans(plans, { compareBoarding = true } = {}) {
  const byTime = [...plans].sort((a, b) => a.totalMinutes - b.totalMinutes)
  const result = []
  for (const longWalk of [false, true]) {
    let rest = byTime.filter((p) => Boolean(p.longWalk) === longWalk)
    while (rest.length) {
      const limit = rest[0].totalMinutes + SIMILAR_TIME_MINUTES
      const group = rest.filter((p) => p.totalMinutes < limit)
      rest = rest.filter((p) => p.totalMinutes >= limit)
      group.sort((a, b) => {
        const ka = compareBoarding && hasBoardTime(a)
        const kb = compareBoarding && hasBoardTime(b)
        if (ka !== kb) return ka ? -1 : 1
        return (
          (ka ? boardMinutes(a) - boardMinutes(b) : 0) ||
          a.transfers - b.transfers ||
          a.totalMinutes - b.totalMinutes
        )
      })
      result.push(...group)
    }
  }
  return result
}

/** 重新排序（即時資料校正總時間後使用） */
export const sortPlans = (plans) => orderPlans(plans)

/** 記錄用的方案摘要，例如「45分 轉1 307[甲站>乙站] > 板南線[丙站>丁站]」（不含座標） */
export const describePlan = (p) =>
  `${p.totalMinutes}分 轉${p.transfers} ` +
  p.segments
    .filter((s) => s.kind !== 'walk')
    .map(
      (s) => `${s.routes?.slice(0, 3).join('/') ?? s.lineName}[${s.board.name}>${s.alight.name}]`,
    )
    .join(' > ')

// ---------- 同一種走法的變化 ----------

const transitOf = (plan) => plan.segments.filter((s) => s.kind !== 'walk')
const near = (a, b) =>
  a.lat != null && b.lat != null && meters(a.lat, a.lon, b.lat, b.lon) <= NEARBY_STOP_METERS

/** 兩段是否搭同樣的車：捷運同一條線；公車路線有重疊 */
const sameRide = (a, b) => {
  if (a.kind !== b.kind) return false
  if (a.kind === 'mrt') return (a.line ?? a.lineName) === (b.line ?? b.lineName)
  return a.routes.some((r) => b.routes.includes(r))
}

/**
 * 兩個方案是否只是相鄰站的變化（例如在「捷運丹鳳站」或「丹鳳」下車）：
 * 段數相同，每一段搭同樣的車，上下車站都相距 400 公尺內
 */
export function isNearbyVariant(a, b) {
  const ta = transitOf(a)
  const tb = transitOf(b)
  return (
    ta.length === tb.length &&
    ta.every(
      (s, i) => sameRide(s, tb[i]) && near(s.board, tb[i].board) && near(s.alight, tb[i].alight),
    )
  )
}

/** 合併相鄰站的變化，只留最快的 */
export function mergeNearbyVariants(plans, dropped = []) {
  const kept = []
  for (const p of [...plans].sort((a, b) => a.totalMinutes - b.totalMinutes)) {
    const same = kept.find((k) => isNearbyVariant(k, p))
    if (same) {
      same.via ??= p.via
      dropped.push({ plan: p, reason: '相鄰站的變化' })
    } else kept.push(p)
  }
  return kept
}

/** 方案的主要走法：有捷運看捷運路線，沒有捷運看第一段公車 */
export const corridorOf = (plan) => {
  const mrt = transitOf(plan).filter((s) => s.kind === 'mrt')
  if (mrt.length) return 'M:' + mrt.map((s) => s.line ?? s.lineName).join('>')
  const bus = transitOf(plan)[0]
  return bus ? 'B:' + [...bus.routes].sort().join('/') : 'walk'
}

/**
 * 從排好的方案選出最多 n 個：先選主要走法不同的，不夠再依原順序補；選出的維持原順序
 */
export function pickDiverse(sorted, n, dropped = []) {
  const chosen = new Set()
  const seen = new Set()
  for (const p of sorted) {
    if (chosen.size >= n) break
    if (!seen.has(corridorOf(p))) {
      seen.add(corridorOf(p))
      chosen.add(p)
    }
  }
  for (const p of sorted) {
    if (chosen.size >= n) break
    chosen.add(p)
  }
  for (const p of sorted) {
    if (!chosen.has(p)) dropped.push({ plan: p, reason: '超過 3 個方案（同一種走法）' })
  }
  return sorted.filter((p) => chosen.has(p))
}

// ---------- 主流程 ----------

/**
 * MaaS 路線 → 最多 3 個方案
 * @param {object[]} maasRoutes services/maas.js 回傳的 routes
 * @param {Array<{plan, reason}>} [dropped] 收集被剔除的方案與原因（記錄用）
 * @returns {object[]} 方案，第一個是最佳方案
 */
export function planRoutes(maasRoutes, dropped = []) {
  if (!maasRoutes?.length) return []

  const merged = mergeNearbyVariants(mergeSameItinerary(maasRoutes.map(normalizeRoute)), dropped)
  // 方案卡優先放不同走法，同一種走法的變化不要佔滿 3 個位置
  const top = pickDiverse(filterAndSort(merged, dropped), MAX_PLANS, dropped)
  return keepViaPlan(top, merged, dropped)
}

/**
 * 使用者設定了慣用轉乘站時，在那一站換車的方案一定列出（取代最後一個方案）
 * 例外：公車超過 2 段，或比最快的方案慢 45 分鐘以上（往反方向繞路）
 */
function keepViaPlan(top, merged, dropped) {
  const via = merged.find((p) => p.via)
  if (!via || top.includes(via) || via.busCount > MAX_BUS_SEGMENTS) return top
  if (top.length && via.totalMinutes - minTotal(top) >= VIA_MAX_SLOWER_MINUTES) return top

  const i = dropped.findIndex((d) => d.plan === via)
  if (i >= 0) dropped.splice(i, 1)
  const kept = top.slice(0, MAX_PLANS - 1)
  for (const p of top.slice(MAX_PLANS - 1)) dropped.push({ plan: p, reason: '超過 3 個方案' })
  return orderPlans([...kept, via], { compareBoarding: false })
}

const minTotal = (plans) => Math.min(...plans.map((p) => p.totalMinutes))
