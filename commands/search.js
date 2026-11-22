import nominatim from '../services/nominatim.js'
import openfun from '../services/openfun.js'
import maas from '../services/maas.js'

export default async (event) => {
  // 測試用：固定起訖點（台北車站 → 市政府站），結果寫入 dump/log.json
  try {
    await maas({ lat: 25.047743, lon: 121.516273 }, { lat: 25.041171, lon: 121.565228 })
  } catch {
    // 錯誤已由 maas 寫入 log，這裡避免程式因未處理的錯誤而停止
  }
  // openfun(event)
  // nominatim(event)
}
