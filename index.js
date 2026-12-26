// 程式的起點：接收 LINE 傳來的訊息，交給 commands/router.js 處理，再把結果回覆給使用者
//
// 流程：
//   1. 使用者在 LINE 傳訊息或按按鈕，LINE 會把內容用 HTTP POST 傳到這裡（這種通知叫 webhook）
//   2. 檢查簽章，確認真的是 LINE 傳來的
//   3. 先回 200 告訴 LINE「收到了」
//   4. 處理每個事件，再把要回覆的訊息傳回去

import 'dotenv/config' // 讀取 .env 檔案，把裡面的設定放進 process.env
import http from 'node:http'
import { messagingApi, validateSignature } from '@line/bot-sdk'
import { handleEvent } from './commands/router.js'
import { log } from './utils/logger.js'

// ---------- 設定 ----------

const CHANNEL_SECRET = process.env.CHANNEL_SECRET // 用來檢查簽章的密鑰
const CHANNEL_ACCESS_TOKEN = process.env.CHANNEL_ACCESS_TOKEN // 用來回覆訊息的權杖
if (!CHANNEL_SECRET || !CHANNEL_ACCESS_TOKEN) {
  console.error('缺少 CHANNEL_SECRET 或 CHANNEL_ACCESS_TOKEN，請檢查 .env')
  process.exit(1) // 結束程式，1 代表不正常結束
}

const PORT = process.env.PORT || 3000 // Render 會指定 PORT，本機測試用 3000
const WEBHOOK_PATH = '/' // LINE 傳訊息過來的網址路徑
const MAX_BODY_BYTES = 1024 * 1024 // 一次最多接收 1 MB，避免有人故意傳很大的資料
const MAX_REPLY_MESSAGES = 5 // LINE 規定一次最多回覆 5 則訊息
const LOADING_SECONDS = 30 // 「載入中」動畫最多顯示幾秒
const LOADING_EVENT_TYPES = ['message', 'postback'] // 傳訊息、按按鈕時才顯示動畫

// 用來呼叫 LINE 功能（回覆訊息、顯示動畫）的物件
const lineClient = new messagingApi.MessagingApiClient({
  channelAccessToken: CHANNEL_ACCESS_TOKEN,
})

// ---------- 處理事件 ----------

/**
 * 顯示「載入中」動畫。路線規劃要好幾秒，避免使用者以為沒反應而重複操作
 * 機器人回覆時動畫會自動消失
 */
function showLoading(event) {
  if (!LOADING_EVENT_TYPES.includes(event.type)) return
  if (event.source?.type !== 'user') return // 動畫只在一對一聊天有效

  // 這裡故意不等它完成；動畫顯示失敗也沒關係，所以 catch 裡不做事
  lineClient
    .showLoadingAnimation({ chatId: event.source.userId, loadingSeconds: LOADING_SECONDS })
    .catch(() => {})
}

/** 把處理失敗的事件寫進紀錄檔，方便之後查原因 */
async function logEventError(event, error) {
  console.error('事件處理失敗：', error.message)
  try {
    await log('webhook', {
      status: 'error',
      eventType: event.type,
      error: {
        message: error.message,
        statusCode: error.statusCode ?? null, // ?? 的意思是：左邊沒有值時，改用右邊
        body: error.body ?? null,
      },
    })
  } catch {
    // 紀錄寫不進去也不能讓機器人停下來
  }
}

/** 處理一個事件：算出要回覆的訊息，然後回覆 */
async function processEvent(event) {
  showLoading(event)
  try {
    const messages = await handleEvent(event)
    const hasMessages = messages && messages.length > 0
    if (hasMessages && event.replyToken) {
      await lineClient.replyMessage({
        replyToken: event.replyToken, // LINE 給的回覆憑證，只能用一次
        messages: messages.slice(0, MAX_REPLY_MESSAGES),
      })
    }
  } catch (error) {
    await logEventError(event, error)
  }
}

// ---------- 接收請求 ----------

/** 檢查收到的內容，沒問題就開始處理裡面的事件 */
function handleWebhook(request, response, body) {
  // 簽章不對，代表不是 LINE 傳來的（401 = 沒有權限）
  const signature = request.headers['x-line-signature']
  if (!signature || !validateSignature(body, CHANNEL_SECRET, signature)) {
    response.writeHead(401).end()
    return
  }

  let events
  try {
    events = JSON.parse(body.toString('utf8')).events ?? []
  } catch {
    response.writeHead(400).end() // 400 = 內容格式錯誤
    return
  }

  // 先回 200，再慢慢處理。路線規劃要好幾秒，太晚回應 LINE 會當成逾時
  response.writeHead(200).end()
  for (const event of events) {
    processEvent(event) // 不寫 await，多個事件才能同時處理
  }
}

/** 每次有人連到這個網址都會執行 */
function handleRequest(request, response) {
  // 排程服務（cron-job.org）會定時連到 /health，讓 Render 免費方案不會休眠
  if (request.method === 'GET' && request.url === '/health') {
    response.writeHead(200, { 'content-type': 'text/plain' }).end('ok')
    return
  }
  if (request.method !== 'POST' || request.url !== WEBHOOK_PATH) {
    response.writeHead(404).end() // 404 = 找不到
    return
  }

  // 內容會分成一小塊一小塊傳來，全部收完再合併
  const chunks = []
  let totalBytes = 0
  request.on('data', (chunk) => {
    totalBytes += chunk.length
    if (totalBytes > MAX_BODY_BYTES) {
      request.destroy() // 太大就直接中斷連線
    } else {
      chunks.push(chunk)
    }
  })
  request.on('end', () => {
    handleWebhook(request, response, Buffer.concat(chunks))
  })
}

// ---------- 啟動 ----------

const server = http.createServer(handleRequest)
server.listen(PORT, () => {
  console.log(`機器人啟動，port ${PORT}`)
})
