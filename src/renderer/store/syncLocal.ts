import { reactive } from '@common/utils/vueTools'
import { rendererOn } from '@common/rendererIpc'
import { WIN_MAIN_RENDERER_EVENT_NAME } from '@common/ipcNames'
import { checkLocalFileAvailable, fileKeyOf } from '@renderer/utils/music'

export { fileKeyOf }

/**
 * 本地歌曲同步状态（渲染进程侧）：
 * - syncing：主进程正在传输的 key 列表（广播）
 * - unavailable：文件不可解析的本地歌 id（异步探测，用于列表置灰与拒播）
 */

const state = reactive<{ syncing: string[], progress: Record<string, number>, unavailable: Set<string> }>({
  syncing: [],
  progress: {},
  unavailable: new Set(),
})

let tracked: LX.Music.MusicInfo[] = []

export const isLocalFileSyncing = (musicInfo: LX.Music.MusicInfo): boolean => {
  return musicInfo.source == 'local' && state.syncing.includes(fileKeyOf(musicInfo))
}

export const isLocalFileUnavailable = (musicInfo: LX.Music.MusicInfo): boolean => {
  return musicInfo.source == 'local' && state.unavailable.has(musicInfo.id)
}

/** 同步进度（0-100），未在同步返回 null */
export const getLocalFileSyncProgress = (musicInfo: LX.Music.MusicInfo): number | null => {
  if (musicInfo.source != 'local') return null
  const key = fileKeyOf(musicInfo)
  if (!state.syncing.includes(key)) return null
  return state.progress[key] ?? 0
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

rendererOn<{ keys: string[], progress: Record<string, number> }>(WIN_MAIN_RENDERER_EVENT_NAME.sync_local_file_state, ({ params }) => {
  // 仅 keys 成员变化（同步开始/结束）时重查可用性：
  // 每个进度 tick 都全列表重查会对缺失文件反复触发 pull，打满主进程导致进度卡顿
  const prev = new Set(state.syncing)
  const next = new Set(params.keys)
  const membershipChanged = prev.size != next.size || [...next].some(k => !prev.has(k))
  state.syncing = params.keys
  state.progress = params.progress
  if (membershipChanged) void refreshLocalFileAvailability(tracked)
})
