// 把呼叫 API 的結果寫進 dump/log.json，程式出問題時可以回頭查
// 檔案只留最近 100 筆，不會越來越大

import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const LOG_PATH = fileURLToPath(new URL('../dump/log.json', import.meta.url))
const MAX_RECORDS = 100

// 排隊用：每次寫入都接在上一次後面，避免同時寫入把資料蓋掉
let writeQueue = Promise.resolve()

/** 讀出目前的紀錄，檔案還不存在時回傳空陣列 */
async function readRecords() {
  let content
  try {
    content = await fs.readFile(LOG_PATH, 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return [] // ENOENT = 找不到檔案
    throw error
  }

  const records = JSON.parse(content)
  if (!Array.isArray(records)) {
    throw new Error('log.json 格式錯誤，預期為陣列')
  }
  return records
}

/** 把一筆紀錄加到檔案最後面 */
async function appendRecord(record) {
  await fs.mkdir(path.dirname(LOG_PATH), { recursive: true }) // 資料夾不存在就建立

  const records = await readRecords()
  records.push(record)
  const latestRecords = records.slice(-MAX_RECORDS) // 負數代表從後面數，只留最後 100 筆
  await fs.writeFile(LOG_PATH, JSON.stringify(latestRecords, null, 2), 'utf8')
}

/**
 * 寫入一筆紀錄
 * @param {string} source 資料來源，例如 maas、tdx-bus-eta
 * @param {object} data 要記錄的內容
 * @returns {Promise<void>} 寫入完成後結束
 */
export function log(source, data) {
  const record = { time: new Date().toISOString(), source: source, ...data }
  writeQueue = writeQueue.then(() => appendRecord(record))
  return writeQueue
}
