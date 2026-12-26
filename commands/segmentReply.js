// 回覆某一段車的到站資訊
//
//   搭公車：站牌的位置 + 公車到站卡（其他方案的公車也會一起列出來）
//   搭捷運：捷運到站卡

import { getBusRealtimeMany, soonestSeconds } from '../utils/busRealtime.js'
import { getMrtRealtime } from '../utils/mrtRealtime.js'
import { buildBusBubble } from '../templates/bus.js'
import { buildMrtBubble } from '../templates/mrt.js'
import { flexMessage, carousel } from '../templates/flex.js'
import { locationMessage, realtimeQuickReply, withQuickReply } from './messages.js'

// ---------- 其他方案的公車 ----------

/** 產生識別文字，上車站和路線都一樣的公車會得到一樣的文字 */
function createBusKey(segment) {
  return `${segment.board.name}|${segment.routes?.join()}`
}

/**
 * 找出其他方案的第一段公車，錯過公車時可以改搭
 * 和選定方案一樣的不重複列出；第一段是捷運的也不列，因為捷運班次很多，不需要改搭
 * @param {object} nav 導航狀態
 * @param {number} chosenNumber 選定的是第幾個方案（從 1 開始）
 * @returns {Array<{segment: object, planNumber: number}>}
 */
export function findOtherFirstBuses(nav, chosenNumber) {
  const plans = nav.plans ?? []
  const seenKeys = new Set()
  const chosenSegment = plans[chosenNumber - 1]?.segments[0]
  if (chosenSegment) seenKeys.add(createBusKey(chosenSegment))

  const result = []
  for (let i = 0; i < plans.length; i++) {
    const planNumber = i + 1
    const segment = plans[i].segments[0]
    if (planNumber === chosenNumber || segment?.kind !== 'bus') continue

    const key = createBusKey(segment)
    if (seenKeys.has(key)) continue
    seenKeys.add(key)
    result.push({ segment: segment, planNumber: planNumber })
  }
  return result
}

/** 排序用：最快有公車到站的排前面 */
function compareSoonest(a, b) {
  const secondsA = soonestSeconds(a.realtime)
  const secondsB = soonestSeconds(b.realtime)
  if (secondsA === secondsB) return 0
  return secondsA < secondsB ? -1 : 1
}

// ---------- 回覆 ----------

/** 捷運的回覆 */
async function replyMrt(segment, deps) {
  const realtime = await getMrtRealtime(segment, deps.realtime)
  const message = flexMessage(`${realtime.lineName} 到站資訊`, buildMrtBubble(realtime))
  return withQuickReply([message], realtimeQuickReply())
}

/** 公車的到站卡；有其他方案的公車時，會變成可以左右滑的好幾張卡片 */
function buildBusCards(realtime, chosenNumber, otherResults) {
  if (otherResults.length === 0) return buildBusBubble(realtime)

  const bubbles = [buildBusBubble(realtime, `你選的方案 ${chosenNumber}`)]
  for (const other of otherResults) {
    bubbles.push(buildBusBubble(other.realtime, `方案 ${other.planNumber}`))
  }
  return carousel(bubbles)
}

/** 公車的回覆 */
async function replyBus(segment, deps, { atStop, planNumber, others }) {
  // 選定的公車和其他方案的公車一起查，只需要呼叫一次 API
  const segments = [segment, ...others.map((other) => other.segment)]
  const [realtime, ...otherRealtimes] = await getBusRealtimeMany(segments, deps.realtime)

  const otherResults = otherRealtimes.map((otherRealtime, index) => ({
    realtime: otherRealtime,
    planNumber: others[index].planNumber,
  }))
  otherResults.sort(compareSoonest)

  const messages = []
  const board = segment.board
  if (board.lat != null && !atStop) {
    // 還沒走到站牌的人，才需要知道站牌在哪裡
    messages.push(locationMessage(board.name, '公車站牌', board.lat, board.lon))
  }
  const card = buildBusCards(realtime, planNumber, otherResults)
  messages.push(flexMessage(`${realtime.stopName} 公車到站資訊`, card))
  return withQuickReply(messages, realtimeQuickReply())
}

/**
 * 回覆某一段車的到站資訊
 * @param {object} segment 公車段或捷運段
 * @param {object} deps 測試時可以用 realtime 換成假的函式
 * @param {object} options
 * @param {boolean} options.atStop 是不是已經在站牌了，是的話就不傳站牌位置
 * @param {number} options.planNumber 選定的是第幾個方案
 * @param {Array<{segment, planNumber}>} options.others 其他方案的第一段公車
 */
export async function replySegment(segment, deps, options) {
  if (segment.kind === 'mrt') return replyMrt(segment, deps)
  return replyBus(segment, deps, options)
}
