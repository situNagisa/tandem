/**
 * 结构检查共用的源码事实：文件枚举、按 typescript 包解析 AST、注释、import 与函数节点。
 * 所有「代码里长什么样」的判断都基于 AST 或扫描器的 token，不靠正则猜代码结构。
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import ts from 'typescript'

const textCache = new Map()
const astCache = new Map()

export function readText(file) {
  if (!textCache.has(file)) {
    let text = ''
    try {
      text = readFileSync(file, 'utf8')
    } catch {}
    textCache.set(file, text)
  }
  return textCache.get(file)
}

export function relPath(root, file) {
  return path.relative(root, file).split(path.sep).join('/')
}

/** 递归列出文件（仓库相对路径）；跳过 node_modules、dist 与点目录。 */
function walkRel(root, relDir, accept) {
  const out = []
  const visit = (rel) => {
    const abs = path.join(root, rel)
    for (const entry of readdirSync(abs, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name.startsWith('.')) continue
      const child = `${rel}/${entry.name}`
      if (entry.isDirectory()) visit(child)
      else if (accept(entry.name)) out.push(child)
    }
  }
  if (existsSync(path.join(root, relDir))) visit(relDir)
  return out.sort()
}

export function packageDirs(root) {
  const base = path.join(root, 'packages')
  if (!existsSync(base)) return []
  return readdirSync(base, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
    .map((entry) => `packages/${entry.name}`)
    .filter((rel) => existsSync(path.join(root, rel, 'src')))
    .sort()
}

const isTsSource = (name) => /\.(?:ts|tsx)$/.test(name)
const isScriptSource = (name) => /\.(?:ts|tsx|mjs|cjs|js)$/.test(name)

/** 测试文件：*.test.* 或 packages/<包>/test/ 下的文件。 */
export function isTestSource(rel) {
  return /\.test\.(?:ts|tsx|js|mjs|cjs)$/.test(rel) || /^packages\/[^/]+\/test\//.test(rel)
}

/** 已治理目录的 .ts/.tsx；默认不含测试与 *.generated.ts（措辞规则检查全部注释）。 */
export function governedSources(root, dirPath, { tests = false, generated = false } = {}) {
  return walkRel(
    root,
    dirPath,
    (name) =>
      isTsSource(name) && (tests || !name.includes('.test.')) && (generated || !name.endsWith('.generated.ts')),
  )
}

/** packages/<包>/src 的源码；默认不含测试与 *.generated.ts。 */
export function packageSources(root, { tests = false } = {}) {
  const out = []
  for (const dir of packageDirs(root)) {
    out.push(...walkRel(root, `${dir}/src`, (name) => isTsSource(name) && !name.endsWith('.generated.ts') && (tests || !name.includes('.test.'))))
  }
  return out
}

/** 目录外的非测试源码：packages/<包>/src、scripts、e2e。 */
export function outsideSources(root) {
  const out = packageSources(root)
  for (const dir of ['scripts', 'e2e']) {
    out.push(...walkRel(root, dir, (name) => isScriptSource(name) && !name.includes('.test.')))
  }
  return out.sort()
}

/** docs 列出的 .md（目录递归、文件按本身），排除 docsExclude 的路径前缀。 */
export function markdownFiles(root, docs, exclude) {
  const out = new Set()
  for (const rel of docs) {
    const abs = path.join(root, rel)
    if (!existsSync(abs)) continue
    if (statSync(abs).isDirectory()) {
      for (const file of walkRel(root, rel, (name) => name.endsWith('.md'))) out.add(file)
    } else if (rel.endsWith('.md')) {
      out.add(rel)
    }
  }
  return [...out]
    .filter((rel) => !exclude.some((prefix) => rel === prefix || rel.startsWith(`${prefix}/`)))
    .sort()
}

/** 按扩展名决定脚本种类；.mjs/.js 按 JavaScript 解析。 */
function scriptKind(rel) {
  if (rel.endsWith('.tsx')) return ts.ScriptKind.TSX
  if (rel.endsWith('.ts')) return ts.ScriptKind.TS
  return ts.ScriptKind.JS
}

export function astOf(root, rel) {
  const key = path.join(root, rel)
  if (!astCache.has(key)) {
    astCache.set(
      key,
      ts.createSourceFile(rel, readText(key), ts.ScriptTarget.Latest, true, scriptKind(rel)),
    )
  }
  return astCache.get(key)
}

export function lineOf(ast, position) {
  return ast.getLineAndCharacterOfPosition(position).line + 1
}

/** 文件里的注释（扫描器 token）：原文与起止行。 */
export function commentsOf(ast) {
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, false, ast.languageVariant, ast.text)
  const out = []
  for (let token = scanner.scan(); token !== ts.SyntaxKind.EndOfFileToken; token = scanner.scan()) {
    if (token !== ts.SyntaxKind.SingleLineCommentTrivia && token !== ts.SyntaxKind.MultiLineCommentTrivia) continue
    const start = scanner.getTokenPos()
    const end = scanner.getTextPos()
    out.push({
      text: ast.text.slice(start, end),
      startLine: lineOf(ast, start),
      endLine: lineOf(ast, Math.max(start, end - 1)),
    })
  }
  return out
}

/** 静态 import、export … from、动态 import() 与 import = require() 的模块名与行号。 */
export function importsOf(ast) {
  const out = []
  const add = (literal, dynamic) => {
    if (!literal || !ts.isStringLiteralLike(literal)) return
    out.push({ specifier: literal.text, line: lineOf(ast, literal.getStart()), dynamic })
  }
  const visit = (node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      add(node.moduleSpecifier, false)
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      add(node.moduleReference.expression, true)
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      add(node.arguments[0], true)
    }
    ts.forEachChild(node, visit)
  }
  visit(ast)
  return out
}

/** 函数（声明、表达式、箭头、方法、构造器）节点，用于函数长度。 */
export function functionNodes(ast) {
  const out = []
  const visit = (node) => {
    if (
      ts.isFunctionDeclaration(node) ||
      ts.isFunctionExpression(node) ||
      ts.isArrowFunction(node) ||
      ts.isMethodDeclaration(node) ||
      ts.isGetAccessorDeclaration(node) ||
      ts.isSetAccessorDeclaration(node) ||
      ts.isConstructorDeclaration(node)
    ) {
      out.push(node)
    }
    ts.forEachChild(node, visit)
  }
  visit(ast)
  return out
}

/** 函数名：声明与方法用 name，箭头与表达式取其所在变量/属性名，构造器写 constructor。 */
export function functionName(node) {
  if (ts.isConstructorDeclaration(node)) return 'constructor'
  if (node.name && ts.isIdentifier(node.name)) return node.name.text
  const parent = node.parent
  if (parent && ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name)) return parent.name.text
  if (parent && ts.isPropertyAssignment(parent)) return parent.name.getText()
  return '（匿名函数）'
}
