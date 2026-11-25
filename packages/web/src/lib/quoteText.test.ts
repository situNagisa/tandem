import { describe, expect, test } from 'vitest'
import { buildQuoteInsertion, quoteMarkdown } from './quoteText'

describe('quoteMarkdown', () => {
  test('每行加引用前缀，空行保留为引用内的段落分隔', () => {
    expect(quoteMarkdown('第一段\n第二行\n\n第二段')).toBe(
      '> 第一段\n> 第二行\n>\n> 第二段',
    )
  })

  test('统一换行、去掉行尾空白与末尾空行', () => {
    expect(quoteMarkdown('引用我  \r\n下一行\n\n')).toBe('> 引用我\n> 下一行')
  })

  test('只有空白时返回空串', () => {
    expect(quoteMarkdown('  \n\t\n')).toBe('')
  })
})

describe('buildQuoteInsertion', () => {
  test('空输入框：引用块后留空行，光标在空行上', () => {
    const { insert, caret } = buildQuoteInsertion('', 0, 0, '引用的词')
    expect(insert).toBe('> 引用的词\n\n')
    expect(caret).toBe('> 引用的词\n'.length)
  })

  test('光标在已有内容之后：中间留一个空行', () => {
    const doc = '已有内容'
    const { insert } = buildQuoteInsertion(doc, doc.length, doc.length, '引用')
    expect(insert).toBe('\n\n> 引用\n\n')
  })

  test('已有内容以单个换行结尾时不重复加空行', () => {
    const doc = '已有内容\n'
    expect(buildQuoteInsertion(doc, doc.length, doc.length, '引用').insert).toBe(
      '\n> 引用\n\n',
    )
  })

  test('替换输入框里的选区', () => {
    const doc = '保留一 选中 保留二'
    const start = doc.indexOf('选中')
    const { insert } = buildQuoteInsertion(doc, start, start + 2, '引用')
    expect(doc.slice(0, start) + insert + doc.slice(start + 2)).toBe(
      '保留一 \n\n> 引用\n\n 保留二',
    )
  })
})
