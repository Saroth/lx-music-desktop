import { sendEvent } from '@main/modules/winMain'
import { WIN_MAIN_RENDERER_EVENT_NAME } from '@common/ipcNames'

/**
 * 文件同步传输状态（双端广播共享）：
 * - downloadKeys/downloadProgress：本端作为客户端下载的进度
 * - pushKeys/pushProgress：对端推送到本机（服务端接收中）的进度
 */

export const downloadKeys = new Set<string>()
export const downloadProgress = new Map<string, number>()
export const pushKeys = new Set<string>()
export const pushProgress = new Map<string, number>()

export const broadcastFileState = () => {
  const keys = [...new Set([...downloadKeys, ...pushKeys])]
  const progress = {
    ...Object.fromEntries(downloadProgress),
    ...Object.fromEntries(pushProgress),
  }
  sendEvent(WIN_MAIN_RENDERER_EVENT_NAME.sync_local_file_state, { keys, progress })
}
