/** 热键相关的纯函数：录制组合键 → Electron accelerator，以及展示格式化（便于单测） */

export interface KeyCombo {
  ctrl: boolean
  alt: boolean
  shift: boolean
  key: string
}

const MODIFIER_KEYS = new Set(['Control', 'Alt', 'Shift', 'Meta', 'OS'])

export function isModifierOnlyKey(key: string): boolean {
  return MODIFIER_KEYS.has(key)
}

function normalizeMainKey(key: string): string | null {
  if (/^[a-z]$/i.test(key)) return key.toUpperCase()
  if (/^[0-9]$/.test(key)) return key
  if (/^F([1-9]|1[0-2])$/i.test(key)) return key.toUpperCase()
  if (key === ' ' || key === 'Spacebar' || key === 'Space') return 'Space'
  return null
}

/** 由一次按键事件生成 accelerator；缺少修饰键或主键不合法时返回 null */
export function acceleratorFromCombo(combo: KeyCombo): string | null {
  const main = normalizeMainKey(combo.key)
  if (!main) return null
  const mods: string[] = []
  if (combo.ctrl) mods.push('CommandOrControl')
  if (combo.alt) mods.push('Alt')
  if (combo.shift) mods.push('Shift')
  if (mods.length === 0) return null
  return [...mods, main].join('+')
}

const ALLOWED_MODIFIERS = new Set([
  'CommandOrControl',
  'CmdOrCtrl',
  'Control',
  'Ctrl',
  'Alt',
  'Shift',
  'Super',
])

/** 校验 accelerator 是否合法：至少一个修饰键 + 一个合法主键，修饰键不重复 */
export function isValidAccelerator(accelerator: string): boolean {
  const parts = accelerator.split('+')
  if (parts.length < 2) return false
  const main = parts[parts.length - 1]
  const mods = parts.slice(0, -1)
  if (normalizeMainKey(main) === null) return false
  if (!mods.every((m) => ALLOWED_MODIFIERS.has(m))) return false
  return new Set(mods).size === mods.length
}

/** 展示用格式：CommandOrControl+Alt+D → Ctrl+Alt+D */
export function formatAccelerator(accelerator: string): string {
  return accelerator
    .split('+')
    .map((part) => {
      if (part === 'CommandOrControl' || part === 'CmdOrCtrl' || part === 'Control' || part === 'Ctrl') {
        return 'Ctrl'
      }
      if (part === 'Super') return 'Win'
      return part
    })
    .join('+')
}
