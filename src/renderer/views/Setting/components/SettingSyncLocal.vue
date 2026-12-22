<template lang="pug">
dt#sync_local {{ $t('setting__sync_local') }}
dd
  .gap-top
    base-checkbox(id="setting_sync_local_enable" :model-value="appSetting['syncLocal.enable']" :label="$t('setting__sync_local_enable')" @update:model-value="updateSetting({'syncLocal.enable': $event})")
dd(:aria-label="$t('setting__sync_local_path_title')")
  h3#sync_local_path {{ $t('setting__sync_local_path') }}
  div
    .p
      | {{ $t('setting__sync_local_path_label') }}
      span.auto-hidden.hover(:aria-label="$t('setting__sync_local_path_open_label')" @click="openDirInExplorer(appSetting['syncLocal.path'])") {{ appSetting['syncLocal.path'] }}
    .p
      span(:aria-label="$t('setting__sync_local_tip')") {{ $t('setting__sync_local_tip') }}
    .p
      base-btn.btn(min @click="handleChangePath") {{ $t('setting__sync_local_path_change_btn') }}
      base-btn.btn(min style="margin-left:10px" @click="handleResetPath") {{ $t('setting__sync_local_path_reset_btn') }}
      base-btn.btn(min style="margin-left:10px" @click="showClean = true") {{ $t('setting__sync_local_clean_title') }}
setting-sync-local-clean-modal(:show="showClean" @close="showClean = false")
</template>

<script>
import { ref } from '@common/utils/vueTools'
import { showSelectDialog, openDirInExplorer } from '@renderer/utils/ipc'
import { useI18n } from '@renderer/plugins/i18n'
import { appSetting, updateSetting } from '@renderer/store/setting'
import defaultSetting from '@common/defaultSetting'
import SettingSyncLocalCleanModal from './SettingSyncLocalCleanModal.vue'

export default {
  name: 'SettingSyncLocal',
  components: { SettingSyncLocalCleanModal },
  setup() {
    const t = useI18n()
    const showClean = ref(false)

    const handleChangePath = () => {
      void showSelectDialog({
        title: t('setting__sync_local_select_path'),
        defaultPath: appSetting['syncLocal.path'],
        properties: ['openDirectory'],
      }).then(result => {
        if (result.canceled) return
        updateSetting({ 'syncLocal.path': result.filePaths[0] })
      })
    }

    const handleResetPath = () => {
      updateSetting({ 'syncLocal.path': defaultSetting['syncLocal.path'] })
    }

    return {
      appSetting,
      updateSetting,
      openDirInExplorer,
      handleChangePath,
      handleResetPath,
      showClean,
    }
  },
}
</script>
