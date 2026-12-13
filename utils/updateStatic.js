// 下載非即時的靜態資料（座標、站序、路線、轉乘），存到 db/
// 執行方式：npm run update-static
// 只在資料需要更新時手動執行；TDX 免費會員每分鐘只能呼叫 5 次，整個流程約 3–4 分鐘
import 'dotenv/config'
import axios from 'axios'
import fs from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { tdxGet } from '../services/tdx.js'

const DB_DIR = fileURLToPath(new URL('../db/', import.meta.url))
const GAP_MS = 13 * 1000 // 每次 TDX 呼叫間隔，60 秒 / 5 次 = 12 秒，多留 1 秒

// 檔名 → 要合併的來源（key 會成為 JSON 的第一層，與 index.html 測試時的格式相同）
const TDX_FILES = {
  'mrtStation.json': {
    TRTC: '/basic/v2/Rail/Metro/Station/TRTC',
    NTMC: '/basic/v2/Rail/Metro/Station/NTMC',
  },
  'mrtLine.json': {
    TRTC: '/basic/v2/Rail/Metro/Line/TRTC',
    NTMC: '/basic/v2/Rail/Metro/Line/NTMC',
  },
  'mrtStationOfLine.json': {
    TRTC: '/basic/v2/Rail/Metro/StationOfLine/TRTC',
    NTMC: '/basic/v2/Rail/Metro/StationOfLine/NTMC',
  },
  'mrtLineTransfer.json': {
    TRTC: '/basic/v2/Rail/Metro/LineTransfer/TRTC',
    NTMC: '/basic/v2/Rail/Metro/LineTransfer/NTMC',
  },
  'busStop.json': {
    Taipei: '/basic/v2/Bus/Stop/City/Taipei',
    NewTaipei: '/basic/v2/Bus/Stop/City/NewTaipei',
  },
  'busStopOfRoute.json': {
    Taipei: '/basic/v2/Bus/StopOfRoute/City/Taipei',
    NewTaipei: '/basic/v2/Bus/StopOfRoute/City/NewTaipei',
  },
  'busRoute.json': {
    Taipei: '/basic/v2/Bus/Route/City/Taipei',
    NewTaipei: '/basic/v2/Bus/Route/City/NewTaipei',
  },
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// 先寫暫存檔再 rename，寫到一半中斷也不會弄壞舊檔
async function writeJson(filename, data) {
  const target = DB_DIR + filename
  const tmp = `${target}.tmp`
  await fs.writeFile(tmp, JSON.stringify(data, null, 2), 'utf8')
  await fs.rename(tmp, target)
}

const count = (output) =>
  Object.entries(output)
    .map(([key, list]) => `${key} ${list.length} 筆`)
    .join('、')

async function main() {
  await fs.mkdir(DB_DIR, { recursive: true })
  const failed = []
  let first = true

  for (const [filename, sources] of Object.entries(TDX_FILES)) {
    const output = {}
    try {
      for (const [key, path] of Object.entries(sources)) {
        if (!first) await wait(GAP_MS)
        first = false
        output[key] = await tdxGet(path)
      }
      // 每個來源都成功才寫入，避免用不完整的資料覆蓋舊檔
      await writeJson(filename, output)
      console.log(`✔ ${filename}：${count(output)}`)
    } catch (error) {
      failed.push(filename)
      console.error(`✘ ${filename}：${error.response?.status ?? ''} ${error.message}（保留舊檔）`)
    }
  }

  // OpenFun 捷運站代碼（與 /trains/arrival 的站名對照用），不受 TDX 頻率限制
  try {
    const { data } = await axios.get('https://metro-taipei.api.openfun.dev/stations', {
      headers: { Authorization: `Bearer ${process.env.OPENFUN_TOKEN}` },
      timeout: 15000,
    })
    await writeJson('openStations.json', data)
    console.log(`✔ openStations.json：${data.length} 筆`)
  } catch (error) {
    failed.push('openStations.json')
    console.error(
      `✘ openStations.json：${error.response?.status ?? ''} ${error.message}（保留舊檔）`,
    )
  }

  if (failed.length > 0) {
    console.error(`\n有 ${failed.length} 個檔案失敗：${failed.join('、')}`)
    process.exitCode = 1
  } else {
    console.log('\n全部完成')
  }
}

main()
