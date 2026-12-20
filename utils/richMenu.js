// 建立圖文選單（交接文件 3.1，三分割）並設為預設選單
// 注意：目前圖文選單改在 LINE 官方帳號管理後台設定（開始導航、我的地點為「文字」，分享位置為「連結」），
//       這支程式保留備用。用程式建立的選單會蓋過後台的選單，兩者不要混用
// 執行：node utils/richMenu.js <圖片路徑>（選單圖片：assets/richmenu.png）
// 圖片：2500 × 843 像素，PNG 或 JPEG，1 MB 以下，由左到右為「開始導航｜我的地點｜分享位置」
// 預覽設定（不呼叫 API）：node utils/richMenu.js --dry-run
import 'dotenv/config'
import fs from 'node:fs'
import path from 'node:path'
import { messagingApi } from '@line/bot-sdk'

const WIDTH = 2500
const HEIGHT = 843
// 「分享位置」直接開啟 LINE 的位置分享畫面（使用者決定，取代交接文件 3.1 的回覆提示文字）
// 只有手機版 LINE 支援；電腦版沒有反應，此時可輸入「分享位置」取得提示
const LOCATION_URI = 'https://line.me/R/nv/location/'

const AREAS = [
  { type: 'postback', label: '開始導航', data: 'menu:go', displayText: '開始導航' },
  { type: 'postback', label: '我的地點', data: 'menu:places', displayText: '我的地點' },
  { type: 'uri', label: '分享位置', uri: LOCATION_URI },
]

const width = Math.floor(WIDTH / AREAS.length)
const menu = {
  size: { width: WIDTH, height: HEIGHT },
  selected: true,
  name: '大眾運輸導航',
  chatBarText: '選單',
  areas: AREAS.map((a, i) => ({
    bounds: {
      x: i * width,
      y: 0,
      width: i === AREAS.length - 1 ? WIDTH - i * width : width,
      height: HEIGHT,
    },
    action: a,
  })),
}

if (process.argv[2] === '--dry-run') {
  console.log(JSON.stringify(menu, null, 2))
  process.exit(0)
}

const imagePath = process.argv[2]
if (!imagePath || !fs.existsSync(imagePath)) {
  console.error('用法：node utils/richMenu.js <圖片路徑>（2500 × 843，PNG 或 JPEG）')
  process.exit(1)
}

const config = { channelAccessToken: process.env.CHANNEL_ACCESS_TOKEN }
const client = new messagingApi.MessagingApiClient(config)
const blobClient = new messagingApi.MessagingApiBlobClient(config)

// 先驗證設定，有錯時不會建立選單
await client.validateRichMenuObject(menu)
const { richMenuId } = await client.createRichMenu(menu)

const type = path.extname(imagePath).toLowerCase() === '.png' ? 'image/png' : 'image/jpeg'
await blobClient.setRichMenuImage(richMenuId, new Blob([fs.readFileSync(imagePath)], { type }))
await client.setDefaultRichMenu(richMenuId)

// 刪除舊的選單，避免重複建立後留下垃圾
const { richmenus } = await client.getRichMenuList()
for (const m of richmenus) {
  if (m.richMenuId !== richMenuId) await client.deleteRichMenu(m.richMenuId)
}
console.log(`圖文選單建立完成：${richMenuId}`)
