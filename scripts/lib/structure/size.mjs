/**
 * R3 体积：已治理目录的源码文件不超过 400 行，每个函数起止不超过 100 行。
 */
import { astOf, functionName, functionNodes, governedSources, lineOf } from './facts.mjs'

export const FILE_MAX_LINES = 400
export const FUNCTION_MAX_LINES = 100

export function checkSize(ctx) {
  for (const dir of ctx.registry.governed) {
    for (const rel of governedSources(ctx.root, dir.path)) {
      const ast = astOf(ctx.root, rel)
      const lines = ast.text.split('\n').length
      if (lines > FILE_MAX_LINES) {
        ctx.error(`${rel}：${lines} 行，超过上限 ${FILE_MAX_LINES} 行（拆成多个模块）`)
      }
      for (const node of functionNodes(ast)) {
        const start = lineOf(ast, node.getStart())
        const end = lineOf(ast, node.getEnd())
        const length = end - start + 1
        if (length > FUNCTION_MAX_LINES) {
          ctx.error(
            `${rel}:${start}-${end}：函数 ${functionName(node)} ${length} 行，超过上限 ${FUNCTION_MAX_LINES} 行（拆开）`,
          )
        }
      }
    }
  }
}
