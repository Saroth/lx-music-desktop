import fs from 'fs'
import fsp from 'fs/promises'
import path from 'path'
import log from '@main/modules/sync/log'
import { LIST_IDS } from '@common/constants'
import { WIN_MAIN_RENDERER_EVENT_NAME } from '@common/ipcNames'
import { sendEvent } from '@main/modules/winMain'
import { registerSyncFile } from '@main/modules/syncLocalMusic'

/**
 * 二期：同步文件传输（客户端侧）。
 * 连接且歌单同步完成后：
 * 1. 推送本机有、hub 没有的文件（按 key 差集）
 * 2. 下载歌单里需要但本机没有的文件到同步目录
 * 播放解析走「同步目录 + 文件名」（utils/music.ts），下载后注册 manifest 纳管。
 */

// 必须被 3 整除：推送时对整文件 base64 做定长切片，切片需 3 字节对齐
const CHUNK_RAW = 240 * 1024
const CHUNK_B64 = CHUNK_RAW / 3 * 4

const fileKeyOf = (musicInfo: LX.Music.MusicInfo) => `${musicInfo.name}|${musicInfo.singer}|${musicInfo.interval}`

let socket: LX.Sync.Client.Socket | null = null
let hooked = false
let unsupported = false
// 正在传输中的 key + 进度（渲染进程据此提示"同步中"、置灰、显示进度）
const syncingKeys = new Set<string>()
const syncProgress = new Map<string, number>()
const broadcastSyncing = () => {
  sendEvent(WIN_MAIN_RENDERER_EVENT_NAME.sync_local_file_state, {
    keys: [...syncingKeys],
    progress: Object.fromEntries(syncProgress),
  })
}
let queue: Promise<void> = Promise.resolve()
const enqueue = (fn: () => Promise<void>) => {
  queue = queue.then(fn).catch(err => { log.error('[fileSync]', err) })
}

interface LocalEntry {
  musicInfo: LX.Music.MusicInfo
  key: string
  baseName: string
  syncPath: string
  readPath: string | null
}

const getEntries = async(): Promise<LocalEntry[]> => {
  const db = global.lx.worker.dbService
  const syncDir = global.lx.appSetting['syncLocal.path']
  const out: LocalEntry[] = []
  const ids = [LIST_IDS.DEFAULT, LIST_IDS.LOVE, ...(await db.getAllUserList()).map(l => l.id)]
  for (const listId of ids) {
    if (listId == LIST_IDS.TEMP) continue
    // eslint-disable-next-line no-await-in-loop
    const musics = await db.getListMusics(listId)
    for (const m of musics) {
      if (m.source != 'local') continue
      const base = path.basename(m.meta.filePath)
      if (!base) continue
      const syncPath = path.join(syncDir, base)
      let readPath: string | null = null
      if (fs.existsSync(m.meta.filePath)) readPath = m.meta.filePath
      else if (fs.existsSync(syncPath)) readPath = syncPath
      out.push({ musicInfo: m, key: fileKeyOf(m), baseName: base, syncPath, readPath })
    }
  }
  return out
}

// 服务端拉取用：短时间内复用歌单扫描结果
let entryCache: { at: number, list: LocalEntry[] } | null = null
const getEntriesCached = async() => {
  if (entryCache && Date.now() - entryCache.at < 3000) return entryCache.list
  const list = await getEntries()
  // eslint-disable-next-line require-atomic-updates -- 单线程 JS，最坏重复扫描一次
  entryCache = { at: Date.now(), list }
  return list
}

// 服务端可调用：暴露本机可用文件（二期互补同步）
const handler = {
  async file_sync_manifest(socket: LX.Sync.Client.Socket): Promise<LX.Sync.FileManifestEntry[]> {
    const entries = await getEntriesCached()
    const out: LX.Sync.FileManifestEntry[] = []
    for (const e of entries) {
      if (!e.readPath) continue
      // eslint-disable-next-line no-await-in-loop
      const stat = await fsp.stat(e.readPath)
      out.push({ key: e.key, fileName: e.baseName, size: stat.size })
    }
    return out
  },

  async file_sync_read(socket: LX.Sync.Client.Socket, key: string, offset: number, length: number) {
    const entries = await getEntriesCached()
    const entry = entries.find(e => e.key == key && e.readPath != null)
    if (!entry) throw new Error('file not found: ' + key)
    const fh = await fsp.open(entry.readPath!, 'r')
    try {
      const buf = Buffer.alloc(length)
      const { bytesRead } = await fh.read(buf, 0, length, offset)
      return { data: buf.subarray(0, bytesRead).toString('base64'), eof: offset + bytesRead >= (await fh.stat()).size }
    } finally {
      await fh.close()
    }
  },
}

export { handler }

const pass = async() => {
  const sock = socket
  if (!sock || unsupported) return
  const entries = await getEntries()
  const available = entries.filter(e => e.readPath != null)
  const needs = entries.filter(e => e.readPath == null)

  let hub: LX.Sync.FileManifestEntry[]
  try {
    hub = await sock.remoteQueueFile.file_hub_manifest()
  } catch {
    // eslint-disable-next-line require-atomic-updates -- 单线程 JS，重复置位无害
    unsupported = true
    log.info('[fileSync] server does not support file sync, disabled')
    return
  }
  const hubMap = new Map(hub.map(e => [e.key, e]))
  const passKeys = needs.map(e => e.key)
  passKeys.forEach(k => {
    syncingKeys.add(k)
    syncProgress.delete(k)
  })
  broadcastSyncing()

  try {
    for (const e of available) {
      if (hubMap.has(e.key)) continue
      // eslint-disable-next-line no-await-in-loop
      const buf = await fsp.readFile(e.readPath!)
      const b64 = buf.toString('base64')
      if (!b64.length) {
      // eslint-disable-next-line no-await-in-loop
        await sock.remoteQueueFile.file_hub_write(e.key, e.baseName, 0, '', true)
      }
      for (let i = 0; i < b64.length; i += CHUNK_B64) {
        const slice = b64.slice(i, i + CHUNK_B64)
        const isLast = i + CHUNK_B64 >= b64.length
        // eslint-disable-next-line no-await-in-loop
        await sock.remoteQueueFile.file_hub_write(e.key, e.baseName, i / 4 * 3, slice, isLast)
      }
      hubMap.set(e.key, { key: e.key, fileName: e.baseName, size: buf.length })
      log.info(`[fileSync] pushed ${e.baseName}`)
    }

    for (const e of needs) {
      const h = hubMap.get(e.key)
      if (!h) continue
      const chunks: string[] = []
      let offset = 0
      for (;;) {
      // eslint-disable-next-line no-await-in-loop
        const { data, eof } = await sock.remoteQueueFile.file_hub_read(e.key, offset, CHUNK_RAW)
        chunks.push(data)
        const consumed = Buffer.from(data, 'base64').length
        offset += consumed
        if (h.size > 0) syncProgress.set(e.key, Math.min(99, Math.floor(offset / h.size * 100)))
        broadcastSyncing()
        if (eof || consumed == 0) break
      }
      syncProgress.set(e.key, 100)
      broadcastSyncing()
      // eslint-disable-next-line no-await-in-loop
      await fsp.mkdir(path.dirname(e.syncPath), { recursive: true })
      // eslint-disable-next-line no-await-in-loop
      await fsp.writeFile(e.syncPath, Buffer.concat(chunks.map(c => Buffer.from(c, 'base64'))))
      registerSyncFile(e.musicInfo, e.baseName)
      broadcastSyncing()
      log.info(`[fileSync] downloaded ${e.baseName}`)
    }
  } finally {
    passKeys.forEach(k => {
      syncingKeys.delete(k)
      syncProgress.delete(k)
    })
    broadcastSyncing()
  }
}

export const startFileSync = (sock: LX.Sync.Client.Socket) => {
  socket = sock
  sock.onClose(() => {
    if (socket === sock) socket = null
  })
  if (!hooked) {
    hooked = true
    const onChange = async() => {
      if (socket) enqueue(pass)
    }
    global.lx.event_list.on('list_music_add', onChange)
    global.lx.event_list.on('list_music_overwrite', onChange)
    global.lx.event_list.on('list_music_update', onChange)
    global.lx.event_list.on('list_data_overwrite', onChange)
  }
  enqueue(pass)
}
