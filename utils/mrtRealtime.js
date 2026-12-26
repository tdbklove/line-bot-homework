// 捷運到站資訊：找出要搭的方向，並列出上車站和前兩站的列車時間

import { fetchMetroArrival } from '../services/openfun.js'
import {
  findMrtStationIDs,
  getMrtStation,
  normalizeMrtName,
  mrtHops,
  getMrtLineNeighbors,
} from './staticData.js'
import { NO_INFO, formatQueryTime } from './queryTime.js'

const UPSTREAM_STATIONS = 2 // 除了上車站，再多顯示前面 2 站，可以看出列車開到哪裡了

/** 把 OpenFun 的倒數文字變成要顯示的文字 */
export function mrtCountdownText(countDown) {
  if (!countDown) return NO_INFO
  if (/^\d{1,2}:\d{2}$/.test(countDown)) return countDown // 「03:25」這種格式直接顯示
  if (countDown === '列車進站') return '進站中'
  return NO_INFO // 例如「資料擷取中」
}

/** 找出車站在某條路線上的站號，例如板橋在板南線是 BL07，在環狀線是 Y16 */
function findIDOnLine(stationName, line) {
  for (const stationID of findMrtStationIDs(stationName)) {
    if (getMrtStation(stationID).line === line) return stationID
  }
  return null
}

/**
 * 判斷列車的方向對不對：從上車站開往終點站的路上，會不會經過下車站
 * 例如從甲到丙，中間經過乙：甲到乙的站數 + 乙到丙的站數 = 甲到丙的站數
 *
 * @param {string} line 路線
 * @param {string} boardID 上車站
 * @param {string} alightID 下車站
 * @param {string} terminalID 列車的終點站
 */
export function isSameDirection(line, boardID, alightID, terminalID) {
  const boardToTerminal = mrtHops(line, boardID, terminalID)
  const boardToAlight = mrtHops(line, boardID, alightID)
  const alightToTerminal = mrtHops(line, alightID, terminalID)
  if (boardToTerminal === null || boardToAlight === null || alightToTerminal === null) return false
  if (boardToAlight === 0) return false // 上下車是同一站
  return boardToAlight + alightToTerminal === boardToTerminal
}

/** 找出某一站往下車站方向的列車，找不到時是 undefined */
function findArrival(arrivals, line, stationID, alightID) {
  const stationName = getMrtStation(stationID).name
  return arrivals.find((train) => {
    if (normalizeMrtName(train.StationName) !== stationName) return false
    // 轉乘站會有好幾條路線的車，終點站在這條路線上才是我們要的
    const terminalID = findIDOnLine(train.DestinationName, line)
    if (!terminalID) return false
    return isSameDirection(line, stationID, alightID, terminalID)
  })
}

/** 列出上車站和它前面幾站，依照列車行駛的順序，最後一個是上車站 */
function getStationsBeforeBoard(line, boardID, alightID) {
  const stationIDs = [boardID]
  for (let i = 0; i < UPSTREAM_STATIONS; i++) {
    const currentID = stationIDs[0]
    const currentHops = mrtHops(line, currentID, alightID)
    // 前一站就是「離下車站更遠」的那個隔壁站
    const previousID = getMrtLineNeighbors(currentID, line).find(
      (neighborID) => mrtHops(line, neighborID, alightID) > currentHops,
    )
    if (!previousID) break // 上車站已經是起點站
    stationIDs.unshift(previousID) // unshift 是加到最前面
  }
  return stationIDs
}

/**
 * 查詢一段捷運的到站資訊
 * @param {object} segment 捷運段
 * @param {{fetchArrival?: Function}} [deps] 測試時代替呼叫 API 的函式
 * @returns {Promise<{lineName, lineColor, destination, stations: Array<{name, text}>, queryTime, error: boolean}>}
 *   destination 是列車開往哪裡，stations 是每一站的到站時間；查詢失敗時 error 是 true
 */
export async function getMrtRealtime(segment, deps = {}) {
  const fetchArrival = deps.fetchArrival ?? fetchMetroArrival
  const line = segment.line

  // 先準備好「沒有資訊」的結果，查不到時就用這個
  const result = {
    lineName: segment.lineName,
    lineColor: segment.lineColor,
    destination: '',
    stations: [{ name: segment.board.name, text: NO_INFO }],
    queryTime: formatQueryTime(),
    error: false,
  }

  if (!line) return result // 機場捷運沒有到站資料
  const boardID = findIDOnLine(segment.board.name, line)
  const alightID = findIDOnLine(segment.alight.name, line)
  if (!boardID || !alightID) return result

  let arrivals
  try {
    arrivals = await fetchArrival()
  } catch {
    result.error = true
    return result
  }

  const boardTrain = findArrival(arrivals, line, boardID, alightID)
  if (boardTrain) {
    result.destination = `往 ${normalizeMrtName(boardTrain.DestinationName)}`
  }
  result.stations = getStationsBeforeBoard(line, boardID, alightID).map((stationID) => {
    const train = findArrival(arrivals, line, stationID, alightID)
    return { name: getMrtStation(stationID).name, text: mrtCountdownText(train?.CountDown) }
  })
  return result
}
