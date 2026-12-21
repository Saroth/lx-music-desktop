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
      base-btn.btn(min @click="handleChangePath") {{ $t('setting__sync_local_path_change_btn') }}
      base-btn.btn(min style="margin-left:10px" @click="handleResetPath") {{ $t('setting__sync_local_path_reset_btn') }}
</template>

<script>
import { showSelectDialog, openDirInExplorer } from '@renderer/utils/ipc'
import { useI18n } from '@renderer/plugins/i18n'
import { appSetting, updateSetting } from '@renderer/store/setting'
import defaultSetting from '@common/defaultSetting'

export default {
  name: 'SettingSyncLocal',
  setup() {
    const t = useI18n()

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
    }
  },
}
</script>
