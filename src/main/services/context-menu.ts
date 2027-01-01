import { app, Menu } from 'electron'
import type { MenuItemConstructorOptions } from 'electron'

/**
 * 给所有窗口的输入框/可选文本加上右键菜单（剪切 / 复制 / 粘贴 / 全选）。
 * Electron 默认不提供原生右键菜单，这里统一注册。
 */
export function registerContextMenu(): void {
  app.on('web-contents-created', (_event, contents) => {
    contents.on('context-menu', (_menuEvent, params) => {
      const template: MenuItemConstructorOptions[] = []

      if (params.isEditable) {
        template.push(
          { label: '剪切', role: 'cut', enabled: params.editFlags.canCut },
          { label: '复制', role: 'copy', enabled: params.editFlags.canCopy },
          { label: '粘贴', role: 'paste', enabled: params.editFlags.canPaste },
          { type: 'separator' },
          { label: '全选', role: 'selectAll', enabled: params.editFlags.canSelectAll },
        )
      } else if (params.selectionText.trim() !== '') {
        template.push({ label: '复制', role: 'copy', enabled: params.editFlags.canCopy })
      }

      if (template.length === 0) return
      Menu.buildFromTemplate(template).popup()
    })
  })
}
