// 把 MaaS 回傳的路線，整理成程式比較好用的「方案」（plan）
//
// 一個方案由好幾段（segment）組成，kind 是這一段的種類：
//   walk 步行：minutes 走幾分鐘、to 走到哪裡
//   bus  公車：minutes 搭幾分鐘、waitMinutes 等幾分鐘、board 上車站、alight 下車站、
//              routes 可以搭的公車、stopCount 搭幾站
//   mrt  捷運：和公車一樣有 minutes、waitMinutes、board、alight，
//              另外有 line 路線代號、lineName 路線名稱、lineColor 路線顏色、stations 經過幾站

import { findMrtLineID, getMrtLine } from './staticData.js'

// ---------- 小工具 ----------

/** 秒變成分鐘，四捨五入 */
function toMinutes(seconds) {
  return Math.round((seconds ?? 0) / 60)
}

/** 把 MaaS 的地點整理成 { name, lat, lon } */
function toPlace(maasPlace) {
  return {
    name: maasPlace?.name ?? '',
    lat: maasPlace?.location?.lat,
    lon: maasPlace?.location?.lng, // MaaS 的經度叫 lng，我們統一叫 lon
  }
}

/** 取出方案中搭車的部分（不包含步行） */
export function getTransitSegments(plan) {
  return plan.segments.filter((segment) => segment.kind !== 'walk')
}

/** 取出方案的第一段車，整趟都是步行時是 undefined */
export function getFirstTransit(plan) {
  return plan.segments.find((segment) => segment.kind !== 'walk')
}

// ---------- 整理每一段 ----------

/** 加入一段步行；上一段也是步行的話，就合併成一段 */
function addWalk(segments, section) {
  const minutes = toMinutes(section.travelSummary?.duration)
  const destination = toPlace(section.arrival?.place)

  const lastSegment = segments.at(-1)
  if (lastSegment?.kind === 'walk') {
    lastSegment.minutes += minutes
    lastSegment.to = destination
  } else {
    segments.push({ kind: 'walk', minutes: minutes, to: destination })
  }
}

/** 把一段搭車整理成 bus 或 mrt */
function createTransitSegment(section, waitMinutes) {
  const transport = section.transport ?? {}
  const middleStopCount = section.intermediateStops?.length ?? 0 // 中間經過幾站，不含上下車站

  // 公車和捷運都有的欄位
  const common = {
    minutes: toMinutes(section.travelSummary?.duration),
    waitMinutes: waitMinutes,
    board: toPlace(section.departure?.place),
    alight: toPlace(section.arrival?.place),
    headsign: transport.headsign ?? '', // 車頭顯示的方向
    departTime: section.departure?.time ?? null,
    arriveTime: section.arrival?.time ?? null,
  }

  if (transport.mode === 'MRT') {
    const line = findMrtLineID(transport.name) // 機場捷運不在我們的資料裡，會是 null
    return {
      kind: 'mrt',
      ...common,
      line: line,
      lineName: transport.name ?? '',
      lineColor: line ? getMrtLine(line).color : transport.route_color || '',
      stations: middleStopCount + 2, // 加上車站和下車站
    }
  }
  return {
    kind: 'bus',
    ...common,
    routes: [transport.shortName || transport.name || ''],
    stopCount: middleStopCount + 1, // 上車站不算，下車站要算
  }
}

// ---------- 計算方案的統計資料 ----------

/**
 * 產生方案的識別文字，搭法一樣的方案會得到一樣的文字
 * 公車只看上下車站，不看是哪一條路線，之後才能把同樣站牌的公車合併
 */
function createPlanKey(plan) {
  const parts = getTransitSegments(plan).map((segment) => {
    const stops = `${segment.board.name}>${segment.alight.name}`
    if (segment.kind === 'mrt') return `M:${segment.line ?? segment.lineName}:${stops}`
    return `B:${stops}`
  })
  if (parts.length === 0) return 'walk'
  return parts.join('|')
}

/** 算出公車幾段、轉乘幾次、總共走幾分鐘等，直接加到方案裡 */
function addSummary(plan) {
  const transitSegments = getTransitSegments(plan)

  plan.busCount = 0 // 公車有幾段
  plan.walkMinutes = 0 // 總共走幾分鐘
  for (const segment of plan.segments) {
    if (segment.kind === 'bus') plan.busCount += 1
    if (segment.kind === 'walk') plan.walkMinutes += segment.minutes
  }

  plan.transfers = Math.max(transitSegments.length - 1, 0) // 搭 2 段車就是轉乘 1 次
  plan.type = transitSegments[0]?.kind ?? 'walk' // 先搭什麼車，全程步行才是 walk
  plan.key = createPlanKey(plan)
}

// ---------- 對外提供的函式 ----------

/**
 * 把一條 MaaS 路線整理成方案
 * @param {object} route MaaS 的路線
 * @returns {object} 方案，欄位有：
 *   totalMinutes 總時間、segments 每一段、busCount 公車段數、transfers 轉乘次數、
 *   walkMinutes 步行時間、type 先搭什麼車、key 識別文字、
 *   longWalk 是不是步行較長、via 慣用轉乘站的名稱（有經過才有）
 */
export function normalizeRoute(route) {
  const segments = []
  let waitMinutes = 0 // 搭下一班車之前要等幾分鐘

  for (const section of route.sections ?? []) {
    if (section.type === 'waiting') {
      waitMinutes += toMinutes(section.travelSummary?.duration)
    } else if (section.type === 'pedestrian' || section.type === 'pedestrian-station') {
      addWalk(segments, section) // pedestrian-station 是在車站裡面走路
    } else if (section.type === 'transit') {
      segments.push(createTransitSegment(section, waitMinutes))
      waitMinutes = 0 // 已經上車，重新計算
    }
  }

  const plan = {
    source: 'maas',
    totalMinutes: toMinutes(route.travel_time),
    longWalk: false,
    segments: segments,
  }
  if (route.via) plan.via = route.via
  addSummary(plan)
  return plan
}

/**
 * 把方案寫成一行文字，用在紀錄裡
 * 例如：45分 轉1 307[甲站>乙站] > 板南線[丙站>丁站]
 */
export function describePlan(plan) {
  const parts = getTransitSegments(plan).map((segment) => {
    // 公車最多寫 3 條路線，捷運寫路線名稱
    const name = segment.routes ? segment.routes.slice(0, 3).join('/') : segment.lineName
    return `${name}[${segment.board.name}>${segment.alight.name}]`
  })
  return `${plan.totalMinutes}分 轉${plan.transfers} ${parts.join(' > ')}`
}
