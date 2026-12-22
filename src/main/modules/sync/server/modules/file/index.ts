import fs from 'fs'
import fsp from 'fs/promises'
import path from 'path'
import log from '@main/modules/sync/log'
import { LIST_IDS } from '@common/constants'
import { decodePath } from '@common/utils/common'
import { getConnectedClients } from '@main/modules/sync/server/server/server'
import { registerSyncFile } from '@main/modules/syncLocalMusic'
import { pushKeys, pushProgress, broadcastFileState } from '@main/modules/sync/fileState'

/**
 * 二期：同步文件传输（hub 模式）。
 * hub = 服务端同步目录；客户端驱动：拉 hub 清单、推自己有的文件、按 key 下载。
 * key = 歌名|歌手|时长（本地歌 id 是绝对路径，跨端不一致，不能做 key）。
 */

interface HubEntry { fileName: string, size: number, absPath: string }
interface WriteSession { owner: unknown, fileName: string, discard: boolean, buffers: Buffer[], received: number }

const getSyncDir = () => global.lx.appSetting['syncLocal.path']

export const fileKeyOf = (musicInfo: LX.Music.MusicInfo) => `${musicInfo.name}|${musicInfo.singer}|${musicInfo.interval}`

let hubCache: Map<string, HubEntry> | null = null
let listChangedHooked = false
// key -> fileName，服务端本 run 内已接收但歌单条目尚未到达的文件
const pushedFiles = new Map<string, string>()
const writeSessions = new Map<string, WriteSession>()

const hookListChanged = () => {
  if (listChangedHooked) return
  listChangedHooked = true
  global.lx.event_list.on('list_changed', () => { hubCache = null })
}

const buildHub = async(): Promise<Map<string, HubEntry>> => {
  const db = global.lx.worker.dbService
  const syncDir = getSyncDir()
  const hub = new Map<string, HubEntry>()
  const ids = [LIST_IDS.DEFAULT, LIST_IDS.LOVE, ...(await db.getAllUserList()).map(l => l.id)]
  for (const listId of ids) {
    if (listId == LIST_IDS.TEMP) continue
    // eslint-disable-next-line no-await-in-loop
    const musics = await db.getListMusics(listId)
    for (const m of musics) {
      if (m.source != 'local') continue
      const base = decodePath(path.basename(m.meta.filePath))
      if (!base) continue
      const key = fileKeyOf(m)
      if (hub.has(key)) continue
      let abs = path.join(syncDir, base)
      if (!fs.existsSync(abs)) abs = m.meta.filePath
      if (!fs.existsSync(abs)) continue
      hub.set(key, { fileName: base, size: fs.statSync(abs).size, absPath: abs })
      // 同步目录内的托管文件补登 manifest，目录迁移时不丢
      if (path.dirname(abs) == path.normalize(syncDir)) registerSyncFile(m, base)
    }
  }
  for (const [key, fileName] of pushedFiles) {
    if (hub.has(key)) continue
    const abs = path.join(getSyncDir(), fileName)
    if (fs.existsSync(abs)) hub.set(key, { fileName, size: fs.statSync(abs).size, absPath: abs })
  }
  return hub
}

const getHub = async() => {
  hookListChanged()
  // eslint-disable-next-line require-atomic-updates -- 单线程 JS，最坏重复构建一次
  if (!hubCache) hubCache = await buildHub()
  return hubCache
}

const handler = {
  async file_hub_manifest(socket: LX.Sync.Server.Socket): Promise<LX.Sync.FileManifestEntry[]> {
    const hub = await getHub()
    return [...hub.entries()].map(([key, e]) => ({ key, fileName: e.fileName, size: e.size }))
  },

  async file_hub_write(socket: LX.Sync.Server.Socket, key: string, fileName: string, offset: number, data: string, isLast: boolean, totalSize: number = 0) {
    fileName = decodePath(fileName)
    let session = writeSessions.get(key)
    if (!session) {
      const dest = path.join(getSyncDir(), fileName)
      session = {
        owner: socket,
        fileName,
        discard: fs.existsSync(dest),
        buffers: [],
        received: 0,
      }
      writeSessions.set(key, session)
      // 推送方断线时清理未完成会话，避免进度卡死
      socket.onClose(() => {
        if (writeSessions.get(key) !== session) return
        writeSessions.delete(key)
        pushKeys.delete(key)
        pushProgress.delete(key)
        broadcastFileState()
      })
    }
    // 不同客户端并发推同一 key 时，先到者胜，后者丢弃
    if (session.owner === socket && !session.discard) {
      const buf = Buffer.from(data, 'base64')
      session.buffers.push(buf)
      session.received += buf.length
      pushKeys.add(key)
      if (totalSize > 0) pushProgress.set(key, Math.min(99, Math.floor(session.received / totalSize * 100)))
      broadcastFileState()
    }
    if (isLast) {
      writeSessions.delete(key)
      if (session.owner === socket && !session.discard) {
        const buf = Buffer.concat(session.buffers)
        await fsp.mkdir(getSyncDir(), { recursive: true })
        await fsp.writeFile(path.join(getSyncDir(), session.fileName), buf)
        pushedFiles.set(key, session.fileName)
        // eslint-disable-next-line require-atomic-updates -- 单线程 JS，失效重算无害
        hubCache = null
        log.info(`[fileSync] hub received ${session.fileName} (${buf.length} bytes)`)
        pushProgress.set(key, 100)
        broadcastFileState()
      }
      pushKeys.delete(key)
      pushProgress.delete(key)
      broadcastFileState()
    }
    return { fileName: session.fileName }
  },

  async file_hub_read(socket: LX.Sync.Server.Socket, key: string, offset: number, length: number) {
    const hub = await getHub()
    const entry = hub.get(key)
    if (!entry) throw new Error('file not found: ' + key)
    const fh = await fsp.open(entry.absPath, 'r')
    try {
      const buf = Buffer.alloc(length)
      const { bytesRead } = await fh.read(buf, 0, length, offset)
      return { data: buf.subarray(0, bytesRead).toString('base64'), eof: offset + bytesRead >= entry.size }
    } finally {
      await fh.close()
    }
  },
}

/**
 * 服务端缺文件时从已连接的客户端拉取（互补同步，播放/解析失败时触发）
 */
export const pullFromClients = async(key: string, fileName: string): Promise<boolean> => {
  fileName = decodePath(fileName)
  const syncDir = getSyncDir()
  const dest = path.join(syncDir, fileName)
  if (fs.existsSync(dest)) {
    pushedFiles.set(key, fileName)
    hubCache = null
    return true
  }
  for (const client of getConnectedClients()) {
    try {
      const manifest = await client.remoteQueueFile.file_sync_manifest()
      const entry = manifest.find((e: LX.Sync.FileManifestEntry) => e.key == key)
      if (!entry) continue
      const chunks: Buffer[] = []
      let offset = 0
      for (;;) {
        // eslint-disable-next-line no-await-in-loop
        const { data, eof } = await client.remoteQueueFile.file_sync_read(key, offset, 240 * 1024)
        const buf = Buffer.from(data, 'base64')
        chunks.push(buf)
        offset += buf.length
        if (eof || !buf.length) break
      }
      await fsp.mkdir(syncDir, { recursive: true })
      await fsp.writeFile(dest, Buffer.concat(chunks))
      pushedFiles.set(key, fileName)
      // eslint-disable-next-line require-atomic-updates -- 单线程 JS
      hubCache = null
      log.info(`[fileSync] pulled ${fileName} from client (${offset} bytes)`)
      return true
    } catch {
      // 老客户端不支持或该端没有此文件，尝试下一个
      continue
    }
  }
  return false
}

export const sync = { handler }
