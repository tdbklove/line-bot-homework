// 把使用者的資料存在 Google 試算表
//
// Render 重新啟動時檔案會消失，所以正式使用時存在試算表。
// 提供的函式和 utils/userStore.js 一樣：getPlaces、setPlace、getState、updateState。
//
// 試算表有兩張工作表，第一次使用時會自動建立：
//   places：每人的每個地點一列，可以直接在試算表上查看和修改
//   state ：每人一列，由機器人自己更新，不要手動修改
//
// 使用者只有兩三位，所以做法很單純：讀過的資料先留在記憶體，修改時整張表重新寫入。

import { sheets as createSheetsApi, auth } from '@googleapis/sheets'

// 每張工作表的欄位，順序就是試算表由左到右的順序
const HEADERS = {
  // transfer 是慣用轉乘站，可以空白
  places: ['userId', 'slot', 'name', 'address', 'lat', 'lon', 'transfer'],
  state: ['userId', 'state', 'updatedAt'],
}
const SLOTS = ['home', 'company', 'other'] // 住家、公司、其他
const PLACES_CACHE_TIME = 60 * 1000 // 地點每 60 秒重新讀取，手動改試算表也會生效

// ---------- 連線到 Google ----------

const KEY_BEGIN = '-----BEGIN PRIVATE KEY-----'
const KEY_END = '-----END PRIVATE KEY-----'

/**
 * 整理私鑰的格式
 * 私鑰貼到環境變數時，常常會多出引號，或是換行變成 \n 這兩個字、變成空白，Google 就會看不懂。
 * 所以只取出中間真正的內容，再重新排成標準格式
 */
export function normalizePrivateKey(rawKey) {
  const text = rawKey.replace(/\\n/g, '\n')
  const beginIndex = text.indexOf(KEY_BEGIN)
  const endIndex = text.indexOf(KEY_END)

  let content = ''
  if (beginIndex >= 0 && endIndex > beginIndex) {
    const middle = text.slice(beginIndex + KEY_BEGIN.length, endIndex)
    content = middle.replace(/[^A-Za-z0-9+/=]/g, '') // 私鑰只會有這些字，其他都去掉
  }
  if (content === '') {
    throw new Error(`GOOGLE_PRIVATE_KEY 格式不正確：要從 ${KEY_BEGIN} 貼到 ${KEY_END}`)
  }

  const lines = content.match(/.{1,64}/g) // 標準格式是每 64 個字換一行
  return [KEY_BEGIN, ...lines, KEY_END, ''].join('\n')
}

/** 用服務帳戶（給程式用的 Google 帳號）建立連線 */
export function createSheetsClient(env = process.env) {
  const email = env.GOOGLE_SERVICE_ACCOUNT_EMAIL
  const privateKey = env.GOOGLE_PRIVATE_KEY
  if (!email || !privateKey) {
    throw new Error('缺少 GOOGLE_SERVICE_ACCOUNT_EMAIL 或 GOOGLE_PRIVATE_KEY')
  }

  const login = new auth.JWT({
    email: email,
    key: normalizePrivateKey(privateKey),
    scopes: ['https://www.googleapis.com/auth/spreadsheets'], // 只要求使用試算表的權限
  })
  return createSheetsApi({ version: 'v4', auth: login })
}

// ---------- 試算表的列和程式資料互相轉換 ----------

/** 把 places 工作表的每一列，變成 { userId: { home: 地點, company: 地點 } } */
function rowsToPlaces(rows) {
  const allUsers = {}
  for (const row of rows) {
    const [userId, slot, name, address, lat, lon, transfer] = row // 依照欄位順序取出
    if (!userId || !SLOTS.includes(slot) || !name) continue // 空白或不完整的列就跳過

    const place = {
      name: String(name),
      address: address ? String(address) : '',
      lat: Number(lat),
      lon: Number(lon),
    }
    if (transfer) place.transfer = String(transfer)

    if (!allUsers[userId]) allUsers[userId] = {}
    allUsers[userId][slot] = place
  }
  return allUsers
}

/** 把程式裡的地點資料，變成要寫進試算表的列 */
function placesToRows(allUsers) {
  const rows = []
  for (const userId in allUsers) {
    for (const slot of SLOTS) {
      const place = allUsers[userId][slot]
      if (!place) continue
      rows.push([
        userId,
        slot,
        place.name,
        place.address ?? '',
        place.lat,
        place.lon,
        place.transfer ?? '',
      ])
    }
  }
  return rows
}

/** 把 state 工作表的每一列，變成 { userId: 狀態 } */
function rowsToState(rows) {
  const allUsers = {}
  for (const [userId, stateText] of rows) {
    if (!userId || !stateText) continue
    try {
      allUsers[userId] = JSON.parse(stateText)
    } catch {
      // 內容壞掉就不要了，等於沒有在導航
    }
  }
  return allUsers
}

/** 把程式裡的狀態，變成要寫進試算表的列 */
function stateToRows(allUsers, updatedAt) {
  const rows = []
  for (const userId in allUsers) {
    rows.push([userId, JSON.stringify(allUsers[userId]), updatedAt])
  }
  return rows
}

/** 第幾欄變成英文字母：1 是 A、2 是 B（最多只用到 G） */
function getColumnLetter(columnNumber) {
  return String.fromCharCode(64 + columnNumber) // 65 是 A 的字元編號
}

// ---------- 建立儲存工具 ----------

/**
 * 建立「存在 Google 試算表」的儲存工具
 * @param {object} options
 * @param {string} options.spreadsheetId 試算表的編號，在網址裡可以看到
 * @param {object} [options.client] 測試時用假的連線
 * @param {Function} [options.now] 測試時用來指定現在時間
 * @returns {{getPlaces, setPlace, getState, updateState}} 四個讀寫資料的函式
 */
export function createSheetsStore({ spreadsheetId, client, now = Date.now }) {
  if (!spreadsheetId) throw new Error('缺少 GOOGLE_SHEET_ID')

  let sheets = client // 和 Google 的連線，第一次使用時才建立
  let preparation = null // 準備工作表的進度，只需要準備一次
  let queue = Promise.resolve() // 排隊用，避免同時修改把資料蓋掉

  // 讀過的資料先留在記憶體。data 資料、rowCount 試算表上有幾列、loadedAt 什麼時候讀的
  const cache = {
    places: { data: null, rowCount: 0, loadedAt: 0 },
    state: { data: null, rowCount: 0, loadedAt: 0 },
  }

  // ---------- 準備工作表 ----------

  /** 沒有的工作表就新增，並寫入標題列 */
  async function prepareSheets() {
    if (!sheets) sheets = createSheetsClient()

    const response = await sheets.spreadsheets.get({
      spreadsheetId: spreadsheetId,
      fields: 'sheets.properties.title', // 只需要工作表的名稱
    })
    const existingTitles = response.data.sheets.map((sheet) => sheet.properties.title)
    const missingTitles = Object.keys(HEADERS).filter((title) => !existingTitles.includes(title))

    if (missingTitles.length > 0) {
      const requests = missingTitles.map((title) => ({
        addSheet: { properties: { title: title } },
      }))
      await sheets.spreadsheets.batchUpdate({
        spreadsheetId: spreadsheetId,
        requestBody: { requests: requests },
      })
    }

    for (const title in HEADERS) {
      await sheets.spreadsheets.values.update({
        spreadsheetId: spreadsheetId,
        range: `${title}!A1`,
        valueInputOption: 'RAW', // 照原樣寫入，不讓 Google 自動轉換格式
        requestBody: { values: [HEADERS[title]] },
      })
    }
  }

  /** 確認工作表準備好了，同時有好幾個人呼叫也只會準備一次 */
  function ensureSheets() {
    if (!preparation) {
      preparation = prepareSheets().catch((error) => {
        preparation = null // 失敗的話，下次再試一次
        throw error
      })
    }
    return preparation
  }

  // ---------- 讀取 ----------

  /** 從試算表讀取一張工作表，存進記憶體 */
  async function loadSheet(kind) {
    await ensureSheets()
    const lastColumn = getColumnLetter(HEADERS[kind].length)
    const response = await sheets.spreadsheets.values.get({
      spreadsheetId: spreadsheetId,
      range: `${kind}!A2:${lastColumn}`, // 從第 2 列開始，第 1 列是標題
      valueRenderOption: 'UNFORMATTED_VALUE', // 要原本的數字，不要四捨五入後的座標
    })

    const rows = response.data.values ?? []
    cache[kind] = {
      data: kind === 'places' ? rowsToPlaces(rows) : rowsToState(rows),
      rowCount: rows.length,
      loadedAt: now(),
    }
  }

  /** 記憶體裡的資料需不需要重新讀取 */
  function needsReload(kind) {
    if (!cache[kind].data) return true
    // 只有地點會被手動修改，狀態不用重新讀取
    return kind === 'places' && now() - cache.places.loadedAt > PLACES_CACHE_TIME
  }

  /** 取得所有使用者的資料 */
  async function readAll(kind) {
    if (needsReload(kind)) await loadSheet(kind)
    return cache[kind].data
  }

  /** 取得某位使用者的資料，沒有資料時回傳空物件 */
  async function readUser(kind, userId) {
    await queue // 等前面的修改都完成，才會讀到最新的資料
    const allUsers = await readAll(kind)
    // 給一份複製品，外面怎麼改都不會影響記憶體裡的資料
    return structuredClone(allUsers[userId] ?? {})
  }

  // ---------- 寫入 ----------

  /** 把記憶體裡的資料整張寫回試算表 */
  async function saveSheet(kind) {
    const allUsers = cache[kind].data
    let rows
    if (kind === 'places') {
      rows = placesToRows(allUsers)
    } else {
      rows = stateToRows(allUsers, new Date(now()).toISOString())
    }

    // 如果資料變少了，多出來的舊資料要用空白蓋掉
    const columnCount = HEADERS[kind].length
    const values = [...rows]
    while (values.length < cache[kind].rowCount) {
      values.push(Array(columnCount).fill(''))
    }

    if (values.length > 0) {
      const lastCell = `${getColumnLetter(columnCount)}${values.length + 1}` // 加 1 是標題列
      await sheets.spreadsheets.values.update({
        spreadsheetId: spreadsheetId,
        range: `${kind}!A2:${lastCell}`,
        valueInputOption: 'RAW',
        requestBody: { values: values },
      })
    }
    cache[kind].rowCount = rows.length
  }

  /**
   * 修改某位使用者的資料
   * @param {'places' | 'state'} kind 哪一種資料
   * @param {Function} change 收到目前的資料，回傳修改後的資料
   */
  function updateUser(kind, userId, change) {
    const task = queue.then(async () => {
      const allUsers = await readAll(kind)
      const newData = change(allUsers[userId] ?? {})

      const isEmpty = newData == null || Object.keys(newData).length === 0
      if (isEmpty) {
        delete allUsers[userId]
      } else {
        allUsers[userId] = newData
      }
      await saveSheet(kind)
      return newData
    })
    queue = task.catch(() => {
      cache[kind].data = null // 寫入失敗，記憶體可能和試算表不一樣，下次重新讀取
    })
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
