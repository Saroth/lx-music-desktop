import { reactive } from '@common/utils/vueTools'
import { rendererOn } from '@common/rendererIpc'
import { WIN_MAIN_RENDERER_EVENT_NAME } from '@common/ipcNames'
import { checkLocalFileAvailable } from '@renderer/utils/music'

/**
 * 本地歌曲同步状态（渲染进程侧）：
 * - syncing：主进程正在传输的 key 列表（广播）
 * - unavailable：文件不可解析的本地歌 id（异步探测，用于列表置灰与拒播）
 */

const state = reactive({
  syncing: [] as string[],
  unavailable: new Set<string>(),
})

let tracked: LX.Music.MusicInfo[] = []

export const fileKeyOf = (musicInfo: LX.Music.MusicInfo) => `${musicInfo.name}|${musicInfo.singer}|${musicInfo.interval}`

export const isLocalFileSyncing = (musicInfo: LX.Music.MusicInfo): boolean => {
  return musicInfo.source == 'local' && state.syncing.includes(fileKeyOf(musicInfo))
}

export const isLocalFileUnavailable = (musicInfo: LX.Music.MusicInfo): boolean => {
  return musicInfo.source == 'local' && state.unavailable.has(musicInfo.id)
}

export const refreshLocalFileAvailability = async(items: LX.Music.MusicInfo[]) => {
  tracked = items
  for (const item of items) {
    if (item.source != 'local') continue
    // eslint-disable-next-line no-await-in-loop
    const available = await checkLocalFileAvailable(item)
    if (available) state.unavailable.delete(item.id)
    else state.unavailable.add(item.id)
  }
}

rendererOn<string[]>(WIN_MAIN_RENDERER_EVENT_NAME.sync_local_file_state, ({ params }) => {
  state.syncing = params
  void refreshLocalFileAvailability(tracked)
})
