import { httpFetch } from '../../request'
import musicSearch from './musicSearch'
import songList from './songList'
import { pickAudioStream, normPic } from './helpers'

const defaultHeaders = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  Referer: 'https://www.bilibili.com/',
}

// cid 按 bvid 缓存：同一视频翻页/重播无需重复查询
const cidCache = new Map()

const getCid = (bvid, retryNum = 0) => {
  if (cidCache.has(bvid)) return Promise.resolve(cidCache.get(bvid))
  if (retryNum > 2) return Promise.reject(new Error('try max num'))
  const requestObj = httpFetch(`https://api.bilibili.com/x/player/pagelist?bvid=${bvid}`, {
    headers: defaultHeaders,
  })
  return requestObj.promise.then(({ body }) => {
    if (!body || body.code !== 0 || !body.data?.length) return getCid(bvid, retryNum + 1)
    const cid = body.data[0].cid
    cidCache.set(bvid, cid)
    return cid
  })
}

// bl 未实现 hotSearch/leaderboard/songList.search 等可选能力，
// 联合类型上这些访问点会报缺属性（各访问点均有运行时守卫），标 any 让联合吸收
/** @type {any} */
const bl = {
  // qualityList 需声明本渠道可用音质，否则 assertApiSupport('bl') 为 false，
  // 搜索结果无法点击播放、列表被置灰（见 store/utils.ts assertApiSupport）
  qualitys: ['128k', '320k'],
  musicSearch,
  songList,

  // 返回 {promise}，promise resolve {url, type}（core/music/utils 消费契约）
  getMusicUrl(songInfo, type) {
    const bvid = songInfo.songmid
    const promise = getCid(bvid).then(cid => {
      const requestObj = httpFetch(`https://api.bilibili.com/x/player/playurl?bvid=${bvid}&cid=${cid}&fnval=16`, {
        headers: defaultHeaders,
      })
      return requestObj.promise.then(({ body }) => {
        if (!body || body.code !== 0) throw new Error(body?.message ?? '获取播放地址失败')
        const stream = pickAudioStream(body.data?.dash, type)
        if (!stream?.url) throw new Error('未找到可播放的音频流')
        return { url: stream.url, type }
      })
    })
    return { promise }
  },

  // B 站视频无歌词接口，返回带时间标签的占位歌词（existTimeExp 校验要求 [mm:ss.xx] 格式）
  getLyric() {
    return {
      promise: Promise.resolve({
        lyric: '[00:00.00]暂无歌词',
        tlyric: null,
        rlyric: null,
        lxlyric: null,
      }),
    }
  },

  // 返回 Promise<string>（core/music/utils 消费契约，非 {promise}）
  getPic(songInfo) {
    const cached = normPic(songInfo.img)
    if (cached) return Promise.resolve(cached)
    const requestObj = httpFetch(`https://api.bilibili.com/x/web-interface/view?bvid=${songInfo.songmid}`, {
      headers: defaultHeaders,
    })
    return requestObj.promise.then(({ body }) => {
      if (!body || body.code !== 0 || !body.data?.pic) throw new Error('获取封面失败')
      return normPic(body.data.pic)
    })
  },

  // 同步返回字符串（useMusicActions 等调用方不 await）
  getMusicDetailPageUrl(songInfo) {
    return `https://www.bilibili.com/video/${songInfo.songmid}`
  },
}

export default bl
