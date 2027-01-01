import { describe, expect, it } from 'vitest'
import { formatMeaning } from '../../src/shared/meaning-format'

describe('formatMeaning（释义格式清洗）', () => {
  it('空输入返回空串', () => {
    expect(formatMeaning('')).toBe('')
    expect(formatMeaning('   ')).toBe('')
  })

  it('保留并规范化每个词性分组，领域标签补充义项并入上一组', () => {
    expect(formatMeaning('n. 激怒, 刺激, 挑拨\\n[医] 激发[作用]')).toBe('n. 激怒，刺激，挑拨，激发（作用）')
    expect(formatMeaning('vt. 加强, 增援, 补充\\nvi. 求援, 得到增援\\nn. 加固材料')).toBe(
      'vt. 加强，增援，补充；vi. 求援，得到增援；n. 加固材料',
    )
    expect(formatMeaning('vi. 获胜, 流行, 盛行\\n[医] 流行, 盛行')).toBe('vi. 获胜，流行，盛行')
    expect(formatMeaning('拿掉, 取消, 脱下, 领走, 减去, 复制, 起飞, 离开, 岔开\\n[经] 取消')).toBe(
      '拿掉，取消，脱下，领走，减去，复制，起飞，离开，岔开',
    )
  })

  it('词性缩写规范化（a. → adj.，ad. → adv.）并保留无词性行', () => {
    expect(formatMeaning('a. 杂色的, 破旧的\\nad. 很好地, 完全')).toBe('adj. 杂色的，破旧的；adv. 很好地，完全')
    expect(
      formatMeaning('n. 发射, 注射\\nvt. 装弹\\na. 杂色的\\nshoot的过去式和过去分词'),
    ).toBe('n. 发射，注射；vt. 装弹；adj. 杂色的；shoot 的过去式和过去分词')
  })

  it('并列词性（vt.,vi. / adj.& n.）统一为 "vt. & vi." 形式', () => {
    expect(formatMeaning('vt.,vi. 装弹药(于)；供弹药(给)')).toBe('vt. & vi. 装弹药（于）；供弹药（给）')
    expect(formatMeaning('adj.& n.[生](染色体)近端着丝(的)')).toBe('adj. & n. （染色体）近端着丝（的）')
  })

  it('真实换行、半角分号、括号空格与中英混排都能规范化', () => {
    expect(formatMeaning('int. 你好\nn. 问候')).toBe('int. 你好；n. 问候')
    expect(formatMeaning('vt. 加剧; 恶化\n[网络] 激怒')).toBe('vt. 加剧，恶化，激怒')
    expect(formatMeaning('n. 挑衅( provocation的复数形式 ); 激怒; 刺激; 愤怒的原因')).toBe(
      'n. 挑衅（provocation 的复数形式），激怒，刺激，愤怒的原因',
    )
    expect(formatMeaning('加强；增援')).toBe('加强；增援')
  })

  it('清洗结果幂等（重复清洗不变）', () => {
    for (const raw of [
      'n. 激怒, 刺激, 挑拨\\n[医] 激发[作用]',
      'vt. 加强, 增援, 补充\\nvi. 求援, 得到增援\\nn. 加固材料',
      'n. 发射, 注射\\nvt. 装弹\\na. 杂色的\\nshoot的过去式和过去分词',
      '起飞；脱下；离开',
      'vt. 加剧; 恶化\\n[网络] 激怒',
    ]) {
      const once = formatMeaning(raw)
      expect(formatMeaning(once)).toBe(once)
    }
  })

  it('超长释义按义项边界截断并加省略号', () => {
    const long = formatMeaning(
      'n. 发射, 炮弹, 射击, 射手, 投篮, 射门, 子弹, 射程, 拍摄, 注射\\nvt. 装弹, 使成颗粒状\\na. 杂色的, 交织着的, 渗透的, 点焊的, 破旧的, 补充, 增援, 求援, 得到增援\\nshoot的过去式和过去分词',
    )
    expect(long.length).toBeLessThanOrEqual(80)
    expect(long.endsWith('…')).toBe(true)
    expect(long.startsWith('n. 发射，炮弹')).toBe(true)
    expect(formatMeaning('x'.repeat(120)).length).toBeLessThanOrEqual(80)
  })

  it('只有词性前缀等无效内容时回退到原文', () => {
    expect(formatMeaning('n.')).toBe('n.')
  })
})
