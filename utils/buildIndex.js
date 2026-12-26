// 把 TDX 下載的原始資料整理成精簡的版本，存到 db/index/
//
// 執行方式：npm run build-index（執行 npm run update-static 之後會自動執行）
// 原始資料大約 80 MB，機器人只需要其中一小部分，整理過後載入比較快。

import fs from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { meters } from './distance.js'

const DB_DIR = fileURLToPath(new URL('../db/', import.meta.url))
const INDEX_DIR = DB_DIR + 'index/'

const NEAR_MRT_METERS = 150 // 公車站牌離捷運站 150 公尺內，算是在捷運站旁邊
const SAME_NAME_METERS = 1000 // 站名有「捷運XX站」時，1 公里內都算（避免找到外縣市同名的站）

// ---------- 讀寫檔案 ----------

/** 讀取 db/ 裡的 JSON 檔 */
async function readJson(filename) {
  return JSON.parse(await fs.readFile(DB_DIR + filename, 'utf8'))
}

/** 寫入 JSON 檔。先寫到暫存檔再改名，寫到一半中斷也不會弄壞舊的檔案 */
async function writeJson(filename, data) {
  const targetPath = INDEX_DIR + filename
  const temporaryPath = `${targetPath}.tmp`
  await fs.writeFile(temporaryPath, JSON.stringify(data), 'utf8')
  await fs.rename(temporaryPath, targetPath)
}

/** 座標只留到小數第 6 位（誤差約 0.1 公尺），檔案會小很多 */
function roundCoordinate(value) {
  return Math.round(value * 1e6) / 1e6 // 1e6 就是 1000000
}

// ---------- 公車 ----------

/**
 * 整理公車資料
 * @param {object} stopOfRoute 縣市 → 路線陣列，每條路線有依序經過的站牌
 * @returns {{routes: object[], stops: object}}
 *   routes：每條路線的每個方向各一筆；stops：站牌編號 → 站牌資料
 */
function buildBus(stopOfRoute) {
  const routes = []
  const stops = {}

  for (const city in stopOfRoute) {
    for (const row of stopOfRoute[city]) {
      const routeId = `${row.SubRouteUID}_${row.Direction}` // 去程和回程要分開
      const lastStop = row.Stops.at(-1)

      routes.push({
        id: routeId,
        routeUID: row.RouteUID,
        routeName: row.RouteName.Zh_tw,
        subRouteName: row.SubRouteName.Zh_tw,
        direction: row.Direction,
        city: city,
        destination: lastStop?.StopName.Zh_tw ?? '', // 用最後一站當作「往哪裡」
        stops: row.Stops.map((stop) => stop.StopUID),
      })

      for (const stop of row.Stops) {
        // 第一次遇到這個站牌，先建立資料
        if (!stops[stop.StopUID]) {
          stops[stop.StopUID] = {
            name: stop.StopName.Zh_tw,
            lat: roundCoordinate(stop.StopPosition.PositionLat),
            lon: roundCoordinate(stop.StopPosition.PositionLon),
            stationID: stop.StationID ?? null,
            city: city,
            routes: [],
          }
        }
        // 記下這條路線會經過這個站牌
        stops[stop.StopUID].routes.push(routeId)
      }
    }
  }
  return { routes: routes, stops: stops }
}

// ---------- 捷運 ----------
// 下面的 operator 是營運公司：TRTC 台北捷運、NTMC 新北捷運

/** 把站號拆開，例如 G03A 會變成 { prefix: 'G', number: 3, suffix: 'A' } */
function parseStationID(stationID) {
  const match = /^([A-Z]+)(\d+)([A-Z]?)$/.exec(stationID)
  if (match === null) return null
  return { prefix: match[1], number: Number(match[2]), suffix: match[3] }
}

/** 整理捷運路線：路線代號 → 名稱、顏色、營運公司 */
function buildMrtLines(mrtLine) {
  const lines = {}
  for (const operator in mrtLine) {
    for (const row of mrtLine[operator]) {
      lines[row.LineID] = {
        name: row.LineName.Zh_tw,
        color: row.LineColor,
        operator: operator,
      }
    }
  }
  return lines
}

/** 整理捷運站：站號 → 站名、路線、座標、地址 */
function buildMrtStations(mrtStation) {
  const stations = {}
  for (const operator in mrtStation) {
    for (const row of mrtStation[operator]) {
      stations[row.StationID] = {
        name: row.StationName.Zh_tw,
        line: parseStationID(row.StationID)?.prefix ?? null,
        lat: roundCoordinate(row.StationPosition.PositionLat),
        lon: roundCoordinate(row.StationPosition.PositionLon),
        address: row.StationAddress ?? '',
      }
    }
  }
  return stations
}

/**
 * 找出支線的分岔站：路線代號 → 站號
 * TDX 的轉乘資料裡，「自己轉乘自己」（例如 O12 → O12）就是分岔站
 */
function findJunctions(transferRows) {
  const junctions = {}
  for (const row of transferRows) {
    if (row.FromStationID === row.ToStationID) {
      junctions[row.FromLineID] = row.FromStationID
    }
  }
  return junctions
}

/** 找出這一站在路線上要接到哪一站，沒有時回傳 null */
function findPreviousStation(current, previous, junction) {
  if (current.parsed.suffix !== '') {
    // G03A、R22A 這種支線站，接到號碼相同的主線站（G03、R22）
    const number = String(current.parsed.number).padStart(2, '0') // 3 補成 03
    return `${current.parsed.prefix}${number}`
  }

  const isNextNumber = current.parsed.number === previous.parsed.number + 1
  if (previous.parsed.suffix === '' && isNextNumber) return previous.id // 號碼連續，接到上一站

  // 號碼跳號（例如 O21 之後是 O50），代表是支線的第一站，接到分岔站
  return junction ?? null
}

/** 找出所有相鄰的兩站，每一筆是 [站號, 隔壁站的站號, 路線代號] */
function buildMrtEdges(mrtStationOfLine, junctions) {
  const edges = []
  for (const operator in mrtStationOfLine) {
    for (const line of mrtStationOfLine[operator]) {
      const sortedStations = [...line.Stations].sort((a, b) => a.Sequence - b.Sequence)

      let previous = null
      for (const station of sortedStations) {
        const current = { id: station.StationID, parsed: parseStationID(station.StationID) }
        if (previous && current.parsed) {
          const connectedID = findPreviousStation(current, previous, junctions[line.LineID])
          if (connectedID) edges.push([connectedID, current.id, line.LineID])
        }
        previous = current
      }
    }
  }
  return edges
}

/** 整理不同站號之間的轉乘，每一筆是 [站號, 站號, 轉乘幾分鐘, 是不是站內轉乘] */
function buildMrtTransfers(transferRows) {
  const transfers = []
  const seenPairs = new Set()
  for (const row of transferRows) {
    if (row.FromStationID === row.ToStationID) continue

    // A 轉 B 和 B 轉 A 是同一件事，排序後組成一樣的文字，就能找出重複的
    const pair = [row.FromStationID, row.ToStationID].sort().join('-')
    if (seenPairs.has(pair)) continue
    seenPairs.add(pair)

    const isInsideStation = row.IsOnSiteTransfer === 1
    transfers.push([row.FromStationID, row.ToStationID, row.TransferTime, isInsideStation])
  }
  return transfers
}

/** 整理所有捷運資料 */
function buildMrt(mrtLine, mrtStation, mrtStationOfLine, mrtLineTransfer) {
  const transferRows = Object.values(mrtLineTransfer).flat() // flat() 把好幾個陣列合成一個
  const junctions = findJunctions(transferRows)
  return {
    lines: buildMrtLines(mrtLine),
    stations: buildMrtStations(mrtStation),
    edges: buildMrtEdges(mrtStationOfLine, junctions),
    transfers: buildMrtTransfers(transferRows),
    junctions: junctions,
  }
}

/** 找出每個捷運站旁邊的公車站牌：捷運站號 → 站牌編號陣列 */
function buildBusLinks(mrtStations, busStops) {
  const links = {}
  for (const stationID in mrtStations) {
    const station = mrtStations[stationID]
    const mrtStopName = `捷運${station.name}站`

    links[stationID] = []
    for (const stopUID in busStops) {
      const stop = busStops[stopUID]
      const distance = meters(station.lat, station.lon, stop.lat, stop.lon)
      const isNear = distance <= NEAR_MRT_METERS
      const hasSameName = stop.name.includes(mrtStopName) && distance <= SAME_NAME_METERS
      if (isNear || hasSameName) links[stationID].push(stopUID)
    }
  }
  return links
}

// ---------- 執行 ----------

/** 程式的起點：讀取原始資料，整理後寫入 db/index/ */
async function main() {
  await fs.mkdir(INDEX_DIR, { recursive: true })

  const bus = buildBus(await readJson('busStopOfRoute.json'))
  await writeJson('busRoutes.json', bus.routes)
  await writeJson('busStops.json', bus.stops)
  const stopCount = Object.keys(bus.stops).length
  console.log(`✔ 公車：${bus.routes.length} 條子路線、${stopCount} 個站牌`)

  const mrt = buildMrt(
    await readJson('mrtLine.json'),
    await readJson('mrtStation.json'),
    await readJson('mrtStationOfLine.json'),
    await readJson('mrtLineTransfer.json'),
  )
  mrt.busLinks = buildBusLinks(mrt.stations, bus.stops)
  await writeJson('mrt.json', mrt)
  const stationCount = Object.keys(mrt.stations).length
  const junctionIDs = Object.values(mrt.junctions).join(' ')
  console.log(
    `✔ 捷運：${stationCount} 站、${mrt.edges.length} 段相鄰、${mrt.transfers.length} 組轉乘、分岔站 ${junctionIDs}`,
  )
}

main()
