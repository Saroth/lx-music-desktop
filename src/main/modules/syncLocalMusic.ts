import fs from 'fs'
import path from 'path'
import { LIST_IDS } from '@common/constants'
import { filterFileName } from '@common/utils/common'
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

/** 供二期文件同步登记托管文件（下载/接收后），目录迁移时一并迁移 */
export const registerSyncFile = (musicInfo: LX.Music.MusicInfo, fileName: string) => {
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
  const origName = path.basename(meta.filePath)
  if (origName) return origName
  const ext = meta.ext || path.extname(meta.filePath).slice(1) || 'mp3'
  const base = filterFileName(clipFileNameLength(formatMusicName(global.lx.appSetting['download.fileName'], musicInfo.name, musicInfo.singer)))
  return `${base || musicInfo.id || 'unknown'}.${ext}`
}

const isNameTaken = (syncPath: string, fileName: string) => {
  if (Object.values(manifest).includes(fileName)) return true
  return fs.existsSync(path.join(syncPath, fileName))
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
    manifest[id] = path.basename(sourcePath)
    return
  }
  if (!fs.existsSync(sourcePath)) return

  let fileName = buildFileName(musicInfo, meta)
  if (isNameTaken(syncPath, fileName)) {
    const ext = path.extname(fileName)
    const base = fileName.slice(0, -ext.length)
    let i = 1
    while (isNameTaken(syncPath, `${base} (${i})${ext}`)) i++
    fileName = `${base} (${i})${ext}`
  }
  await fs.promises.mkdir(syncPath, { recursive: true })
  await fs.promises.copyFile(sourcePath, path.join(syncPath, fileName))
  manifest[id] = fileName
}

const copyMusicInfos = (musicInfos: LX.Music.MusicInfo[]) => {
  if (!global.lx.appSetting['syncLocal.enable']) return
  const locals = musicInfos.filter(m => getLocalMeta(m) != null)
  if (!locals.length) return
  enqueue(async() => {
    for (const musicInfo of locals) await copyOne(musicInfo)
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
      for (const musicInfo of musicInfos) await copyOne(musicInfo)
    }
    flush()
  })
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
  global.lx.event_app.on('updated_config', (keys, setting) => {
    if (keys.includes('syncLocal.path') && setting['syncLocal.path'] && setting['syncLocal.path'] != currentPath) {
      const oldPath = currentPath
      currentPath = setting['syncLocal.path']
      migratePath(oldPath, currentPath)
    }
    if (keys.includes('syncLocal.enable') && setting['syncLocal.enable']) backfill()
  })

  backfill()
}
