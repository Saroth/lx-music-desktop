import { httpFetch } from '../../request'
import { sizeFormate, formatPlayTime, formatPlayCount } from '../../index'
import { parseDuration, normPic, parseFavId, buildQualityTypes } from './helpers'

const RESOURCE_LIST_URL = 'https://api.bilibili.com/x/v3/fav/resource/list?platform=web&media_id='

const defaultHeaders = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  Referer: 'https://space.bilibili.com/',
}

export default {
  _requestObj_list: null,
  limit_list: 30,
  // B 站没有歌单广场，sortList 仅用于让歌单页正常渲染（点击后展示空列表）
  sortList: [
    {
      name: '收藏夹',
      id: 'default',
    },
  ],

  // 打开歌单：id 可为完整收藏夹 URL、纯 fid 或 ml 前缀 id
  getListDetail(id, page, retryNum = 0) {
    if (this._requestObj_list) this._requestObj_list.cancelHttp()
    if (retryNum > 2) return Promise.reject(new Error('try max num'))
    const fid = parseFavId(id)
    if (!fid) return Promise.reject(new Error('invalid favlist id'))

    this._requestObj_list = httpFetch(`${RESOURCE_LIST_URL}${fid}&pn=${page}&ps=${this.limit_list}`, {
      headers: defaultHeaders,
    })
    return this._requestObj_list.promise.then(({ body }) => {
      if (!body || body.code !== 0) return this.getListDetail(id, page, retryNum + 1)
      const data = body.data ?? {}
      const info = data.info ?? {}
      const medias = data.medias ?? []

      const list = medias.map(item => {
        const duration = parseDuration(item.duration)
        const { types, _types } = buildQualityTypes(duration, sizeFormate)
        return {
          singer: item.upper?.name ?? '',
          name: item.title,
          albumName: info.title ?? '',
          albumId: '',
          songmid: item.bvid,
          source: 'bl',
          interval: formatPlayTime(duration),
          img: normPic(item.cover),
          lrc: null,
          types,
          _types,
          typeUrl: {},
        }
      })

      return {
        list,
        page,
        limit: this.limit_list,
        total: info.media_count ?? list.length,
        source: 'bl',
        info: {
          name: info.title ?? '',
          img: normPic(info.cover),
          desc: info.intro ?? '',
          author: info.upper?.name ?? '',
          play_count: formatPlayCount(info.cnt_info?.play ?? 0),
        },
      }
    })
  },

  // B 站无歌单广场/标签，返回空结构保证歌单页正常渲染
  getTags() {
    return Promise.resolve({
      hotTag: [],
      tags: [],
      source: 'bl',
    })
  },

  getList(sortId, tagId, page) {
    return Promise.resolve({
      list: [],
      total: 0,
      page,
      limit: this.limit_list,
      source: 'bl',
    })
  },

  // 右键“歌单详情页”：sourceListId 即打开时粘贴的原文，完整 URL 原样返回；
  // 纯 fid 时查一次接口拿 mid，拼出空间收藏夹页地址（调用方有 await，支持 Promise）
  getDetailPageUrl(id) {
    const str = String(id ?? '').trim()
    if (/^https?:\/\//.test(str)) return Promise.resolve(str)
    const fid = parseFavId(str)
    if (!fid) return Promise.resolve('')
    return httpFetch(`${RESOURCE_LIST_URL}${fid}&pn=1&ps=1`, {
      headers: defaultHeaders,
    }).promise.then(({ body }) => {
      const mid = body?.code === 0 ? body.data?.info?.mid : null
      return mid
        ? `https://space.bilibili.com/${mid}/favlist?fid=${fid}`
        : `https://search.bilibili.com/all?keyword=${fid}`
    }).catch(() => `https://search.bilibili.com/all?keyword=${fid}`)
  },
}
