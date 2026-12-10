// bilibili 渠道纯工具函数：零依赖，可被 node 直接自检（helpers.test.mjs）

/**
 * 解析时长为秒数
 * 支持：数字秒（收藏夹 duration）、"4:30"、"1:02:03"（搜索 duration）
 */
export const parseDuration = (input) => {
  if (typeof input == 'number') return Number.isFinite(input) ? input : 0
  if (typeof input != 'string') return 0
  const parts = input.split(':').map(Number)
  if (!parts.length || parts.some(isNaN)) return 0
  return parts.reduce((acc, part) => acc * 60 + part, 0)
}

/**
 * 清洗搜索结果标题：去掉 <em> 等 HTML 标签与基础实体
 */
export const cleanTitle = (title) => String(title ?? '')
  .replace(/<[^>]+>/g, '')
  .replace(/&amp;/g, '&')
  .replace(/&lt;/g, '<')
  .replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"')
  .replace(/&#39;/g, "'")
  .replace(/&nbsp;/g, ' ')

/**
 * 规范化封面地址：// 协议相对 → https，http → https
 */
export const normPic = (url) => {
  if (!url || typeof url != 'string') return null
  if (url.startsWith('//')) return 'https:' + url
  return url.replace(/^http:\/\//, 'https://')
}

/**
 * 从打开歌单粘贴的文本中解析收藏夹 fid
 * 支持：完整 URL（fid=80156146）、纯数字、ml 前缀（ml80156146）
 * @returns {string|null} fid
 */
export const parseFavId = (input) => {
  const str = String(input ?? '').trim()
  let match = str.match(/[?&]fid=(\d+)/)
  if (match) return match[1]
  match = str.match(/^ml(\d+)$/i)
  if (match) return match[1]
  if (/^\d+$/.test(str)) return str
  return null
}

/**
 * 按请求音质从 DASH 响应中挑选音频流
 * B 站音频档位：30216=64k、30232=132k、30280=192k
 * @param {{audio?: Array<{id: number, baseUrl?: string, base_url?: string, bandwidth?: number}>}} dash
 * @param {string} quality LX.Quality
 * @returns {{url: string, id: number}|null}
 */
export const pickAudioStream = (dash, quality) => {
  const audios = dash?.audio
  if (!Array.isArray(audios) || !audios.length) return null
  const preferIds = quality == '320k' ? [30280, 30232, 30216] : [30232, 30216, 30280]
  for (const id of preferIds) {
    const stream = audios.find(item => item.id == id)
    if (stream) return { url: stream.baseUrl || stream.base_url, id }
  }
  // 兜底：取带宽最高的一路
  const best = audios.reduce((a, b) => (b.bandwidth ?? 0) > (a.bandwidth ?? 0) ? b : a)
  return { url: best.baseUrl || best.base_url, id: best.id }
}

/**
 * 估算音质体积（B 站播放前无法得知真实大小，按标称码率估算，仅用于菜单显示）
 * @param {number} duration 秒
 * @param {(bytes: number) => string} formatSize 体积格式化函数（注入 sizeFormate 保持零依赖）
 */
export const buildQualityTypes = (duration, formatSize) => {
  const size128k = formatSize(Math.max(0, Math.round(duration * 16 * 1024)))
  const size320k = formatSize(Math.max(0, Math.round(duration * 40 * 1024)))
  const types = [
    { type: '128k', size: size128k },
    { type: '320k', size: size320k },
  ]
  const _types = {
    '128k': { size: size128k },
    '320k': { size: size320k },
  }
  return { types, _types }
}
