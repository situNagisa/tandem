/**
 * R2 兜底写法（不静默）：已治理目录的源码里，`??` / `||` 不拿第一个元素兜底、
 * 不用非空字面量兜底（同一行或上一行的注释里有产品规格编号的除外）、catch 后不直接返回字面量。
 */
import ts from 'typescript'
import { idsIn } from '../product.mjs'
import { astOf, commentsOf, governedSources, lineOf } from './facts.mjs'

const HINT_LIST = '查不到就报错，写明查的是什么、键是什么、去哪里补'
const HINT_LITERAL = '写明的默认值要在规格里有编号，并在这一行或上一行的注释里写出编号'

const unwrap = (node) => {
  let current = node
  while (
    current &&
    (ts.isParenthesizedExpression(current) ||
      ts.isNonNullExpression(current) ||
      ts.isAsExpression(current) ||
      ts.isTypeAssertionExpression(current) ||
      ts.isSatisfiesExpression(current))
  ) {
    current = current.expression
  }
  return current
}

const snippet = (node) => {
  const text = node.getText().replace(/\s+/g, ' ')
  return text.length > 60 ? `${text.slice(0, 60)}…` : text
}

/** 右操作数是「下标为 0 的元素访问」，含 `xs[0]?.id`、`list()[0]` 这类可选链与调用包裹。 */
function hasZeroIndex(node) {
  let current = unwrap(node)
  while (current) {
    if (
      ts.isElementAccessExpression(current) &&
      ts.isNumericLiteral(current.argumentExpression) &&
      Number(current.argumentExpression.text) === 0
    ) {
      return true
    }
    if (
      ts.isPropertyAccessExpression(current) ||
      ts.isElementAccessExpression(current) ||
      ts.isCallExpression(current)
    ) {
      current = unwrap(current.expression)
      continue
    }
    return false
  }
  return false
}

/** 非 0 数字、非空字符串（含无插值模板串）或 true → 返回字面量原文，否则 null。 */
function nonEmptyLiteral(node) {
  const current = unwrap(node)
  if (!current) return null
  if (ts.isNumericLiteral(current)) return Number(current.text) === 0 ? null : current.getText()
  if (
    ts.isPrefixUnaryExpression(current) &&
    (current.operator === ts.SyntaxKind.MinusToken || current.operator === ts.SyntaxKind.PlusToken) &&
    ts.isNumericLiteral(current.operand)
  ) {
    return Number(`${current.operator === ts.SyntaxKind.MinusToken ? '-' : ''}${current.operand.text}`) === 0
      ? null
      : current.getText()
  }
  if ((ts.isStringLiteral(current) || ts.isNoSubstitutionTemplateLiteral(current)) && current.text !== '') {
    return current.getText()
  }
  if (current.kind === ts.SyntaxKind.TrueKeyword) return 'true'
  return null
}

/** catch 块为空，或第一条语句就是 return 一个字面量 / [] / {} / undefined / null / 不带值。 */
function returnsLiteral(block) {
  const statements = block.statements ?? []
  if (statements.length === 0) return '空 catch'
  const first = statements[0]
  if (!ts.isReturnStatement(first)) return null
  const expression = first.expression && unwrap(first.expression)
  if (!expression) return 'return'
  if (ts.isArrayLiteralExpression(expression) && expression.elements.length === 0) return 'return []'
  if (ts.isObjectLiteralExpression(expression) && expression.properties.length === 0) return 'return {}'
  if (expression.kind === ts.SyntaxKind.NullKeyword) return 'return null'
  if (ts.isIdentifier(expression) && expression.text === 'undefined') return 'return undefined'
  if (
    ts.isNumericLiteral(expression) ||
    ts.isStringLiteral(expression) ||
    ts.isNoSubstitutionTemplateLiteral(expression) ||
    ts.isBigIntLiteral(expression) ||
    expression.kind === ts.SyntaxKind.TrueKeyword ||
    expression.kind === ts.SyntaxKind.FalseKeyword
  ) {
    return `return ${snippet(expression)}`
  }
  return null
}

/**
 * 找同一行或上一行的注释里的编号：有产品里存在的编号就豁免；
 * 只写了产品里不存在的编号时，报的也是「编号不存在」。
 */
function exemption(anchorLine, comments, ctx) {
  const found = new Set()
  for (const comment of comments) {
    if (comment.endLine !== anchorLine && comment.endLine !== anchorLine - 1) continue
    for (const id of idsIn(comment.text)) found.add(id)
  }
  if (found.size === 0) return { exempt: false, missing: [] }
  const known = [...found].filter((id) => ctx.ids.has(id))
  if (known.length > 0) return { exempt: true, missing: [] }
  const missing = [...found].filter((id) => ctx.domains.has(id.split('-')[0]))
  return { exempt: false, missing }
}

export function checkFallback(ctx) {
  for (const dir of ctx.registry.governed) {
    for (const rel of governedSources(ctx.root, dir.path)) {
      const ast = astOf(ctx.root, rel)
      const comments = commentsOf(ast)
      const report = (anchorLine, message) => {
        const { exempt, missing } = exemption(anchorLine, comments, ctx)
        if (exempt) return
        if (missing.length > 0) {
          ctx.error(
            `${rel}:${anchorLine}：注释里的编号 ${missing.join('、')} 在 product/ 中不存在（兜底默认值要在功能规格里登记编号，形如 MODEL-3）`,
          )
          return
        }
        ctx.error(`${rel}:${anchorLine}：${message}`)
      }
      const visit = (node) => {
        if (ts.isBinaryExpression(node)) {
          const kind = node.operatorToken.kind
          if (kind === ts.SyntaxKind.QuestionQuestionToken || kind === ts.SyntaxKind.BarBarToken) {
            const operator = node.operatorToken.getText()
            const line = lineOf(ast, node.getStart())
            if (hasZeroIndex(node.right)) {
              ctx.error(`${rel}:${line}：用列表第一个元素当兜底（${snippet(node.left)} ${operator} ${snippet(node.right)}）：${HINT_LIST}`)
            } else {
              const literal = nonEmptyLiteral(node.right)
              if (literal) report(line, `非空字面量兜底（${snippet(node.left)} ${operator} ${literal}）：${HINT_LITERAL}`)
            }
          }
        } else if (ts.isParameter(node) && node.initializer) {
          const literal = nonEmptyLiteral(node.initializer)
          if (literal) {
            report(lineOf(ast, node.initializer.getStart()), `参数默认值是非空字面量（${node.name.getText()} = ${literal}）：${HINT_LITERAL}`)
          }
        } else if (ts.isBindingElement(node) && node.initializer) {
          const literal = nonEmptyLiteral(node.initializer)
          if (literal) {
            report(lineOf(ast, node.initializer.getStart()), `解构默认值是非空字面量（${node.name.getText()} = ${literal}）：${HINT_LITERAL}`)
          }
        } else if (ts.isCatchClause(node) && node.block) {
          const kind = returnsLiteral(node.block)
          if (kind) {
            ctx.error(`${rel}:${lineOf(ast, node.getStart())}：catch 捕获后直接返回字面量（${kind}）：错误要抛出或记录，${HINT_LIST}`)
          }
        }
        ts.forEachChild(node, visit)
      }
      visit(ast)
    }
  }
}
