import { encodePath } from '@common/utils/common'
import { getLocalFilePath } from '@renderer/utils/music'
import { isLocalFileSyncing } from '@renderer/store/syncLocal'

import {
  buildLyricInfo,
  getCachedLyricInfo,
} from './utils'


// 本地歌只解析本地文件：isRefresh（播放失败后的刷新）同样不走在线换源，
// 否则会按歌名找到在线的错误歌曲；文件缺失时统一拒绝播放
export const getMusicUrl = async({ musicInfo }: {
  musicInfo: LX.Music.MusicInfoLocal
  isRefresh: boolean
  allowToggleSource?: boolean
  onToggleSource?: (musicInfo?: LX.Music.MusicInfoOnline) => void
}): Promise<string> => {
  const path = await getLocalFilePath(musicInfo)
  if (path) return encodePath(path)
  const msg = window.i18n.t(isLocalFileSyncing(musicInfo) ? 'sync_local_file_syncing_tip' : 'sync_local_file_missing_tip')
  throw new Error(msg)
}

export const getPicUrl = async({ musicInfo, isRefresh }: {
  musicInfo: LX.Music.MusicInfoLocal
  listId?: string | null
  isRefresh: boolean
  onToggleSource?: (musicInfo?: LX.Music.MusicInfoOnline) => void
}): Promise<string> => {
  if (!isRefresh) {
    const pic = await window.lx.worker.main.getMusicFilePic(await getLocalFilePath(musicInfo).then(p => p || musicInfo.meta.filePath))
    if (pic) return pic

    if (musicInfo.meta.picUrl) return musicInfo.meta.picUrl
  }
  // 本地歌曲不联网抓取封面
  return ''
}

export const getLyricInfo = async({ musicInfo, isRefresh }: {
  musicInfo: LX.Music.MusicInfoLocal
  isRefresh: boolean
  onToggleSource?: (musicInfo?: LX.Music.MusicInfoOnline) => void
}): Promise<LX.Player.LyricInfo> => {
  if (!isRefresh) {
    const [lyricInfo, fileLyricInfo] = await Promise.all([getCachedLyricInfo(musicInfo), window.lx.worker.main.getMusicFileLyric(await getLocalFilePath(musicInfo).then(p => p || musicInfo.meta.filePath))])
    // console.log(lyricInfo, fileLyricInfo)
    if (lyricInfo?.lyric && lyricInfo.lyric != fileLyricInfo?.lyric) {
      // 存在已编辑歌词
      return buildLyricInfo({ ...lyricInfo, rawlrcInfo: fileLyricInfo ?? lyricInfo.rawlrcInfo })
    }

    if (fileLyricInfo) return buildLyricInfo(fileLyricInfo)
    if (lyricInfo?.lyric) return buildLyricInfo(lyricInfo)
  }
  // 本地歌曲不联网抓取歌词
  return buildLyricInfo({ lyric: '' })
}
