// 導航
//   選目的地 → 10 分鐘內分享位置 → 方案 carousel → 選方案 → 第一段的即時資訊
//   導航中再次分享位置：照著選定的方案走
//     在方案某一段的上車站附近 → 回覆那一段的即時資訊（更新倒數、或下車後的下一段）
//     不在方案的任何站附近 → 重新規劃並再給一次方案卡
//   12 小時沒有再分享位置，視為已抵達並清除導航狀態
import { randomUUID } from 'node:crypto'
import maas from '../services/maas.js'
import { planRoutes, describePlan, estimateWalkMinutes, MAX_WALK_MINUTES } from '../utils/route.js'
import { meters } from '../utils/distance.js'
import { findMrtStationIDs, getMrtStation } from '../utils/staticData.js'
import { omit } from '../utils/userStore.js'
import {
  getBusRealtimeMany,
  soonestSeconds,
  getMrtRealtime,
  calibratePlans,
  formatQueryTime,
} from '../utils/realtime.js'
import { buildSavedPlacesBubble, PLACE_SLOTS } from '../templates/places.js'
import { buildPlanCarousel } from '../templates/plan.js'
import { buildBusBubble } from '../templates/bus.js'
import { buildMrtBubble } from '../templates/mrt.js'
import { flexMessage, carousel } from '../templates/flex.js'
import {
  TEXT,
  textMessage,
  locationMessage,
  locationQuickReply,
  realtimeQuickReply,
} from './messages.js'

export const FIRST_LOCATION_MS = 10 * 60 * 1000 // 選目的地後 10 分鐘內要分享位置
export const ARRIVAL_MS = 12 * 60 * 60 * 1000 // 12 小時沒有新位置視為已抵達
// 離方案某一段的上車站多近，算是「在這一段」（捷運站座標是車站中心，出入口可能離 300 公尺以上）
export const NEAR_STOP_METERS = 500
// 離公車站牌這麼近就算已經在站牌，不用再傳站牌位置（GPS 誤差、站牌在對面或路口另一邊）
export const AT_STOP_METERS = 100

// 離常用地點多近，算是從那裡出發
export const NEAR_PLACE_METERS = 800

const distanceTo = (origin, place) =>
  place?.lat != null ? meters(origin.lat, origin.lon, place.lat, place.lon) : Infinity

const newId = () => randomUUID().slice(0, 8)

/**
 * 存進導航狀態的方案只留導航用得到的部分：總時間與各段大眾運輸
 * （步行段不需要；Google Sheets 一格最多 5 萬字）
 */
export const slimPlan = (plan) => ({
  totalMinutes: plan.totalMinutes,
  segments: plan.segments.filter((s) => s.kind !== 'walk'),
})

/** 目前有效的導航狀態，逾時回傳 null */
const activeNav = (state, now) => (state.nav && state.nav.expiresAt > now ? state.nav : null)

/** 開始導航卡；三個欄位都沒設定時改為提示先設定 */
export async function showSavedPlaces(userId, { store }, intro) {
  const places = await store.getPlaces(userId)
  if (!PLACE_SLOTS.some((s) => places[s.key])) return [textMessage(TEXT.noPlaces)]
  return [
    ...(intro ? [textMessage(intro)] : []),
    flexMessage('我的目的地', buildSavedPlacesBubble(places)),
  ]
}

/** 開始導航卡的「開始導航」：start_nav:<slot> */
export async function startNavigation(userId, slot, { store, now }) {
  const label = PLACE_SLOTS.find((s) => s.key === slot)?.label
  const dest = (await store.getPlaces(userId))[slot]
  if (!label || !dest) return [textMessage(TEXT.slotEmpty(label ?? '這個地點'))]

  await store.updateState(userId, (s) => ({
    ...s,
    nav: { slot, dest, stage: 'await_location', expiresAt: now() + FIRST_LOCATION_MS },
  }))
  return [textMessage(TEXT.navStart(dest.name), locationQuickReply())]
}

const stationOf = (place) =>
  place?.transfer ? getMrtStation(findMrtStationIDs(place.transfer)[0]) : null

/** 從常用地點附近出發時，也使用那個地點的慣用轉乘站（例如從住家出發，先到住家的轉乘站搭捷運） */
function departureStation(places, slot, origin) {
  const from = PLACE_SLOTS.map((s) => s.key)
    .filter((key) => key !== slot && places[key]?.transfer)
    .map((key) => places[key])
    .sort((a, b) => distanceTo(origin, a) - distanceTo(origin, b))[0]
  return from && distanceTo(origin, from) <= NEAR_PLACE_METERS ? stationOf(from) : null
}

async function plan(origin, { dest, slot }, places, deps) {
  const via = stationOf(dest)
  const boardAt = departureStation(places, slot, origin)
  const result = await (deps.maas ?? maas)(
    origin,
    { lat: dest.lat, lon: dest.lon },
    { ...(via ? { via } : {}), ...(boardAt ? { boardAt } : {}) },
  )
  if (result.status !== 'success') {
    console.log(`[路線規劃] ${dest.name}：${result.status}`)
    return { noService: result.status === 'no_service', plans: [] }
  }
  // 用即時到站校正第一段公車的等車時間，再重新排序
  const dropped = []
  const plans = await calibratePlans(planRoutes(result.routes, dropped), deps.realtime, dropped)
  logPlans(dest, result, plans, dropped)
  return { noService: false, plans }
}

/** 在 Render Logs 留下規劃結果與剔除原因，方便查方案為什麼怪（只有站名與路線，不含座標） */
function logPlans(dest, result, plans, dropped) {
  const extra = result.extraMrt == null ? '' : `，補查捷運 ${result.extraMrt} 條`
  const walk = result.walkLimit ? `（步行上限 ${result.walkLimit} 分${extra}）` : ''
  const lines = [
    `[路線規劃] ${dest.name}：MaaS ${result.routes.length} 條${walk}`,
    ...plans.map((p, i) => `  方案${i + 1} ${describePlan(p)}${p.via ? '（慣用轉乘站）' : ''}`),
    ...dropped.map((d) => `  剔除（${d.reason}） ${describePlan(d.plan)}`),
  ]
  console.log(lines.join('\n'))
}

/**
 * 在最後一則訊息加上「分享位置」快速按鈕（LINE 只顯示最後一則的快速按鈕）
 * 導航中下車或走到下一站時，點一下就能看下一段，不用找選單
 */
const withQuickReply = (messages, quickReply) =>
  messages.map((m, i) => (i === messages.length - 1 ? { ...m, quickReply } : m))
const withShareButton = (messages) => withQuickReply(messages, locationQuickReply())
// 到站卡：「更新到站時間」＋「分享位置」
const withRealtimeButtons = (messages) => withQuickReply(messages, realtimeQuickReply())

/** 只需步行：目的地的位置 + 步行時間 */
const walkReply = (dest, minutes) => [
  locationMessage(dest.name, dest.address, dest.lat, dest.lon),
  textMessage(TEXT.walkOnly(dest.name, minutes)),
]

/**
 * 回覆某一段的即時資訊
 *   搭公車：上車站牌的位置 + 公車到站卡
 *   搭捷運：捷運到站卡
 */
export async function replyForSegment(seg, deps = {}, { atStop = false, others = [] } = {}) {
  if (seg.kind === 'mrt') {
    const data = await getMrtRealtime(seg, deps.realtime)
    return withRealtimeButtons([flexMessage(`${data.lineName} 到站資訊`, buildMrtBubble(data))])
  }
  // 其他方案的第一段公車也一起查（錯過公車時可以改搭），同一次 API 呼叫
  const [data, ...rest] = await getBusRealtimeMany(
    [seg, ...others.map((o) => o.seg)],
    deps.realtime,
  )
  const extra = rest
    .map((d, i) => ({ data: d, no: others[i].no }))
    .sort((x, y) => soonestSeconds(x.data) - soonestSeconds(y.data))
  const chosenLabel = others.length ? `你選的方案${seg.planNo ? ` ${seg.planNo}` : ''}` : null
  const card = extra.length
    ? carousel([
        buildBusBubble(data, chosenLabel),
        ...extra.map((x) => buildBusBubble(x.data, `方案 ${x.no}`)),
      ])
    : buildBusBubble(data)
  return withRealtimeButtons([
    // 已經在站牌的人只需要倒數，找不到站牌的人才需要站牌位置
    ...(seg.board.lat != null && !atStop
      ? [locationMessage(seg.board.name, '公車站牌', seg.board.lat, seg.board.lon)]
      : []),
    flexMessage(`${data.stopName} 公車到站資訊`, card),
  ])
}

/**
 * 其他方案第一段的公車（選定方案的第一段才附上）
 * 上車站與路線都和選定方案一樣的不重複列出；第一段是捷運的方案不列（班距短）
 */
function otherFirstBuses(nav, planNo) {
  const keyOf = (seg) => `${seg.board.name}|${seg.routes?.join()}`
  const seen = new Set()
  const chosen = nav.plans?.[planNo - 1]?.segments[0]
  if (chosen) seen.add(keyOf(chosen))
  const result = []
  ;(nav.plans ?? []).forEach((p, i) => {
    const seg = p.segments[0]
    if (i + 1 === planNo || seg?.kind !== 'bus' || seen.has(keyOf(seg))) return
    seen.add(keyOf(seg))
    result.push({ seg, no: i + 1 })
  })
  return result
}

/**
 * 目前位置在方案的哪一段：從目前這一段開始往後找，第一個上車站在附近的
 * （還在等車 → 同一段；下車走到轉乘站 → 下一段）
 */
export function findSegmentNear(segments, origin, from = 0) {
  for (let i = from; i < segments.length; i++) {
    const { lat, lon } = segments[i].board
    if (lat != null && distanceTo(origin, { lat, lon }) <= NEAR_STOP_METERS) return i
  }
  return -1
}

/** 收到位置訊息 */
export async function onLocation(userId, origin, deps) {
  const { store, now } = deps
  const nav = activeNav(await store.getState(userId), now())

  // 未導航：不儲存位置，請使用者先選目的地
  if (!nav) {
    await store.updateState(userId, (s) => omit(s, 'nav'))
    return showSavedPlaces(userId, deps, TEXT.pickDestFirst)
  }

  // 步行 10 分鐘內可到：不規劃路線，直接回覆目的地位置（MaaS 不會給純步行方案）
  const walkMinutes = estimateWalkMinutes(origin, nav.dest)
  if (walkMinutes <= MAX_WALK_MINUTES) {
    await store.updateState(userId, (s) => ({
      ...s,
      nav: { ...s.nav, stage: 'navigating', expiresAt: now() + ARRIVAL_MS },
    }))
    return withShareButton(walkReply(nav.dest, walkMinutes))
  }

  // 已選過方案：照著方案走，回覆目前所在那一段的即時資訊
  let intro = null
  if (nav.stage === 'navigating' && nav.plan) {
    const i = findSegmentNear(nav.plan.segments, origin, nav.segIndex ?? 0)
    if (i >= 0) {
      await store.updateState(userId, (s) => ({
        ...s,
        nav: { ...s.nav, segIndex: i, expiresAt: now() + ARRIVAL_MS },
      }))
      const seg = { ...nav.plan.segments[i], planNo: nav.planNo }
      return replyForSegment(seg, deps, {
        atStop: distanceTo(origin, seg.board) <= AT_STOP_METERS,
        others: i === 0 && nav.planNo ? otherFirstBuses(nav, nav.planNo) : [],
      })
    }
    intro = TEXT.offPlan // 不在方案的任何站附近，重新規劃
  }

  let plans, noService
  try {
    ;({ plans, noService } = await plan(origin, nav, await store.getPlaces(userId), deps))
  } catch {
    return [textMessage(TEXT.routeFailed, locationQuickReply())]
  }
  // 沒有車時只提示，不提供首班車方案
  if (noService) return [textMessage(TEXT.noService)]
  if (plans.length === 0) return [textMessage(TEXT.noRoute)]

  // 第一次分享位置、還沒選方案、或偏離原方案：回覆方案 carousel
  const setId = newId()
  await store.updateState(userId, (s) => ({
    ...s,
    nav: {
      ...s.nav,
      stage: 'choosing',
      plan: null,
      planNo: null,
      // 不儲存使用者的座標，只記住是否已經在各方案第一段的上車站
      plans: plans.map((p) => {
        const slim = slimPlan(p)
        return { ...slim, atStop: distanceTo(origin, slim.segments[0]?.board) <= AT_STOP_METERS }
      }),
      setId,
      expiresAt: now() + ARRIVAL_MS,
    },
  }))
  return [
    ...(intro ? [textMessage(intro)] : []),
    flexMessage(
      `前往 ${nav.dest.name} 的方案`,
      buildPlanCarousel(plans, {
        destName: nav.dest.name,
        queryTime: formatQueryTime(new Date(now())),
        setId,
      }),
    ),
  ]
}

/** 方案卡的「選這個」：pick_plan:<setId>:<n> */
export async function pickPlan(userId, setId, n, deps) {
  const { store, now } = deps
  const nav = activeNav(await store.getState(userId), now())
  const chosen = nav?.setId === setId ? nav.plans?.[n - 1] : null
  if (!chosen) return [textMessage(TEXT.expired)]

  // 記住選定的方案，之後再分享位置都照這個方案走；同一組方案卡可以改選其他方案
  await store.updateState(userId, (s) => ({
    ...s,
    nav: { ...s.nav, stage: 'navigating', plan: chosen, planNo: n, segIndex: 0 },
  }))
  const seg = chosen.segments[0]
  return seg
    ? replyForSegment({ ...seg, planNo: n }, deps, {
        atStop: chosen.atStop,
        others: otherFirstBuses(nav, n),
      })
    : withShareButton(walkReply(nav.dest, chosen.totalMinutes))
}

/**
 * 到站卡的「更新到站時間」：refresh
 * 不需要位置，重新查詢目前這一段的即時資訊（還在第一段時，其他方案的公車也一起更新）
 * 不再傳站牌位置（第一次回覆時已經傳過）
 */
export async function refreshRealtime(userId, deps) {
  const { store, now } = deps
  const nav = activeNav(await store.getState(userId), now())
  const i = nav?.segIndex ?? 0
  const seg = nav?.stage === 'navigating' ? nav.plan?.segments[i] : null
  if (!seg) return [textMessage(TEXT.expired)]

  await store.updateState(userId, (s) => ({
    ...s,
    nav: { ...s.nav, expiresAt: now() + ARRIVAL_MS },
  }))
  return replyForSegment({ ...seg, planNo: nav.planNo }, deps, {
    atStop: true,
    others: i === 0 && nav.planNo ? otherFirstBuses(nav, nav.planNo) : [],
  })
}
