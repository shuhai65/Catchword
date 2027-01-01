import { writeFileSync } from 'node:fs'
import { dialog } from 'electron'
import { buildAnkiTxt, buildNotesCsv, exportFilename } from '../../shared/export-format'
import type { ExportFormat } from '../../shared/types'
import { listNotesForExport } from './note-service'
import { listWordsForExport } from './word-service'
import { log } from './logger'

/**
 * 导出数据：弹系统保存对话框 → 生成内容写入文件（笔记 CSV / 生词 Anki txt）
 * 返回保存路径；用户取消返回 null
 */
export async function exportData(format: ExportFormat): Promise<{ path: string | null }> {
  const isCsv = format === 'csv'
  const result = await dialog.showSaveDialog({
    title: isCsv ? '导出笔记 CSV' : '导出单词 Anki 卡片',
    defaultPath: exportFilename(format),
    filters: isCsv
      ? [{ name: 'CSV 文件', extensions: ['csv'] }]
      : [{ name: '文本文件', extensions: ['txt'] }],
  })
  if (result.canceled || !result.filePath) return { path: null }

  const content = isCsv ? buildNotesCsv(listNotesForExport()) : buildAnkiTxt(listWordsForExport())
  writeFileSync(result.filePath, content, 'utf8')
  log.info('exported data', { format, chars: content.length })
  return { path: result.filePath }
}
