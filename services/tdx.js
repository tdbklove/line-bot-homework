// 呼叫 TDX（交通部運輸資料流通服務）的共用工具
//
// 公車、捷運、地點、路線規劃都要透過 TDX，所以把「取得權杖」和「呼叫 API」集中在這裡。
// 權杖（token）像是通行證，要先用帳號密碼換到，之後每次呼叫都要附上。

import axios from 'axios'

const TOKEN_URL =
  'https://tdx.transportdata.tw/auth/realms/TDXConnect/protocol/openid-connect/token'
const API_BASE = 'https://tdx.transportdata.tw/api'

const ONE_SECOND = 1000 // 程式裡的時間單位是毫秒，1000 毫秒 = 1 秒
const ONE_MINUTE = 60 * ONE_SECOND
const TOO_MANY_REQUESTS = 429 // 呼叫太頻繁時，TDX 回傳的狀態碼
const DEFAULT_RETRY_SECONDS = 60 // TDX 沒說要等多久時，等 60 秒

// ---------- 權杖 ----------

// 記住目前的權杖，有效期限內重複使用，不用每次重新申請
let savedToken = null
let tokenExpiresAt = 0

/**
 * 取得 TDX 權杖，還沒過期就用原本的
 * @returns {Promise<string>} 權杖
 */
export async function getToken() {
  // 提前 1 分鐘視為過期，避免剛好在呼叫途中失效
  const isStillValid = Date.now() < tokenExpiresAt - ONE_MINUTE
  if (savedToken && isStillValid) return savedToken

  const formData = new URLSearchParams({
    grant_type: 'client_credentials',
    client_id: process.env.TDX_CLIENT_ID,
    client_secret: process.env.TDX_CLIENT_SECRET,
  })
  const response = await axios.post(TOKEN_URL, formData, {
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    timeout: 10 * ONE_SECOND,
  })

  savedToken = response.data.access_token
  tokenExpiresAt = Date.now() + response.data.expires_in * ONE_SECOND
  return savedToken
}

// ---------- 呼叫 API ----------

/** 等待一段時間（毫秒） */
function wait(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds))
}

/**
 * 整理錯誤內容。axios 的錯誤物件裡有權杖，直接印出來會外洩，所以只留下需要的資訊
 */
function createSafeError(error, path) {
  const status = error.response?.status // ?. 的意思是：前面沒有值時就停下來，不會出錯
  const reason = status ?? error.code ?? ''
  const safeError = new Error(`TDX ${path} 失敗：${reason} ${error.message}`)
  safeError.code = error.code
  if (error.response) {
    safeError.response = {
      status: status,
      data: error.response.data,
      headers: { ...error.response.headers },
    }
  }
  return safeError
}

/**
 * 呼叫 TDX API 取得資料
 * 免費會員每分鐘只能呼叫 5 次，超過時會依 TDX 要求的時間等待再重試
 * @param {string} path API 路徑，例如 /basic/v2/Bus/Stop/City/Taipei
 * @param {object} params 查詢條件
 * @param {object} options
 * @param {number} options.timeout 最多等幾毫秒
 * @param {number} options.maxRetries 呼叫太頻繁時，最多重試幾次
 * @returns {Promise<any>} TDX 回傳的資料
 * @throws {Error} 失敗時丟出錯誤，error.response 有 status、data、headers
 */
export async function tdxGet(path, params = {}, { timeout = ONE_MINUTE, maxRetries = 3 } = {}) {
  // 大部分的 API 要指定用 JSON 格式回傳，只有路線規劃（/maas）不接受這個設定
  let query = params
  if (!path.startsWith('/maas')) {
    query = { $format: 'JSON', ...params }
  }

  let retryCount = 0
  while (true) {
    try {
      const token = await getToken()
      const response = await axios.get(`${API_BASE}${path}`, {
        params: query,
        headers: { Authorization: `Bearer ${token}` },
        timeout: timeout,
      })
      return response.data
    } catch (error) {
      const isTooFrequent = error.response?.status === TOO_MANY_REQUESTS
      if (!isTooFrequent || retryCount >= maxRetries) {
        throw createSafeError(error, path)
      }
      // TDX 會在 retry-after 說明要等幾秒，多等 1 秒比較保險
      const retrySeconds = Number(error.response.headers['retry-after']) || DEFAULT_RETRY_SECONDS
      await wait((retrySeconds + 1) * ONE_SECOND)
      retryCount += 1
    }
  }
}
