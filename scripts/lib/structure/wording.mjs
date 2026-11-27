/**
 * R1 措辞（只写现状）：docs 列出的 .md（docsExclude 除外）与已治理目录里的注释，
 * 不出现「不再」「原来的」「已删除」这类记录改动的词。
 */
import { existsSync } from 'node:fs'
import path from 'node:path'
import { astOf, commentsOf, governedSources, markdownFiles, readText } from './facts.mjs'

const WORDS = ['不再', '取代原来', '原来的', '原先', '此前', '曾经', '已删除', '已移除', '已废弃']
const HINT = '只写现在是什么；改掉的做法写进提交信息'

function hits(text) {
  return WORDS.filter((word) => text.includes(word))
}

export function checkWording(ctx) {
  for (const entry of ctx.registry.docs) {
    if (!existsSync(path.join(ctx.root, entry))) ctx.note(`docs 登记的路径不存在：${entry}`)
  }
  for (const rel of markdownFiles(ctx.root, ctx.registry.docs, ctx.registry.docsExclude)) {
    readText(path.join(ctx.root, rel))
      .split('\n')
      .forEach((line, index) => {
        for (const word of hits(line)) ctx.error(`${rel}:${index + 1}：出现了「${word}」：${HINT}`)
      })
  }
  for (const dir of ctx.registry.governed) {
    for (const rel of governedSources(ctx.root, dir.path, { tests: true, generated: true })) {
      for (const comment of commentsOf(astOf(ctx.root, rel))) {
        for (const word of hits(comment.text)) {
          ctx.error(`${rel}:${comment.startLine}：注释里出现了「${word}」：${HINT}`)
        }
      }
    }
  }
}
