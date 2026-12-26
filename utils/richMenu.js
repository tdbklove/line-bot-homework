// 用程式建立 LINE 聊天室下方的圖文選單（備用）
//
// 注意：目前的選單是在 LINE 官方帳號管理後台設定的，平常不需要執行這支程式。
//       用程式建立的選單會蓋過後台設定的選單，兩種方式不要混用。
//
// 執行方式：node utils/richMenu.js assets/richmenu.png
// 只看設定、不真的建立：node utils/richMenu.js --dry-run
// 圖片規格：2500 × 843 像素，PNG 或 JPEG，1 MB 以下

import 'dotenv/config'
import fs from 'node:fs'
import path from 'node:path'
import { messagingApi } from '@line/bot-sdk'

const MENU_WIDTH = 2500
const MENU_HEIGHT = 843

// 打開 LINE 分享位置畫面的網址，只有手機版有效
const SHARE_LOCATION_URL = 'https://line.me/R/nv/location/'

// 三個按鈕，順序和圖片一樣由左到右
const BUTTONS = [
  { type: 'postback', label: '開始導航', data: 'menu:go', displayText: '開始導航' },
  { type: 'postback', label: '我的地點', data: 'menu:places', displayText: '我的地點' },
  { type: 'uri', label: '分享位置', uri: SHARE_LOCATION_URL },
]

/** 算出每個按鈕在圖片上的範圍 */
function buildAreas() {
  const buttonWidth = Math.floor(MENU_WIDTH / BUTTONS.length)
  return BUTTONS.map((button, index) => {
    const left = index * buttonWidth
    const isLast = index === BUTTONS.length - 1
    return {
      bounds: {
        x: left,
        y: 0,
        // 2500 不能被 3 整除，剩下的寬度給最後一個按鈕
        width: isLast ? MENU_WIDTH - left : buttonWidth,
        height: MENU_HEIGHT,
      },
      action: button,
    }
  })
}

/** 建立選單、上傳圖片、設為預設選單，最後刪掉舊的選單 */
async function createMenu(menu, imagePath) {
  const config = { channelAccessToken: process.env.CHANNEL_ACCESS_TOKEN }
  const client = new messagingApi.MessagingApiClient(config)
  const imageClient = new messagingApi.MessagingApiBlobClient(config) // 上傳圖片專用

  // 先請 LINE 檢查設定，有錯就會停在這裡，不會建立選單
  await client.validateRichMenuObject(menu)
  const { richMenuId } = await client.createRichMenu(menu)

  const isPng = path.extname(imagePath).toLowerCase() === '.png'
  const imageType = isPng ? 'image/png' : 'image/jpeg'
  const image = new Blob([fs.readFileSync(imagePath)], { type: imageType })
  await imageClient.setRichMenuImage(richMenuId, image)
  await client.setDefaultRichMenu(richMenuId)

  const { richmenus } = await client.getRichMenuList()
  for (const oldMenu of richmenus) {
    if (oldMenu.richMenuId !== richMenuId) await client.deleteRichMenu(oldMenu.richMenuId)
  }
  console.log(`圖文選單建立完成：${richMenuId}`)
}

// ---------- 執行 ----------

const menu = {
  size: { width: MENU_WIDTH, height: MENU_HEIGHT },
  selected: true, // 打開聊天室時直接顯示選單
  name: '大眾運輸導航',
  chatBarText: '選單',
  areas: buildAreas(),
}

const argument = process.argv[2] // 執行時打在檔名後面的文字
if (argument === '--dry-run') {
  console.log(JSON.stringify(menu, null, 2))
} else if (!argument || !fs.existsSync(argument)) {
  console.error('用法：node utils/richMenu.js <圖片路徑>（2500 × 843，PNG 或 JPEG）')
  process.exitCode = 1 // 告訴系統這次執行沒有成功
} else {
  await createMenu(menu, argument)
}
