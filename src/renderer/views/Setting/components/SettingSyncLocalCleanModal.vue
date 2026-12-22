<template lang="pug">
material-modal(:show="show" teleport="#view" bg-close height="70%" @close="emit('close')")
  main(:class="$style.main")
    h3(:class="$style.title") {{ $t('setting__sync_local_clean_title') }}
    div.scroll(:class="$style.list")
      template(v-if="list.length")
        div(v-for="name in list" :key="name" :class="$style.row")
          span(:class="$style.name" :aria-label="name" @click="handlePlay(name)") {{ name }}
          base-btn.btn(min @click="handleFavorite(name)") {{ $t('setting__sync_local_clean_favorite') }}
          base-btn.btn(min @click="handleDelete(name)") {{ $t('setting__sync_local_clean_delete') }}
      p(v-else :class="$style.empty") {{ $t('setting__sync_local_clean_empty') }}
    div(:class="$style.footer")
      base-btn.btn(min @click="emit('close')") {{ $t('cancel') }}
</template>

<script>
import { ref, watch } from '@common/utils/vueTools'
import { rendererInvoke } from '@common/rendererIpc'
import { WIN_MAIN_RENDERER_EVENT_NAME } from '@common/ipcNames'
import { LIST_IDS } from '@common/constants'
import { joinPath } from '@common/utils/nodejs'
import { appSetting } from '@renderer/store/setting'
import { setTempList, addListMusics } from '@renderer/store/list/action'
import { playList } from '@renderer/core/player'
import { dialog } from '@renderer/plugins/Dialog'
import { useI18n } from '@renderer/plugins/i18n'

export default {
  name: 'SettingSyncLocalCleanModal',
  props: {
    show: { type: Boolean, default: false },
  },
  emits: ['close'],
  setup(props, { emit }) {
    const t = useI18n()
    const list = ref([])

    const load = async() => {
      list.value = await rendererInvoke(WIN_MAIN_RENDERER_EVENT_NAME.sync_local_orphan_files).catch(() => [])
    }

    watch(() => props.show, (show) => {
      if (show) void load()
    })

    const createInfos = async(name) => {
      return window.lx.worker.main.createLocalMusicInfos([joinPath(appSetting['syncLocal.path'], name)])
    }

    const handlePlay = async(name) => {
      const infos = await createInfos(name).catch(() => [])
      if (!infos?.length) return
      await setTempList('sync_local_orphan', infos)
      playList(LIST_IDS.TEMP, 0)
      emit('close')
    }

    const handleFavorite = async(name) => {
      const infos = await createInfos(name).catch(() => [])
      if (!infos?.length) return
      await addListMusics(LIST_IDS.LOVE, infos)
      await load()
    }

    const handleDelete = async(name) => {
      if (!await dialog.confirm(t('setting__sync_local_clean_delete_confirm'))) return
      await rendererInvoke(WIN_MAIN_RENDERER_EVENT_NAME.sync_local_remove_file, { fileName: name }).catch(() => false)
      await load()
    }

    return {
      list,
      emit,
      handlePlay,
      handleFavorite,
      handleDelete,
    }
  },
}
</script>

<style lang="less" module>
.main {
  display: flex;
  flex-direction: column;
  height: 100%;
  padding: 16px;
  box-sizing: border-box;
}
.title {
  font-size: 16px;
  font-weight: bold;
  margin-bottom: 10px;
}
.list {
  flex: 1;
  overflow-y: auto;
}
.row {
  display: flex;
  align-items: center;
  padding: 8px 0;
  border-bottom: 1px solid rgba(128, 128, 128, 0.2);
}
.name {
  flex: 1;
  font-size: 13px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  margin-right: 8px;
  cursor: pointer;
}
.empty {
  text-align: center;
  padding: 30px 0;
  font-size: 13px;
  opacity: 0.6;
}
.footer {
  padding-top: 12px;
  text-align: center;
}
</style>
