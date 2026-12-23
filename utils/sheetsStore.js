// 使用者資料存在 Google Sheets（部署到 Render 用，Render 的檔案系統重新啟動就會清空）
// 介面與 utils/userStore.js 的 createUserStore 相同：getPlaces、setPlace、getState、updateState
//
// 試算表內容（第一次使用時自動建立工作表與標題列）：
//   places：userId | slot | name | address | lat | lon | transfer（慣用轉乘站，可空白）   每人每個欄位一列，可以直接在試算表上查看、修改
//   state ：userId | state | updatedAt                     導航狀態（JSON），由機器人維護，不要手動修改
//
// 讀取用記憶體快取，寫入時整張工作表一次寫回：只有兩位使用者，資料量很小，這樣最單純
// places 快取 60 秒後重新讀取，在試算表上手動修改地點也會生效
import { sheets as sheetsApi, auth } from '@googleapis/sheets'

const PLACES = {
  name: 'places',
  header: ['userId', 'slot', 'name', 'address', 'lat', 'lon', 'transfer'],
}
const STATE = { name: 'state', header: ['userId', 'state', 'updatedAt'] }
const PLACES_TTL_MS = 60 * 1000
const SLOTS = ['home', 'company', 'other']

/**
 * 整理環境變數中的私鑰，接受各種貼上方式：
 *   前後多了引號（Render 等平台不會像 .env 一樣去掉引號）、換行寫成 \n 字元、
 *   Windows 換行、換行被改成空白或整段變成一行
 * 做法：取出 BEGIN 與 END 之間的 base64 內容，重新組成標準格式
 * 格式不對時 Google 只會回「DECODER routines::unsupported」，很難看出原因
 */
const KEY_BEGIN = '-----BEGIN PRIVATE KEY-----'
const KEY_END = '-----END PRIVATE KEY-----'

export function normalizePrivateKey(raw) {
  const text = raw.replace(/\\n/g, '\n')
  const begin = text.indexOf(KEY_BEGIN)
  const end = text.indexOf(KEY_END)
  const body =
    begin >= 0 && end > begin
      ? text.slice(begin + KEY_BEGIN.length, end).replace(/[^A-Za-z0-9+/=]/g, '')
      : ''
  if (!body) {
    throw new Error(`GOOGLE_PRIVATE_KEY 格式不正確：要從 ${KEY_BEGIN} 貼到 ${KEY_END}`)
  }
  return [KEY_BEGIN, ...body.match(/.{1,64}/g), KEY_END, ''].join('\n')
}

/** 用環境變數的服務帳戶建立 Sheets 用戶端 */
export function createSheetsClient(env = process.env) {
  const { GOOGLE_SERVICE_ACCOUNT_EMAIL: email, GOOGLE_PRIVATE_KEY: key } = env
  if (!email || !key) throw new Error('缺少 GOOGLE_SERVICE_ACCOUNT_EMAIL 或 GOOGLE_PRIVATE_KEY')
  const jwt = new auth.JWT({
    email,
    key: normalizePrivateKey(key),
    scopes: ['https://www.googleapis.com/auth/spreadsheets'],
  })
  return sheetsApi({ version: 'v4', auth: jwt })
}

const colLetter = (n) => String.fromCharCode(64 + n) // 1 → A，最多用到 G

// ---------- 列 ↔ 資料 ----------

function placesFromRows(rows) {
  const data = {}
  for (const [userId, slot, name, address, lat, lon, transfer] of rows) {
    if (!userId || !SLOTS.includes(slot) || !name) continue
    ;(data[userId] ??= {})[slot] = {
      name: String(name),
      address: address ? String(address) : '',
      lat: Number(lat),
      lon: Number(lon),
      ...(transfer ? { transfer: String(transfer) } : {}),
    }
  }
  return data
}

function placesToRows(data) {
  return Object.entries(data).flatMap(([userId, places]) =>
    SLOTS.filter((s) => places[s]).map((s) => {
      const p = places[s]
      return [userId, s, p.name, p.address ?? '', p.lat, p.lon, p.transfer ?? '']
    }),
  )
}

function stateFromRows(rows) {
  const data = {}
  for (const [userId, json] of rows) {
    if (!userId || !json) continue
    try {
      data[userId] = JSON.parse(json)
    } catch {
      // 格式壞掉的狀態直接捨棄，等同沒有導航中
    }
  }
  return data
}

const stateToRows = (data, now) =>
  Object.entries(data).map(([userId, state]) => [userId, JSON.stringify(state), now])

// ---------- store ----------

/**
 * @param {{spreadsheetId: string, client?: object, now?: () => number}} opts
 *   client：測試時傳入假的 Sheets 用戶端
 */
export function createSheetsStore({ spreadsheetId, client, now = () => Date.now() }) {
  if (!spreadsheetId) throw new Error('缺少 GOOGLE_SHEET_ID')
  let sheets = client
  let ready = null
  let queue = Promise.resolve()
  const cache = {
    places: { data: null, rows: 0, loadedAt: 0 },
    state: { data: null, rows: 0, loadedAt: 0 },
  }
  const meta = { places: PLACES, state: STATE }
  const parse = { places: placesFromRows, state: stateFromRows }

  // 第一次使用時確認兩張工作表存在，沒有就建立並寫入標題列
  function ensureSheets() {
    ready ??= (async () => {
      sheets ??= createSheetsClient()
      const { data } = await sheets.spreadsheets.get({
        spreadsheetId,
        fields: 'sheets.properties.title',
      })
      const titles = new Set(data.sheets.map((s) => s.properties.title))
      const missing = [PLACES, STATE].filter((s) => !titles.has(s.name))
      if (missing.length) {
        await sheets.spreadsheets.batchUpdate({
          spreadsheetId,
          requestBody: {
            requests: missing.map((s) => ({ addSheet: { properties: { title: s.name } } })),
          },
        })
      }
      for (const s of [PLACES, STATE]) {
        await sheets.spreadsheets.values.update({
          spreadsheetId,
          range: `${s.name}!A1`,
          valueInputOption: 'RAW',
          requestBody: { values: [s.header] },
        })
      }
    })().catch((error) => {
      ready = null // 下次再試
      throw error
    })
    return ready
  }

  async function load(kind) {
    await ensureSheets()
    const { name, header } = meta[kind]
    const { data } = await sheets.spreadsheets.values.get({
      spreadsheetId,
      range: `${name}!A2:${colLetter(header.length)}`,
      valueRenderOption: 'UNFORMATTED_VALUE', // 座標要拿到數字，不要被儲存格格式四捨五入
    })
    const rows = data.values ?? []
    cache[kind] = { data: parse[kind](rows), rows: rows.length, loadedAt: now() }
  }

  const stale = (kind) =>
    !cache[kind].data || (kind === 'places' && now() - cache[kind].loadedAt > PLACES_TTL_MS)

  async function read(kind) {
    if (stale(kind)) await load(kind)
    return cache[kind].data
  }

  async function save(kind) {
    const { name, header } = meta[kind]
    const rows =
      kind === 'places'
        ? placesToRows(cache.places.data)
        : stateToRows(cache.state.data, new Date(now()).toISOString())
    // 比原本少的列用空白蓋掉，整張表一次寫完，不用先清除再寫入
    const blank = Array(header.length).fill('')
    const values = [...rows, ...Array(Math.max(0, cache[kind].rows - rows.length)).fill(blank)]
    if (values.length) {
      await sheets.spreadsheets.values.update({
        spreadsheetId,
        range: `${name}!A2:${colLetter(header.length)}${values.length + 1}`,
        valueInputOption: 'RAW',
        requestBody: { values },
      })
    }
    cache[kind].rows = rows.length
  }

  // 讀 → 修改 → 寫，整段排隊，避免兩個事件同時寫入互相覆蓋
  function update(kind, userId, fn) {
    const run = queue.then(async () => {
      const all = await read(kind)
      const next = fn(all[userId] ?? {})
      if (next == null || Object.keys(next).length === 0) delete all[userId]
      else all[userId] = next
      await save(kind)
      return next
    })
    queue = run.catch(() => {
      // 寫入失敗時快取可能和試算表不一致，下次重新讀取
      cache[kind].data = null
    })
    return run
  }

  const get = async (kind, userId) => {
    await queue
    return structuredClone((await read(kind))[userId] ?? {})
  }

  return {
    getPlaces: (userId) => get('places', userId),
    setPlace: (userId, slot, place) =>
      update('places', userId, (places) => ({ ...places, [slot]: place })),
    getState: (userId) => get('state', userId),
    updateState: (userId, fn) => update('state', userId, fn),
  }
}
