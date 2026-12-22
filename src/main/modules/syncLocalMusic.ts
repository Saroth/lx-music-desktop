import fs from 'fs'
import path from 'path'
import { LIST_IDS } from '@common/constants'
import { filterFileName, decodePath } from '@common/utils/common'
import { clipFileNameLength, formatMusicName } from '@common/utils/tools'
import { log } from '@common/utils'
import getStore from '@main/utils/store'

/**
 * 本地歌曲同步目录：将歌单中的本地歌曲（source == 'local'）复制到配置的目录，
 * 供多端同步/外部同步工具使用。manifest 记录 songId -> 已复制文件名，用于去重与目录迁移。
 */

const MANIFEST_STORE_NAME = 'sync_local_music'
const MANIFEST_KEY = 'manifest'

let manifest: Record<string, string> = {}
let store: ReturnType<typeof getStore>
let currentPath: string = ''
// ponytail: 单条任务队列，避免复制/迁移并发交错
let queue: Promise<void> = Promise.resolve()

const enqueue = (fn: () => Promise<void>) => {
  queue = queue.then(fn).catch(err => { log.error('[syncLocalMusic]', err) })
}

const flush = () => {
  store.set(MANIFEST_KEY, manifest)
}

/** 清理未收藏：按文件名从 manifest 摘除登记 */
export const removeSyncFileByName = (fileName: string) => {
  const keys = Object.keys(manifest)
  const next: Record<string, string> = {}
  for (const key of keys) {
    if (manifest[key] != fileName) next[key] = manifest[key]
  }
  if (Object.keys(next).length != keys.length) {
    manifest = next
    flush()
  }
}

/** 同步目录中未被任何歌单引用的音频文件（清理弹窗数据源） */
export const getOrphanFiles = async(): Promise<string[]> => {
  const syncPath = global.lx.appSetting['syncLocal.path']
  if (!syncPath || !fs.existsSync(syncPath)) return []
  const files = await fs.promises.readdir(syncPath)
  const db = global.lx.worker.dbService
  const used = new Set<string>()
  const ids = [LIST_IDS.DEFAULT, LIST_IDS.LOVE, ...(await db.getAllUserList()).map(l => l.id)]
  for (const listId of ids) {
    if (listId == LIST_IDS.TEMP) continue
    // eslint-disable-next-line no-await-in-loop
    const musicInfos = await db.getListMusics(listId)
    for (const m of musicInfos) {
      if (m.source != 'local') continue
      used.add(decodePath(path.basename(m.meta.filePath)))
    }
  }
  return files.filter(f => !used.has(f) && /\.(mp3|flac|ogg|oga|wav|m4a)$/i.test(f))
}

/** 供二期文件同步登记托管文件（下载/接收后），目录迁移时一并迁移 */
export const registerSyncFile = (musicInfo: LX.Music.MusicInfo, fileName: string) => {
  fileName = decodePath(fileName)
  if (manifest[musicInfo.id] == fileName) return
  manifest[musicInfo.id] = fileName
  flush()
}

const getLocalMeta = (musicInfo: LX.Music.MusicInfo): LX.Music.MusicInfoMeta_local | null => {
  return musicInfo.source == 'local' ? musicInfo.meta : null
}

const buildFileName = (musicInfo: LX.Music.MusicInfo, meta: LX.Music.MusicInfoMeta_local): string => {
  // 优先用源文件原始文件名：与歌单条目 meta.filePath 的 basename 一致，
  // 跨端同步后「配置目录 + 文件名」解析才能对上
  const origName = decodePath(path.basename(meta.filePath))
  if (origName) return origName
  const ext = meta.ext || path.extname(meta.filePath).slice(1) || 'mp3'
  const base = filterFileName(clipFileNameLength(formatMusicName(global.lx.appSetting['download.fileName'], musicInfo.name, musicInfo.singer)))
  return `${base || musicInfo.id || 'unknown'}.${ext}`
}

const copyOne = async(musicInfo: LX.Music.MusicInfo) => {
  const meta = getLocalMeta(musicInfo)
  if (!meta) return
  const syncPath = global.lx.appSetting['syncLocal.path']
  const id = musicInfo.id
  const sourcePath = meta.filePath
  if (!sourcePath) return

  const savedName = manifest[id]
  if (savedName) {
    const baseName = decodePath(path.basename(sourcePath))
    // 老模板命名/百分号编码名迁移为解码后的源文件 basename：播放按「同步目录+basename」匹配
    if (baseName && savedName != baseName) {
      const savedPath = path.join(syncPath, savedName)
      const targetPath = path.join(syncPath, baseName)
      if (fs.existsSync(savedPath)) {
        if (!fs.existsSync(targetPath)) {
          await fs.promises.mkdir(syncPath, { recursive: true })
          await fs.promises.rename(savedPath, targetPath)
        }
        manifest[id] = baseName
        flush()
        return
      }
    }
    const dest = path.join(syncPath, savedName)
    if (fs.existsSync(dest) || !fs.existsSync(sourcePath)) return
    await fs.promises.mkdir(syncPath, { recursive: true })
    await fs.promises.copyFile(sourcePath, dest)
    return
  }

  // 源文件已在同步目录内，只需登记
  const resolvedSource = path.resolve(sourcePath)
  const resolvedSync = path.resolve(syncPath)
  if (resolvedSource == resolvedSync || resolvedSource.startsWith(resolvedSync + path.sep)) {
    manifest[id] = decodePath(path.basename(sourcePath))
    return
  }
  if (!fs.existsSync(sourcePath)) return

  // 文件名即身份：同名视为同一首，直接覆盖
  const fileName = buildFileName(musicInfo, meta)
  await fs.promises.mkdir(syncPath, { recursive: true })
  await fs.promises.copyFile(sourcePath, path.join(syncPath, fileName))
  manifest[id] = fileName
}

const copyMusicInfos = (musicInfos: LX.Music.MusicInfo[]) => {
  if (!global.lx.appSetting['syncLocal.enable']) return
  const locals = musicInfos.filter(m => getLocalMeta(m) != null)
  if (!locals.length) return
  enqueue(async() => {
    for (const musicInfo of locals) {
      try {
        await copyOne(musicInfo)
      } catch (err) {
        console.error('[syncLocalMusic] copyOne failed:', err)
      }
    }
    flush()
  })
}

const backfill = () => {
  if (!global.lx.appSetting['syncLocal.enable']) return
  enqueue(async() => {
    const db = global.lx.worker.dbService
    const ids = [LIST_IDS.DEFAULT, LIST_IDS.LOVE, ...(await db.getAllUserList()).map(l => l.id)]
    for (const listId of ids) {
      if (listId == LIST_IDS.TEMP) continue
      const musicInfos = await db.getListMusics(listId)
      for (const musicInfo of musicInfos) {
        try {
          await copyOne(musicInfo)
        } catch (err) {
          console.error('[syncLocalMusic] copyOne failed:', listId, err)
        }
      }
    }
    flush()
  })
}

/**
 * 跨端同步会把同一首歌（同文件名）在各端的路径都落成条目：
 * 按文件名去重，确定性保留 filePath 字典序最小的一条——
 * 双端计算结果一致，删除互相收敛，不会互删成空。
 */
const normalizeLocalDuplicates = async() => {
  const db = global.lx.worker.dbService
  const ids = [LIST_IDS.DEFAULT, LIST_IDS.LOVE, ...(await db.getAllUserList()).map(l => l.id)]
  for (const listId of ids) {
    if (listId == LIST_IDS.TEMP) continue
    // eslint-disable-next-line no-await-in-loop
    const musicInfos = await db.getListMusics(listId)
    const groups = new Map<string, LX.Music.MusicInfoLocal[]>()
    for (const m of musicInfos) {
      if (m.source != 'local') continue
      const base = path.basename(m.meta.filePath)
      if (!base) continue
      const group = groups.get(base)
      if (group) group.push(m)
      else groups.set(base, [m])
    }
    for (const group of groups.values()) {
      if (group.length < 2) continue
      group.sort((a, b) => a.meta.filePath < b.meta.filePath ? -1 : a.meta.filePath > b.meta.filePath ? 1 : 0)
      const removeIds = group.slice(1).map(m => m.id)
      // eslint-disable-next-line no-await-in-loop
      await global.lx.event_list.list_music_remove(listId, removeIds)
    }
  }
}

let normalizeTimer: NodeJS.Timeout | null = null
/** manifest 里遗留的百分号编码文件名：rename 磁盘文件并规范登记（不依赖歌单条目还在不在） */
const migrateEncodedNames = () => {
  enqueue(async() => {
    const syncPath = global.lx.appSetting['syncLocal.path']
    if (!syncPath) return
    let changed = false
    for (const key of Object.keys(manifest)) {
      const name = manifest[key]
      const decoded = decodePath(name)
      if (decoded == name) continue
      try {
        const from = path.join(syncPath, name)
        const to = path.join(syncPath, decoded)
        if (fs.existsSync(from)) {
          if (!fs.existsSync(to)) {
            await fs.promises.mkdir(syncPath, { recursive: true })
            await fs.promises.rename(from, to)
          }
        }
        manifest[key] = decoded
        changed = true
      } catch (err) {
        console.error('[syncLocalMusic] migrate encoded name failed:', key, err)
      }
    }
    if (changed) flush()
  })
}

const scheduleNormalize = () => {
  if (normalizeTimer) clearTimeout(normalizeTimer)
  normalizeTimer = setTimeout(() => {
    normalizeTimer = null
    enqueue(normalizeLocalDuplicates)
  }, 1500)
}

const migratePath = (oldPath: string, newPath: string) => {
  enqueue(async() => {
    if (!oldPath || oldPath == newPath) return
    const names = [...new Set(Object.values(manifest))]
    if (names.length) {
      await fs.promises.mkdir(newPath, { recursive: true })
      for (const name of names) {
        const from = path.join(oldPath, name)
        const to = path.join(newPath, name)
        if (!fs.existsSync(from) || fs.existsSync(to)) continue
        try {
          await fs.promises.rename(from, to)
        } catch {
          await fs.promises.copyFile(from, to)
          await fs.promises.unlink(from).catch(() => {})
        }
      }
    }
    currentPath = newPath
  })
}

export default () => {
  store = getStore(MANIFEST_STORE_NAME)
  try {
    manifest = store.get<Record<string, string>>(MANIFEST_KEY) || {}
  } catch {
    manifest = {}
  }
  currentPath = global.lx.appSetting['syncLocal.path']

  global.lx.event_list.on('list_music_add', async(listId, musicInfos) => { copyMusicInfos(musicInfos) })
  global.lx.event_list.on('list_music_overwrite', async(listId, musicInfos) => { copyMusicInfos(musicInfos) })
  global.lx.event_list.on('list_data_overwrite', async() => { backfill() })
  global.lx.event_list.on('list_changed', async() => { scheduleNormalize() })
  global.lx.event_app.on('updated_config', (keys, setting) => {
    if (keys.includes('syncLocal.path') && setting['syncLocal.path'] && setting['syncLocal.path'] != currentPath) {
      const oldPath = currentPath
      currentPath = setting['syncLocal.path']
      migratePath(oldPath, currentPath)
    }
    if (keys.includes('syncLocal.enable') && setting['syncLocal.enable']) backfill()
  })

  migrateEncodedNames()
  backfill()
  scheduleNormalize()
}
