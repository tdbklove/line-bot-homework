// LINE webhook 入口：驗證簽章 → 先回 200 → 逐一處理事件並回覆
import 'dotenv/config'
import http from 'node:http'
import { messagingApi, validateSignature } from '@line/bot-sdk'
import { handleEvent } from './commands/router.js'
import { log } from './utils/logger.js'

const { CHANNEL_SECRET, CHANNEL_ACCESS_TOKEN } = process.env
if (!CHANNEL_SECRET || !CHANNEL_ACCESS_TOKEN) {
  console.error('缺少 CHANNEL_SECRET 或 CHANNEL_ACCESS_TOKEN，請檢查 .env')
  process.exit(1)
}

const client = new messagingApi.MessagingApiClient({ channelAccessToken: CHANNEL_ACCESS_TOKEN })
const PATH = '/'
const MAX_BODY = 1024 * 1024

// 使用者操作後顯示「載入中」動畫，路線規劃要好幾秒，避免使用者以為沒反應而重複操作
// 機器人回覆時動畫會自動消失；只在一對一聊天有效，失敗也不影響回覆
const LOADING_EVENTS = new Set(['message', 'postback'])
function showLoading(event) {
  const chatId = event.source?.type === 'user' ? event.source.userId : null
  if (!chatId || !LOADING_EVENTS.has(event.type)) return
  client.showLoadingAnimation({ chatId, loadingSeconds: 30 }).catch(() => {})
}

async function processEvent(event) {
  showLoading(event)
  try {
    const messages = await handleEvent(event)
    if (messages?.length && event.replyToken) {
      // LINE 一次最多回覆 5 則訊息
      await client.replyMessage({ replyToken: event.replyToken, messages: messages.slice(0, 5) })
    }
  } catch (error) {
    console.error('事件處理失敗：', error.message)
    await log('webhook', {
      status: 'error',
      eventType: event.type,
      error: {
        message: error.message,
        statusCode: error.statusCode ?? null,
        body: error.body ?? null,
      },
    }).catch(() => {})
  }
}

const server = http.createServer((req, res) => {
  // 排程服務定時呼叫，讓 Render 免費方案不會休眠
  if (req.method === 'GET' && req.url === '/health') {
    res.writeHead(200, { 'content-type': 'text/plain' }).end('ok')
    return
  }
  if (req.method !== 'POST' || req.url !== PATH) {
    res.writeHead(404).end()
    return
  }
  const chunks = []
  let size = 0
  req.on('data', (chunk) => {
    size += chunk.length
    if (size > MAX_BODY) req.destroy()
    else chunks.push(chunk)
  })
  req.on('end', () => {
    const body = Buffer.concat(chunks)
    const signature = req.headers['x-line-signature']
    if (!signature || !validateSignature(body, CHANNEL_SECRET, signature)) {
      res.writeHead(401).end()
      return
    }
    let events
    try {
      events = JSON.parse(body.toString('utf8')).events ?? []
    } catch {
      res.writeHead(400).end()
      return
    }
    // 先回 200，路線規劃可能要數秒，避免 LINE 判定 webhook 逾時
    res.writeHead(200).end()
    for (const event of events) processEvent(event)
  })
})

server.listen(process.env.PORT || 3000, () => {
  console.log(`機器人啟動，port ${process.env.PORT || 3000}`)
})
