import axios from 'axios'

const TOKEN_URL = 'https://tdx.transportdata.tw/auth/realms/TDXConnect/protocol/openid-connect/token'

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
      client_id: process.env.CLIENT_ID,
      client_secret: process.env.CLIENT_SECRET,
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
