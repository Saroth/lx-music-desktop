import fs from 'fs'
import fsp from 'fs/promises'
import path from 'path'
import log from '@main/modules/sync/log'
import { LIST_IDS } from '@common/constants'
import { registerSyncFile } from '@main/modules/syncLocalMusic'
import { downloadKeys as syncingKeys, downloadProgress as syncProgress, broadcastFileState as broadcastSyncing } from '@main/modules/sync/fileState'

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
// 传输状态共享（含对端推送本机的进度），广播由 fileState 统一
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
      // 断点续传：查服务端已接收字节，从该偏移继续推
      let start = 0
      try {
        // eslint-disable-next-line no-await-in-loop
        const st = await sock.remoteQueueFile.file_hub_status(e.key, e.baseName)
        if (st.done) {
          hubMap.set(e.key, { key: e.key, fileName: e.baseName, size: 0 })
          continue
        }
        start = st.received
      } catch {
        // 老服务端不支持状态查询，从头推
      }
      if (start % 3) start -= start % 3
      // eslint-disable-next-line no-await-in-loop
      const buf = await fsp.readFile(e.readPath!)
      const b64 = buf.toString('base64')
      let i = start / 3 * 4
      for (;;) {
        const slice = b64.slice(i, i + CHUNK_B64)
        const isLast = i + CHUNK_B64 >= b64.length
        // eslint-disable-next-line no-await-in-loop
        await sock.remoteQueueFile.file_hub_write(e.key, e.baseName, i / 4 * 3, slice, isLast, buf.length)
        if (isLast) break
        i += CHUNK_B64
      }
      hubMap.set(e.key, { key: e.key, fileName: e.baseName, size: buf.length })
      log.info(`[fileSync] pushed ${e.baseName}`)
    }

    for (const e of needs) {
      const h = hubMap.get(e.key)
      if (!h) continue
      // eslint-disable-next-line no-await-in-loop
      if (await fsp.stat(e.syncPath).then(() => true).catch(() => false)) {
        registerSyncFile(e.musicInfo, e.baseName)
        continue
      }
      await fsp.mkdir(path.dirname(e.syncPath), { recursive: true })
      // 断点续传：过程文件 .part 放同步目录，重连后从已有字节继续
      const partPath = e.syncPath + '.part'
      let offset = 0
      // eslint-disable-next-line no-await-in-loop
      const partStat = await fsp.stat(partPath).catch(() => null)
      if (partStat) {
        offset = partStat.size
        if (h.size > 0 && offset > h.size) {
          // eslint-disable-next-line no-await-in-loop
          await fsp.unlink(partPath).catch(() => {})
          offset = 0
        } else if (h.size > 0 && offset == h.size) {
          // eslint-disable-next-line no-await-in-loop
          await fsp.rename(partPath, e.syncPath)
          registerSyncFile(e.musicInfo, e.baseName)
          log.info(`[fileSync] downloaded ${e.baseName} (resumed complete)`)
          continue
        }
      }
      if (h.size > 0) syncProgress.set(e.key, Math.min(99, Math.floor(offset / h.size * 100)))
      broadcastSyncing()
      let completed = false
      // eslint-disable-next-line no-await-in-loop
      const fh = await fsp.open(partPath, offset > 0 ? 'a' : 'w')
      try {
        for (;;) {
          // eslint-disable-next-line no-await-in-loop
          const { data, eof } = await sock.remoteQueueFile.file_hub_read(e.key, offset, CHUNK_RAW)
          const buf = Buffer.from(data, 'base64')
          if (buf.length) await fh.write(buf)
          offset += buf.length
          if (h.size > 0) syncProgress.set(e.key, Math.min(99, Math.floor(offset / h.size * 100)))
          broadcastSyncing()
          if (eof || !buf.length) {
            completed = eof
            break
          }
        }
      } finally {
        await fh.close()
      }
      if (!completed) {
        // 未收完（连接中断）：保留 .part，下次续传
        log.info(`[fileSync] download interrupted ${e.baseName} at ${offset} bytes`)
        continue
      }
      syncProgress.set(e.key, 100)
      broadcastSyncing()
      // eslint-disable-next-line no-await-in-loop
      await fsp.rename(partPath, e.syncPath)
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
