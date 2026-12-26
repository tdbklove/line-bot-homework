// 從網路下載不常變動的資料（公車站牌、公車路線、捷運站等），存到 db/
//
// 執行方式：npm run update-static（下載完會自動執行 buildIndex.js 整理資料）
// 只有資料需要更新時才手動執行。TDX 每分鐘只能呼叫 5 次，全部下載完大約要 3～4 分鐘。

import 'dotenv/config'
import axios from 'axios'
import fs from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { tdxGet } from '../services/tdx.js'

const DB_DIR = fileURLToPath(new URL('../db/', import.meta.url))
const TDX_GAP_TIME = 13 * 1000 // 每次呼叫 TDX 間隔 13 秒，一分鐘就不會超過 5 次

const OPENFUN_STATIONS_URL = 'https://metro-taipei.api.openfun.dev/stations'
const OPENFUN_FILENAME = 'openStations.json'
const OPENFUN_TIMEOUT = 15 * 1000

// 要下載的檔案。每個檔案由兩個來源合併：
//   捷運：TRTC 台北捷運、NTMC 新北捷運；公車：Taipei 台北市、NewTaipei 新北市
const TDX_FILES = {
  // 捷運站
  'mrtStation.json': {
    TRTC: '/basic/v2/Rail/Metro/Station/TRTC',
    NTMC: '/basic/v2/Rail/Metro/Station/NTMC',
  },
  // 捷運路線
  'mrtLine.json': {
    TRTC: '/basic/v2/Rail/Metro/Line/TRTC',
    NTMC: '/basic/v2/Rail/Metro/Line/NTMC',
  },
  // 每條捷運路線依序經過哪些站
  'mrtStationOfLine.json': {
    TRTC: '/basic/v2/Rail/Metro/StationOfLine/TRTC',
    NTMC: '/basic/v2/Rail/Metro/StationOfLine/NTMC',
  },
  // 捷運轉乘
  'mrtLineTransfer.json': {
    TRTC: '/basic/v2/Rail/Metro/LineTransfer/TRTC',
    NTMC: '/basic/v2/Rail/Metro/LineTransfer/NTMC',
  },
  // 公車站牌
  'busStop.json': {
    Taipei: '/basic/v2/Bus/Stop/City/Taipei',
    NewTaipei: '/basic/v2/Bus/Stop/City/NewTaipei',
  },
  // 每條公車路線依序經過哪些站牌
  'busStopOfRoute.json': {
    Taipei: '/basic/v2/Bus/StopOfRoute/City/Taipei',
    NewTaipei: '/basic/v2/Bus/StopOfRoute/City/NewTaipei',
  },
  // 公車路線
  'busRoute.json': {
    Taipei: '/basic/v2/Bus/Route/City/Taipei',
    NewTaipei: '/basic/v2/Bus/Route/City/NewTaipei',
  },
}

// ---------- 小工具 ----------

/** 等待一段時間（毫秒） */
function wait(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds))
}

/** 寫入 JSON 檔。先寫到暫存檔再改名，寫到一半中斷也不會弄壞舊的檔案 */
async function writeJson(filename, data) {
  const targetPath = DB_DIR + filename
  const temporaryPath = `${targetPath}.tmp`
  await fs.writeFile(temporaryPath, JSON.stringify(data, null, 2), 'utf8')
  await fs.rename(temporaryPath, targetPath)
}

/** 把每個來源的筆數寫成文字，例如「Taipei 100 筆、NewTaipei 200 筆」 */
function describeCounts(output) {
  const parts = []
  for (const source in output) {
    parts.push(`${source} ${output[source].length} 筆`)
  }
  return parts.join('、')
}

/** 顯示下載失敗的原因 */
function printFailure(filename, error) {
  const statusCode = error.response?.status ?? ''
  console.error(`✘ ${filename}：${statusCode} ${error.message}（保留舊檔）`)
}

// ---------- 下載 ----------

let isFirstCall = true // 第一次呼叫不用等

/** 下載一個 TDX 檔案的所有來源，全部成功才寫入，避免用不完整的資料蓋掉舊檔 */
async function downloadTdxFile(filename, sources) {
  const output = {}
  for (const source in sources) {
    if (!isFirstCall) await wait(TDX_GAP_TIME)
    isFirstCall = false
    output[source] = await tdxGet(sources[source])
  }
  await writeJson(filename, output)
  console.log(`✔ ${filename}：${describeCounts(output)}`)
}

/** 下載 OpenFun 的捷運站資料，它沒有每分鐘 5 次的限制 */
async function downloadOpenFunStations() {
  const response = await axios.get(OPENFUN_STATIONS_URL, {
    headers: { Authorization: `Bearer ${process.env.OPENFUN_TOKEN}` },
    timeout: OPENFUN_TIMEOUT,
  })
  await writeJson(OPENFUN_FILENAME, response.data)
  console.log(`✔ ${OPENFUN_FILENAME}：${response.data.length} 筆`)
}

// ---------- 執行 ----------

/** 程式的起點：依序下載每個檔案，某個檔案失敗時繼續下載其他的 */
async function main() {
  await fs.mkdir(DB_DIR, { recursive: true })
  const failedFiles = []

  for (const filename in TDX_FILES) {
    try {
      await downloadTdxFile(filename, TDX_FILES[filename])
    } catch (error) {
      failedFiles.push(filename)
      printFailure(filename, error)
    }
  }

  try {
    await downloadOpenFunStations()
  } catch (error) {
    failedFiles.push(OPENFUN_FILENAME)
    printFailure(OPENFUN_FILENAME, error)
  }

  if (failedFiles.length > 0) {
    console.error(`\n有 ${failedFiles.length} 個檔案失敗：${failedFiles.join('、')}`)
    process.exitCode = 1 // 告訴系統這次執行沒有成功
  } else {
    console.log('\n全部完成')
  }
}

main()
