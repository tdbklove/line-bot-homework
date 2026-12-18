// 使用者資料（交接文件 8.2、8.3）
//   db/users/places.json：常用地點，以 userId 隔離，每人最多住家、公司、其他三筆
//   db/users/state.json ：導航狀態、搜尋結果等暫存，與地點分開存放
// 寫入一律排隊執行，並以暫存檔 + rename 完成原子寫入
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createSheetsStore } from './sheetsStore.js'

const DEFAULT_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '../db/users')

export function createUserStore(dir = DEFAULT_DIR) {
  const files = { places: path.join(dir, 'places.json'), state: path.join(dir, 'state.json') }
  let queue = Promise.resolve()

  async function readAll(file) {
    try {
      return JSON.parse(await fs.readFile(file, 'utf8'))
    } catch (error) {
      if (error.code === 'ENOENT') return {}
      throw error
    }
  }

  async function writeAll(file, data) {
    await fs.mkdir(dir, { recursive: true })
    const tmp = `${file}.${process.pid}.tmp`
    await fs.writeFile(tmp, JSON.stringify(data, null, 2))
    await fs.rename(tmp, file)
  }

  // 讀 → 修改 → 寫，整段排隊，避免同時兩個事件互相覆蓋
  function update(kind, userId, fn) {
    const run = queue.then(async () => {
      const all = await readAll(files[kind])
      const next = fn(all[userId] ?? {})
      if (next == null || Object.keys(next).length === 0) delete all[userId]
      else all[userId] = next
      await writeAll(files[kind], all)
      return next
    })
    queue = run.catch(() => {})
    return run
  }

  const get = async (kind, userId) => {
    await queue
    return (await readAll(files[kind]))[userId] ?? {}
  }

  return {
    getPlaces: (userId) => get('places', userId),
    /** 每個欄位只存一筆，覆蓋時直接取代 */
    setPlace: (userId, slot, place) =>
      update('places', userId, (places) => ({ ...places, [slot]: place })),
    getState: (userId) => get('state', userId),
    /** fn 收到目前狀態，回傳新狀態（回傳 {} 代表清除） */
    updateState: (userId, fn) => update('state', userId, fn),
  }
}

/** 回傳去掉指定欄位的新狀態 */
export const omit = (obj, key) => {
  const { [key]: _removed, ...rest } = obj // eslint-disable-line no-unused-vars
  return rest
}

/**
 * 依環境變數選擇儲存位置
 *   有 GOOGLE_SHEET_ID：Google Sheets（部署到 Render）
 *   沒有：本機 db/users/ 的 JSON 檔（開發、測試）
 */
export function createDefaultStore(env = process.env) {
  if (env.GOOGLE_SHEET_ID) return createSheetsStore({ spreadsheetId: env.GOOGLE_SHEET_ID })
  return createUserStore()
}
