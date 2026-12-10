import { httpFetch } from '../../request'
import { sizeFormate, formatPlayTime } from '../../index'
import { parseDuration, cleanTitle, normPic, buildQualityTypes } from './helpers'

const SEARCH_URL = 'https://api.bilibili.com/x/web-interface/search/type?search_type=video&keyword='

const defaultHeaders = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  Referer: 'https://search.bilibili.com/',
}

export default {
  limit: 20,
  total: 0,
  page: 0,
  allPage: 1,

  filterData(rawList) {
    const list = []
    const ids = new Set()
    rawList.forEach(item => {
      if (!item?.bvid || ids.has(item.bvid)) return
      ids.add(item.bvid)

      const duration = parseDuration(item.duration)
      const { types, _types } = buildQualityTypes(duration, sizeFormate)

      list.push({
        singer: item.author,
        name: cleanTitle(item.title),
        albumName: '',
        albumId: '',
        songmid: item.bvid,
        source: 'bl',
        interval: formatPlayTime(duration),
        img: normPic(item.pic),
        lrc: null,
        types,
        _types,
        typeUrl: {},
      })
    })
    return list
  },

  // 签名兼容 store 调用 search(text, page, limit)；B 站接口固定每页 20 条，limit 忽略
  search(str, page = 1, limit, retryNum = 0) {
    if (++retryNum > 3) return Promise.reject(new Error('try max num'))
    const requestObj = httpFetch(`${SEARCH_URL}${encodeURIComponent(str)}&page=${page}`, {
      headers: defaultHeaders,
    })
    return requestObj.promise.then(({ body }) => {
      if (!body || body.code !== 0) return this.search(str, page, limit, retryNum)
      const data = body.data ?? {}
      const rawList = data.result ?? []

      this.total = data.numResults ?? 0
      this.page = page
      this.allPage = data.numPages ?? 1

      return {
        list: this.filterData(rawList),
        allPage: this.allPage,
        limit: this.limit,
        total: this.total,
        source: 'bl',
      }
    })
  },
}
