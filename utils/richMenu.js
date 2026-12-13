// 建立圖文選單（交接文件 3.1，三分割）並設為預設選單
// 執行：node utils/richMenu.js <圖片路徑>
// 圖片：2500 × 843 像素，PNG 或 JPEG，1 MB 以下，由左到右為「開始導航｜我的地點｜分享位置」
import 'dotenv/config'
import fs from 'node:fs'
import path from 'node:path'
import { messagingApi } from '@line/bot-sdk'

const WIDTH = 2500
const HEIGHT = 843
const AREAS = [
  { label: '開始導航', data: 'menu:go' },
  { label: '我的地點', data: 'menu:places' },
  { label: '分享位置', data: 'menu:share' },
]

const imagePath = process.argv[2]
if (!imagePath || !fs.existsSync(imagePath)) {
  console.error('用法：node utils/richMenu.js <圖片路徑>（2500 × 843，PNG 或 JPEG）')
  process.exit(1)
}

const config = { channelAccessToken: process.env.CHANNEL_ACCESS_TOKEN }
const client = new messagingApi.MessagingApiClient(config)
const blobClient = new messagingApi.MessagingApiBlobClient(config)

const width = Math.floor(WIDTH / AREAS.length)
const { richMenuId } = await client.createRichMenu({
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
    action: { type: 'postback', label: a.label, data: a.data, displayText: a.label },
  })),
})

const type = path.extname(imagePath).toLowerCase() === '.png' ? 'image/png' : 'image/jpeg'
await blobClient.setRichMenuImage(richMenuId, new Blob([fs.readFileSync(imagePath)], { type }))
await client.setDefaultRichMenu(richMenuId)

// 刪除舊的選單，避免重複建立後留下垃圾
const { richmenus } = await client.getRichMenuList()
for (const m of richmenus) {
  if (m.richMenuId !== richMenuId) await client.deleteRichMenu(m.richMenuId)
}
console.log(`圖文選單建立完成：${richMenuId}`)
