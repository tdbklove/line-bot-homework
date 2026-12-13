// 由 db/ 的 TDX 原始資料產生精簡索引，存到 db/index/
// 執行方式：npm run build-index（npm run update-static 完成後也會自動執行）
// 原始檔約 80MB，機器人執行時只載入這裡產生的索引
import fs from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { meters } from './distance.js'

const DB_DIR = fileURLToPath(new URL('../db/', import.meta.url))
const INDEX_DIR = DB_DIR + 'index/'

// 5.6 捷運站與公車站對應的距離門檻（公尺）
const BUS_MRT_LINK_METERS = 150

const readJson = async (filename) => JSON.parse(await fs.readFile(DB_DIR + filename, 'utf8'))

// 先寫暫存檔再 rename，寫到一半中斷也不會弄壞舊檔
async function writeJson(filename, data) {
  const target = INDEX_DIR + filename
  await fs.writeFile(`${target}.tmp`, JSON.stringify(data), 'utf8')
  await fs.rename(`${target}.tmp`, target)
}

const round = (n) => Math.round(n * 1e6) / 1e6

/**
 * 公車索引
 * routes：每條子路線、每個方向一筆，stops 是站牌 UID 陣列，陣列索引就是站序（5.2）
 * stops：站牌 UID → 站名、座標、經過的子路線 id
 */
function buildBus(stopOfRoute) {
  const routes = []
  const stops = {}

  for (const city of Object.keys(stopOfRoute)) {
    for (const r of stopOfRoute[city]) {
      const id = `${r.SubRouteUID}_${r.Direction}`
      const stopUIDs = r.Stops.map((s) => s.StopUID)

      routes.push({
        id,
        routeUID: r.RouteUID,
        routeName: r.RouteName.Zh_tw,
        subRouteName: r.SubRouteName.Zh_tw,
        direction: r.Direction,
        city,
        // 6.3 方向文字：TDX Headsign 全部為空，先用最後一站（待決 #8）
        destination: r.Stops.at(-1)?.StopName.Zh_tw ?? '',
        stops: stopUIDs,
      })

      for (const s of r.Stops) {
        stops[s.StopUID] ??= {
          name: s.StopName.Zh_tw,
          lat: round(s.StopPosition.PositionLat),
          lon: round(s.StopPosition.PositionLon),
          stationID: s.StationID ?? null,
          city,
          routes: [],
        }
        stops[s.StopUID].routes.push(id)
      }
    }
  }

  return { routes, stops }
}

// 站號拆成字首與數字：G03A → { prefix: 'G', num: 3, suffix: 'A' }
const parseStationID = (id) => {
  const m = /^([A-Z]+)(\d+)([A-Z]?)$/.exec(id)
  return m ? { prefix: m[1], num: Number(m[2]), suffix: m[3] } : null
}

/**
 * 捷運索引
 * lines：路線名稱與顏色
 * stations：站號 → 站名、所屬路線、座標
 * edges：同一路線相鄰兩站 [站號, 站號, 路線]，用來計算站數
 * transfers：不同站號之間的轉乘 [站號, 站號, 轉乘分鐘, 是否站內轉乘]
 */
function buildMrt(mrtLine, mrtStation, mrtStationOfLine, mrtLineTransfer) {
  const lines = {}
  for (const op of Object.keys(mrtLine)) {
    for (const l of mrtLine[op]) {
      lines[l.LineID] = { name: l.LineName.Zh_tw, color: l.LineColor, operator: op }
    }
  }

  const stations = {}
  for (const op of Object.keys(mrtStation)) {
    for (const s of mrtStation[op]) {
      stations[s.StationID] = {
        name: s.StationName.Zh_tw,
        line: parseStationID(s.StationID)?.prefix ?? null,
        lat: round(s.StationPosition.PositionLat),
        lon: round(s.StationPosition.PositionLon),
        address: s.StationAddress ?? '',
      }
    }
  }

  const allTransfers = Object.values(mrtLineTransfer).flat()

  // 同一路線自己轉乘自己（例如 O12 → O12）代表支線分岔站：G03 小碧潭、O12 蘆洲、R22 新北投
  const junctions = {}
  for (const t of allTransfers) {
    if (t.FromStationID === t.ToStationID) junctions[t.FromLineID] = t.FromStationID
  }

  const edges = []
  for (const op of Object.keys(mrtStationOfLine)) {
    for (const l of mrtStationOfLine[op]) {
      const list = [...l.Stations].sort((a, b) => a.Sequence - b.Sequence)
      let prev = null
      for (const s of list) {
        const cur = parseStationID(s.StationID)
        if (prev && cur) {
          if (cur.suffix) {
            // G03A、R22A：接到同號的主線站
            edges.push([`${cur.prefix}${String(cur.num).padStart(2, '0')}`, s.StationID, l.LineID])
          } else if (!prev.parsed.suffix && cur.num === prev.parsed.num + 1) {
            edges.push([prev.id, s.StationID, l.LineID])
          } else if (junctions[l.LineID]) {
            // 站號跳號（例如 O21 → O50），代表支線開頭，接到分岔站
            edges.push([junctions[l.LineID], s.StationID, l.LineID])
          }
        }
        prev = { id: s.StationID, parsed: cur }
      }
    }
  }

  // 轉乘只保留不同站號的組合（A→B 與 B→A 只留一筆）
  const seen = new Set()
  const transfers = []
  for (const t of allTransfers) {
    if (t.FromStationID === t.ToStationID) continue
    const key = [t.FromStationID, t.ToStationID].sort().join('-')
    if (seen.has(key)) continue
    seen.add(key)
    // TODO: TransferTime 單位待驗證（待決 #14），目前數值 1–11，先視為分鐘
    transfers.push([t.FromStationID, t.ToStationID, t.TransferTime, t.IsOnSiteTransfer === 1])
  }

  return { lines, stations, edges, transfers, junctions }
}

/**
 * 5.6 捷運站與公車站對應：站名含「捷運XX站」，或距離 ≤ 150 公尺
 * 回傳：捷運站號 → 公車站牌 UID 陣列
 */
function buildBusMrtLinks(mrtStations, busStops) {
  const links = {}
  const stopEntries = Object.entries(busStops)

  for (const [mrtID, m] of Object.entries(mrtStations)) {
    const nameKey = `捷運${m.name}站`
    links[mrtID] = stopEntries
      .filter(([, s]) => {
        const d = meters(m.lat, m.lon, s.lat, s.lon)
        // 站名比對也限制 1 公里內，避免外縣市同名站牌
        return d <= BUS_MRT_LINK_METERS || (s.name.includes(nameKey) && d <= 1000)
      })
      .map(([uid]) => uid)
  }
  return links
}

async function main() {
  await fs.mkdir(INDEX_DIR, { recursive: true })

  const bus = buildBus(await readJson('busStopOfRoute.json'))
  await writeJson('busRoutes.json', bus.routes)
  await writeJson('busStops.json', bus.stops)
  console.log(`✔ 公車：${bus.routes.length} 條子路線、${Object.keys(bus.stops).length} 個站牌`)

  const mrt = buildMrt(
    await readJson('mrtLine.json'),
    await readJson('mrtStation.json'),
    await readJson('mrtStationOfLine.json'),
    await readJson('mrtLineTransfer.json'),
  )
  mrt.busLinks = buildBusMrtLinks(mrt.stations, bus.stops)
  await writeJson('mrt.json', mrt)
  console.log(
    `✔ 捷運：${Object.keys(mrt.stations).length} 站、${mrt.edges.length} 段相鄰、${mrt.transfers.length} 組轉乘、分岔站 ${Object.values(mrt.junctions).join(' ')}`,
  )
}

main()
