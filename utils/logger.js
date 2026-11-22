import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// log.json 固定放在專案的 dump 資料夾
const logPath = fileURLToPath(new URL('../dump/log.json', import.meta.url))

// 寫入佇列，避免同時寫入造成資料遺失
let writeQueue = Promise.resolve()

/**
 * 寫入測試紀錄
 * @param {string} source 資料來源，例如 nominatim、tdx、metro
 * @param {object} data 要記錄的資料
 */
export function log(source, data) {
  const record = {
    time: new Date().toISOString(),
    source,
    ...data,
  }

  writeQueue = writeQueue.then(async () => {
    await fs.mkdir(path.dirname(logPath), {
      recursive: true,
    })

    let logs = []

    try {
      const content = await fs.readFile(logPath, 'utf8')
      logs = JSON.parse(content)

      if (!Array.isArray(logs)) {
        throw new Error('log.json 格式錯誤，預期為陣列')
      }
    } catch (error) {
      if (error.code !== 'ENOENT') {
        throw error
      }
    }

    logs.push(record)

    // 只保留最近 100 筆
    logs = logs.slice(-100)

    await fs.writeFile(logPath, JSON.stringify(logs, null, 2), 'utf8')
  })

  return writeQueue
}
