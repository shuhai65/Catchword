import { describe, expect, it } from 'vitest'
import {
  acceleratorFromCombo,
  formatAccelerator,
  isModifierOnlyKey,
  isValidAccelerator,
} from '../../src/shared/hotkey'

describe('acceleratorFromCombo', () => {
  it('Ctrl+Alt+D → CommandOrControl+Alt+D', () => {
    expect(acceleratorFromCombo({ ctrl: true, alt: true, shift: false, key: 'd' })).toBe(
      'CommandOrControl+Alt+D',
    )
  })

  it('支持 F 键与空格', () => {
    expect(acceleratorFromCombo({ ctrl: true, alt: false, shift: true, key: 'F8' })).toBe(
      'CommandOrControl+Shift+F8',
    )
    expect(acceleratorFromCombo({ ctrl: true, alt: true, shift: false, key: ' ' })).toBe(
      'CommandOrControl+Alt+Space',
    )
  })

  it('没有修饰键返回 null', () => {
    expect(acceleratorFromCombo({ ctrl: false, alt: false, shift: false, key: 'd' })).toBeNull()
  })

  it('不支持的主键返回 null', () => {
    expect(acceleratorFromCombo({ ctrl: true, alt: false, shift: false, key: 'Enter' })).toBeNull()
  })
})

describe('isValidAccelerator', () => {
  it('接受常见组合', () => {
    expect(isValidAccelerator('CommandOrControl+Alt+D')).toBe(true)
    expect(isValidAccelerator('Ctrl+Shift+F8')).toBe(true)
    expect(isValidAccelerator('Alt+Space')).toBe(true)
  })

  it('拒绝缺少修饰键或主键', () => {
    expect(isValidAccelerator('D')).toBe(false)
    expect(isValidAccelerator('Ctrl+Alt')).toBe(false)
  })

  it('拒绝重复修饰键与非法键', () => {
    expect(isValidAccelerator('Alt+Alt+D')).toBe(false)
    expect(isValidAccelerator('Ctrl+Foo')).toBe(false)
  })
})

describe('formatAccelerator', () => {
  it('CommandOrControl → Ctrl，Super → Win', () => {
    expect(formatAccelerator('CommandOrControl+Alt+D')).toBe('Ctrl+Alt+D')
    expect(formatAccelerator('Super+E')).toBe('Win+E')
  })
})

describe('isModifierOnlyKey', () => {
  it('识别纯修饰键', () => {
    expect(isModifierOnlyKey('Control')).toBe(true)
    expect(isModifierOnlyKey('Alt')).toBe(true)
    expect(isModifierOnlyKey('a')).toBe(false)
  })
})
