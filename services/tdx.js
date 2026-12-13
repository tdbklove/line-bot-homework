import axios from 'axios'

const TOKEN_URL =
  'https://tdx.transportdata.tw/auth/realms/TDXConnect/protocol/openid-connect/token'
const API_BASE = 'https://tdx.transportdata.tw/api'

// token 快取：所有 TDX API（MaaS、公車、捷運）共用，有效期限 1 天
let token = null
let expiresAt = 0

/**
 * 取得 TDX access token，未過期就重複使用
 * @returns {Promise<string>} access token
 */
export async function getToken() {
  // 提前 1 分鐘視為過期，避免剛好在請求途中失效
  if (token && Date.now() < expiresAt - 60 * 1000) {
    return token
  }

  const { data } = await axios.post(
    TOKEN_URL,
    new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: process.env.TDX_CLIENT_ID,
      client_secret: process.env.TDX_CLIENT_SECRET,
    }),
    {
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      timeout: 10000,
    },
  )

  token = data.access_token
  expiresAt = Date.now() + data.expires_in * 1000
  return token
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * 呼叫 TDX API（GET）
 * 免費會員每分鐘只能呼叫 5 次；遇到 429 依 retry-after 等待後重試，最多重試 maxRetries 次
 * @param {string} path 例如 /basic/v2/Bus/Stop/City/Taipei
 * @param {object} params 查詢參數；basic / advanced API 預設加上 $format=JSON（MaaS 不接受 $format）
 * @param {{timeout?: number, maxRetries?: number}} options
 * @returns {Promise<any>} 回傳資料
 * @throws {Error} error.response = { status, data, headers }，不含 request（避免 token 被印出或寫入 log）
 */
export async function tdxGet(path, params = {}, { timeout = 60000, maxRetries = 3 } = {}) {
  const query = path.startsWith('/maas') ? params : { $format: 'JSON', ...params }

  for (let attempt = 0; ; attempt++) {
    try {
      const { data } = await axios.get(`${API_BASE}${path}`, {
        params: query,
        headers: { Authorization: `Bearer ${await getToken()}` },
        timeout,
      })
      return data
    } catch (error) {
      if (error.response?.status === 429 && attempt < maxRetries) {
        const retryAfter = Number(error.response.headers['retry-after']) || 60
        await wait((retryAfter + 1) * 1000)
        continue
      }
      throw cleanError(error, path)
    }
  }
}

// axios 的錯誤物件帶有 request 與 Authorization header，只保留需要的資訊
function cleanError(error, path) {
  const status = error.response?.status
  const clean = new Error(`TDX ${path} 失敗：${status ?? error.code ?? ''} ${error.message}`)
  clean.code = error.code
  clean.response = error.response
    ? { status, data: error.response.data, headers: { ...error.response.headers } }
    : undefined
  return clean
}
