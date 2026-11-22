import axios from 'axios'
import { log } from '../utils/logger.js'

export default async (event) => {
  const keyword = event.message.text.trim()

  try {
    const { data } = await axios.get('https://nominatim.openstreetmap.org/search', {
      params: {
        q: keyword,
        format: 'jsonv2',
        addressdetails: 1,
        countrycodes: 'tw',
        limit: 5,
        'accept-language': 'zh-TW',
      },
      headers: {
        'User-Agent': 'MyTransitBot/1.0 (your-contact-email)',
      },
      timeout: 10000,
    })

    await log('nominatim', {
      keyword,
      status: data.length > 0 ? 'success' : 'no_result',
      resultCount: data.length,
      results: data,
    })
  } catch (error) {
    await log('nominatim', {
      keyword,
      status: 'error',
      error: {
        message: error.message,
        statusCode: error.response?.status ?? null,
        response: error.response?.data ?? null,
      },
    }).catch((logError) => {
      console.error('Log 寫入失敗：', logError.message)
    })

    console.error('地點搜尋失敗：', error.message)
  }
}
