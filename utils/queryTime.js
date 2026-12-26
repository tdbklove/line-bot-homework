// 到站資訊共用的文字：查詢時間和「無資訊」

export const NO_INFO = '無資訊' // 沒有資料時顯示這個，不能顯示成 0 分鐘，會讓人誤會車來了

/** 把時間變成台灣時間的「時:分:秒」，例如 08:05:30 */
export function formatQueryTime(date = new Date()) {
  return date.toLocaleTimeString('zh-TW', { timeZone: 'Asia/Taipei', hour12: false })
}
