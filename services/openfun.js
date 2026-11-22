import axios from 'axios'
import { log } from '../utils/logger.js'

export default async (event) => {
  const apis = ['/stations', '/route', '/trains/arrival', '/youbike']

  try {
    const { data } = await axios.get(`https://metro-taipei.api.openfun.dev${apis[0]}`, {
      headers: {
        Authorization: `Bearer ${process.env.OPENAPI_KEY}`,
      },
      timeout: 10000,
    })

    await log('nominatim', {
      event,
      status: data.length > 0 ? 'success' : 'no_result',
      resultCount: data.length,
      results: data,
    })
  } catch (error) {
    await log('nominatim', {
      event,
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
