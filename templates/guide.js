// 使用說明卡：加入好友時，或輸入「使用說明」時回覆
// 寫給不熟悉手機操作的使用者：每一步都對應選單上看得到的按鈕名稱
import {
  COLORS,
  text,
  bubble,
  header,
  body,
  footer,
  postback,
  secondaryButton,
  withSeparators,
} from './flex.js'
import { POSTBACK } from './places.js'

export const GUIDE_STEPS = [
  {
    title: '設定地點',
    detail: '點下方選單的「我的地點」→「變更地點」，輸入地點名稱或地址，存成住家、公司或其他。',
  },
  { title: '開始導航', detail: '點選單的「開始導航」，選擇要去的地方。' },
  { title: '分享位置', detail: '點選單的「分享位置」，在地圖上按「分享」。' },
  { title: '選擇方案', detail: '從最多 3 個方案中，按「選這個」。' },
  {
    title: '看到站時間',
    detail:
      '機器人會告訴你站牌在哪裡，以及公車、捷運還要幾分鐘到。換下一段車時，再分享一次位置就好。',
  },
]

const stepRow = (step, i) => ({
  type: 'box',
  layout: 'horizontal',
  spacing: 'md',
  contents: [
    {
      type: 'box',
      layout: 'vertical',
      flex: 0,
      width: '28px',
      height: '28px',
      cornerRadius: '14px',
      backgroundColor: COLORS.busHeader,
      justifyContent: 'center',
      contents: [
        text(String(i + 1), { size: 'sm', weight: 'bold', color: '#FFFFFF', align: 'center' }),
      ],
    },
    {
      type: 'box',
      layout: 'vertical',
      spacing: 'xs',
      contents: [
        text(step.title, { size: 'md', weight: 'bold', color: COLORS.text }),
        text(step.detail, { size: 'sm', color: COLORS.sub, wrap: true }),
      ],
    },
  ],
})

export function buildGuideBubble() {
  return bubble({
    header: header('使用說明', '第一次使用，請先設定地點'),
    body: body([
      ...withSeparators(GUIDE_STEPS.map(stepRow)),
      { type: 'separator' },
      // 核心原則：不判斷趕不趕得上，只提供到站倒數
      text('※ 到站時間僅供參考，是否趕得上請自行判斷。', {
        size: 'xs',
        color: COLORS.alert,
        wrap: true,
      }),
      text('忘記怎麼用時，輸入「使用說明」就會再看到這張卡片。', {
        size: 'xs',
        color: COLORS.sub,
        wrap: true,
      }),
    ]),
    footer: footer([secondaryButton(postback('現在就設定地點', POSTBACK.changePlace))]),
  })
}
