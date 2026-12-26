// 儲存使用者的資料
//
// 每位使用者有兩種資料，用 userId（LINE 給每個人的編號）區分：
//   places：常用地點，最多三個（home 住家、company 公司、other 其他）
//   state ：目前的狀態，例如正在導航去哪裡、選了哪個方案
//
// 在 Render 上資料存在 Google 試算表（見 utils/sheetsStore.js），
// 在自己的電腦上測試時，沒有設定試算表就存成 db/users/ 裡的 JSON 檔。

import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createSheetsStore } from './sheetsStore.js'

const DEFAULT_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '../db/users')

/** 讀取 JSON 檔，檔案還不存在時回傳空物件 */
async function readJson(filePath) {
  try {
    return JSON.parse(await fs.readFile(filePath, 'utf8'))
  } catch (error) {
    if (error.code === 'ENOENT') return {} // ENOENT = 找不到檔案
    throw error
  }
}

/** 寫入 JSON 檔。先寫到暫存檔再改名，寫到一半中斷也不會弄壞舊的檔案 */
async function writeJson(filePath, data) {
  await fs.mkdir(path.dirname(filePath), { recursive: true })
  const temporaryPath = `${filePath}.${process.pid}.tmp`
  await fs.writeFile(temporaryPath, JSON.stringify(data, null, 2))
  await fs.rename(temporaryPath, filePath)
}

/**
 * 建立「存在電腦檔案」的儲存工具
 * @param {string} [dir] 存放的資料夾，測試時會換成別的資料夾
 * @returns {{getPlaces, setPlace, getState, updateState}} 四個讀寫資料的函式
 */
export function createUserStore(dir = DEFAULT_DIR) {
  const filePaths = {
    places: path.join(dir, 'places.json'),
    state: path.join(dir, 'state.json'),
  }

  // 排隊用：每次修改都接在上一次後面，避免同時修改把資料蓋掉
  let queue = Promise.resolve()

  /** 讀取某位使用者的資料，沒有資料時回傳空物件 */
  async function readUser(kind, userId) {
    await queue // 等前面的修改都完成，才會讀到最新的資料
    const allUsers = await readJson(filePaths[kind])
    return allUsers[userId] ?? {}
  }

  /**
   * 修改某位使用者的資料
   * @param {'places' | 'state'} kind 哪一種資料
   * @param {Function} change 收到目前的資料，回傳修改後的資料
   */
  function updateUser(kind, userId, change) {
    const task = queue.then(async () => {
      const allUsers = await readJson(filePaths[kind])
      const newData = change(allUsers[userId] ?? {})

      const isEmpty = newData == null || Object.keys(newData).length === 0
      if (isEmpty) {
        delete allUsers[userId]
      } else {
        allUsers[userId] = newData
      }
      await writeJson(filePaths[kind], allUsers)
      return newData
    })
    queue = task.catch(() => {}) // 這次失敗也不影響後面排隊的人
    return task
  }

  return {
    /** 取得常用地點 */
    getPlaces: (userId) => readUser('places', userId),
    /** 儲存一個常用地點，slot 是 home、company 或 other */
    setPlace: (userId, slot, place) =>
      updateUser('places', userId, (places) => ({ ...places, [slot]: place })),
    /** 取得目前的狀態 */
    getState: (userId) => readUser('state', userId),
    /** 修改狀態，change 收到目前的狀態，回傳新的狀態 */
    updateState: (userId, change) => updateUser('state', userId, change),
  }
}

/** 複製一份物件，但去掉指定的欄位 */
export function omit(object, key) {
  const copy = { ...object }
  delete copy[key]
  return copy
}

/** 決定資料要存在哪裡：有設定 GOOGLE_SHEET_ID 就用 Google 試算表，沒有就存在電腦 */
export function createDefaultStore(env = process.env) {
  if (env.GOOGLE_SHEET_ID) {
    return createSheetsStore({ spreadsheetId: env.GOOGLE_SHEET_ID })
  }
  return createUserStore()
}
