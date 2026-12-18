// 導航（交接文件 3.3、4.2–4.7）
//   選目的地 → 10 分鐘內分享位置 → 方案 carousel → 選方案 → 第一段的即時資訊
//   導航中再次分享位置：依目前位置重新規劃，直接回覆當下最好方案的即時資訊
//   12 小時沒有再分享位置，視為已抵達並清除導航狀態
import { randomUUID } from 'node:crypto'
import maas from '../services/maas.js'
import { planRoutes, estimateWalkMinutes, MAX_WALK_MINUTES } from '../utils/route.js'
import { omit } from '../utils/userStore.js'
import { getBusRealtime, getMrtRealtime, formatQueryTime } from '../utils/realtime.js'
import { buildSavedPlacesBubble, PLACE_SLOTS } from '../templates/places.js'
import { buildPlanCarousel } from '../templates/plan.js'
import { buildBusBubble } from '../templates/bus.js'
import { buildMrtBubble } from '../templates/mrt.js'
import { flexMessage } from '../templates/flex.js'
import { TEXT, textMessage, locationMessage, locationQuickReply } from './messages.js'

export const FIRST_LOCATION_MS = 10 * 60 * 1000 // 4.2 選目的地後 10 分鐘內要分享位置
export const ARRIVAL_MS = 12 * 60 * 60 * 1000 // 4.7 12 小時沒有新位置視為已抵達

const newId = () => randomUUID().slice(0, 8)

/**
 * 存進導航狀態的方案只留選方案後用得到的部分：總時間與第一段大眾運輸
 * （Google Sheets 一格最多 5 萬字，完整方案可能超過）
 */
export const slimPlan = (plan) => ({
  totalMinutes: plan.totalMinutes,
  segments: plan.segments.filter((s) => s.kind !== 'walk').slice(0, 1),
})

/** 目前有效的導航狀態，逾時回傳 null */
const activeNav = (state, now) => (state.nav && state.nav.expiresAt > now ? state.nav : null)

/** 3.3 開始導航卡；三個欄位都沒設定時改為提示先設定 */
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

async function plan(origin, dest, deps) {
  const result = await (deps.maas ?? maas)(origin, { lat: dest.lat, lon: dest.lon })
  return {
    noService: result.status === 'no_service',
    plans: result.status === 'success' ? planRoutes(result.routes) : [],
  }
}

/**
 * 在最後一則訊息加上「分享位置」快速按鈕（LINE 只顯示最後一則的快速按鈕）
 * 導航中下車或走到下一站時，點一下就能看下一段，不用找選單
 */
const withShareButton = (messages) =>
  messages.map((m, i) =>
    i === messages.length - 1 ? { ...m, quickReply: locationQuickReply() } : m,
  )

/** 只需步行：目的地的位置 + 步行時間（交接文件 4.5、4.6） */
const walkReply = (dest, minutes) => [
  locationMessage(dest.name, dest.address, dest.lat, dest.lon),
  textMessage(TEXT.walkOnly(dest.name, minutes)),
]

/**
 * 4.5 / 4.6 依方案第一段回覆
 *   先搭公車：上車站牌的位置 + 公車到站卡
 *   先搭捷運：捷運到站卡
 *   只需步行：目的地的位置
 * TODO: 4.6 需要搭公車時，原文寫「捷運到站倒數」，目前以公車到站倒數處理（待決 #5）
 */
export async function replyForPlan(plan, dest, deps = {}) {
  return withShareButton(await firstSegmentReply(plan, dest, deps))
}

async function firstSegmentReply(plan, dest, deps) {
  const seg = plan.segments.find((s) => s.kind !== 'walk')
  if (!seg) return walkReply(dest, plan.totalMinutes)
  if (seg.kind === 'mrt') {
    const data = await getMrtRealtime(seg, deps.realtime)
    return [flexMessage(`${data.lineName} 到站資訊`, buildMrtBubble(data))]
  }
  const data = await getBusRealtime(seg, deps.realtime)
  return [
    ...(seg.board.lat != null
      ? [locationMessage(seg.board.name, '公車站牌', seg.board.lat, seg.board.lon)]
      : []),
    flexMessage(`${data.stopName} 公車到站資訊`, buildBusBubble(data)),
  ]
}

/** 收到位置訊息 */
export async function onLocation(userId, origin, deps) {
  const { store, now } = deps
  const nav = activeNav(await store.getState(userId), now())

  // 4.3 未導航：不儲存位置，請使用者先選目的地
  if (!nav) {
    await store.updateState(userId, (s) => omit(s, 'nav'))
    return showSavedPlaces(userId, deps, TEXT.pickDestFirst)
  }

  // 5.7 步行 10 分鐘內可到：不規劃路線，直接回覆目的地位置（MaaS 不會給純步行方案）
  const walkMinutes = estimateWalkMinutes(origin, nav.dest)
  if (walkMinutes <= MAX_WALK_MINUTES) {
    await store.updateState(userId, (s) => ({
      ...s,
      nav: { ...s.nav, stage: 'navigating', expiresAt: now() + ARRIVAL_MS },
    }))
    return withShareButton(walkReply(nav.dest, walkMinutes))
  }

  let plans, noService
  try {
    ;({ plans, noService } = await plan(origin, nav.dest, deps))
  } catch {
    return [textMessage(TEXT.routeFailed, locationQuickReply())]
  }
  // 沒有車時只提示，不提供首班車方案（使用者決定）
  if (noService) return [textMessage(TEXT.noService)]
  if (plans.length === 0) return [textMessage(TEXT.noRoute)]

  // 4.6 已選過方案：直接回覆當下最好的方案，不用重新選
  if (nav.stage === 'navigating') {
    await store.updateState(userId, (s) => ({
      ...s,
      nav: { ...s.nav, plans: [slimPlan(plans[0])], setId: newId(), expiresAt: now() + ARRIVAL_MS },
    }))
    return replyForPlan(plans[0], nav.dest, deps)
  }

  // 4.4 第一次分享位置（或還沒選方案）：回覆方案 carousel
  const setId = newId()
  await store.updateState(userId, (s) => ({
    ...s,
    nav: {
      ...s.nav,
      stage: 'choosing',
      plans: plans.map(slimPlan),
      setId,
      expiresAt: now() + ARRIVAL_MS,
    },
  }))
  return [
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

  await store.updateState(userId, (s) => ({ ...s, nav: { ...s.nav, stage: 'navigating' } }))
  return replyForPlan(chosen, nav.dest, deps)
}
