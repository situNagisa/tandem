/**
 * 窗口与跳转（CONV-28…33）用的种子：行高与 DOM 重量接近真实会话。
 *
 * `varied`：30 轮、188 条消息，全部在首屏快照里；`varied-huge`：300 轮，早期的轮不在首屏快照里。
 * 内容全部确定（不用随机数），每一轮的用户消息 id 是 `v<轮号>u`，后面的助手/结果消息是
 * `v<轮号>a1` `v<轮号>r1` … `v<轮号>a`。第 13–29 轮是重轮，其余是轻轮：
 * - 重：3 次工具调用（各带结果，1200–1400 行输出）、思考块、长回答（四个 140–200 行、
 *   带语言标注的代码块 + 10 行表格 + 嵌套列表）；
 * - 轻：1 次工具调用（20 行输出）、一个短回答（40 行代码块）。
 * 行高：短行 55–75px，回答行 1200–2000px；工具输出展开后是上千行文本。
 * 重轮集中在后半段，是为了让从末尾跳转时「目标上方 60 行」覆盖到它们。
 */

const IMAGE_MEDIA_TYPE = 'image/svg+xml'

/** 800×400 的确定性图片，按 max-h-64（256px）缩放后约 512×256。 */
function imageBlock(n) {
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="400">` +
    `<rect width="800" height="400" fill="#dbeafe"/>` +
    `<rect x="8" y="8" width="784" height="384" fill="none" stroke="#1d4ed8" stroke-width="6"/>` +
    `<text x="400" y="220" font-family="sans-serif" font-size="72" fill="#1e3a8a" text-anchor="middle">截图 ${n}</text>` +
    `</svg>`
  return { type: 'image', mediaType: IMAGE_MEDIA_TYPE, dataBase64: Buffer.from(svg, 'utf8').toString('base64') }
}

/** TypeScript 代码行：类型、字符串、模板、比较、数组，走高亮。 */
function tsLines(n, count) {
  const out = []
  for (let i = 1; i <= count; i++) {
    switch (i % 7) {
      case 0:
        out.push(`export function feature${n}Step${i}(input: StepInput): StepResult {`)
        break
      case 1:
        out.push(`  const value = detect(input, '标签-${i}-${n}', { strict: true, retries: 3, cache: 'turn-${n}' })`)
        break
      case 2:
        out.push(`  if (value == null || !Array.isArray(value.items) || value.items.length === 0) return { ok: false, reason: 'missing', code: ${i} }`)
        break
      case 3:
        out.push(`  const total = value.items.reduce((sum, item) => sum + item.weight * ${i}, ${n})`)
        break
      case 4:
        out.push(`  return { ok: true, total, label: \`第 ${i} 项\`, meta: { turn: ${n}, step: ${i}, flags: ['a', 'b'] } }`)
        break
      case 5:
        out.push(`}`)
        break
      default:
        out.push(``)
    }
  }
  return out
}

/** Bash 代码行。 */
function shLines(n, count) {
  const out = []
  for (let i = 1; i <= count; i++) {
    switch (i % 5) {
      case 0:
        out.push(`#!/usr/bin/env bash`)
        break
      case 1:
        out.push(`set -euo pipefail`)
        break
      case 2:
        out.push(`step_${i}: npm run build --workspace @tandem/web`)
        break
      case 3:
        out.push(`echo "第 ${i} 行：构建通过（${n}）"`)
        break
      default:
        out.push(`[ -f packages/web/dist/index.html ] && echo 'ok: ${i}'`)
    }
  }
  return out
}

function fence(lang, lines) {
  return ['```' + lang, ...lines, '```'].join('\n')
}

function table(n, count) {
  return [
    '| 序号 | 模块 | 状态 | 说明 | 路径 |',
    '| --- | --- | --- | --- | --- |',
    ...Array.from(
      { length: count },
      (_, i) => `| ${i + 1} | 模块-${n}-${i + 1} | 进行中 | 第 ${n} 轮第 ${i + 1} 项说明 | \`src/feature-${n}/part-${i + 1}.ts\` |`,
    ),
  ].join('\n')
}

function nestedList(n, count) {
  const out = []
  for (let i = 1; i <= count; i++) {
    out.push(`${i}. 第 ${n} 轮的要点 ${i}：\`turnId\` 与 \`messageId\` 保持一致`)
    out.push(`   - 子项 ${i}.1：\`scrollTop\` 只由滚动控制写`)
    out.push(`   - 子项 ${i}.2：\`data-turn-id="${'v' + n + 'u'}"\` 是这一轮的开头`)
  }
  return out.join('\n')
}

function paragraphs(n, count) {
  return Array.from(
    { length: count },
    (_, i) =>
      `第 ${n} 轮第 ${i + 1} 段：这段说明里穿插行内代码 \`renderWindow\`、\`targetTop\` 与 \`overflow-anchor\`，` +
      `用来让真实排版多出几行、并让高亮的代码块之外也有足够的文本节点。`,
  ).join('\n\n')
}

/** 工具输出：重轮 1200–1400 行、轻轮 20 行的测试日志。 */
function toolOutput(n, tag, count) {
  return Array.from({ length: count }, (_, i) =>
    i % 9 === 8 ? `FAIL ${n}-${i + 1} ${5 + (i % 40)}ms` : `PASS ${n}-${i + 1} ${3 + (i % 30)}ms`,
  ).join('\n')
}

function thinking(n, tag) {
  return (
    `第 ${n} 轮（${tag}）先梳理约束：窗口只挂载连续的一段消息，跳转按目标元素定位；` +
    `上方内容的真实高度要在到位前算准，否则落点会偏；工具输出与代码块都很重，逐帧写入要避免整屏重排。`
  )
}

export function jumpSessions({ message, mk }) {
  const searchPhrase = '跳转定位短语'
  const turnMessages = (n) => {
    const kind = n >= 13 && n <= 29 ? 'heavy' : 'light'
    const toolCount = kind === 'heavy' ? 3 : 1
    const userText = `第 ${n} 轮：按上一轮的结论继续，先跑构建再总结。`
    const userExtra = {}
    if (n === 5) {
      userExtra.content = [imageBlock(n), { type: 'text', text: `${userText}（附构建截图）` }]
    } else if (n === 12) {
      const lines = Array.from(
        { length: 20 },
        (_, i) => `第 ${n} 轮的说明 ${i + 1}/20：这一行是用户消息里的长文本，用来占出很高的行。`,
      ).join('\n')
      userExtra.content = [{ type: 'text', text: `${userText}\n${lines}` }]
    }
    const out = [message(`v${n}u`, 'user', userText, userExtra)]

    const tools = [
      { name: 'Bash', input: { command: `npm test -- --run feature-${n}` } },
      { name: 'Read', input: { file_path: `src/feature-${n}/part-1.ts` } },
      { name: 'Grep', input: { pattern: `feature${n}Step`, path: `src/feature-${n}` } },
    ]
    for (let t = 1; t <= toolCount; t++) {
      const tool = tools[t - 1]
      const toolUseId = `tu-v${n}-${t}`
      const content = [
        ...(t === 1 || kind === 'heavy'
          ? [{ type: 'thinking', text: thinking(n, `${kind}-${t}`) }]
          : []),
        {
          type: 'text',
          text: [
            `第 ${n} 轮第 ${t} 步：先确认 \`feature-${n}\` 的入口与当前构建结果，再决定是否继续；`,
            `命令 \`npm test -- --run feature-${n}\` 与路径 \`src/feature-${n}\` 都写在工具调用里。`,
          ].join('\n'),
        },
        { type: 'tool_use', id: toolUseId, name: tool.name, input: tool.input },
      ]
      out.push(
        message(`v${n}a${t}`, 'assistant', '', {
          model: 'mock-1',
          content,
        }),
      )
      const lines = kind === 'heavy' ? 1400 - (t - 1) * 100 : 20
      out.push({
        id: `v${n}r${t}`,
        role: 'user',
        createdAt: out[0].createdAt + t,
        content: [{ type: 'tool_result', toolUseId, content: toolOutput(n, `${kind}${t}`, lines) }],
      })
    }

    // 长回答：多个带语言标注的代码块（每行 token 密集，走高亮）+ 表格 + 嵌套列表。
    const blocks = kind === 'heavy' ? [200, 180, 160, 140] : [40]
    const answer = [
      `第 ${n} 轮汇总（${kind}）：构建与测试都过了，下面是要落地的改动。`,
      '',
      paragraphs(n, 3),
      '',
      ...blocks.flatMap((count, index) => [fence(index % 2 === 0 ? 'ts' : 'bash', index % 2 === 0 ? tsLines(n + index, count) : shLines(n + index, count)), '']),
      table(n, 10),
      '',
      '要点：',
      '',
      nestedList(n, 8),
      '',
      `收尾：把 \`v${n}u\` 这一轮的落点与大纲对齐，再继续下一轮。`,
    ].join('\n')
    // 搜索用例（CONV-29）要一条短消息做居中目标：放在最后一轮的第一个助手消息里。
    if (n === 30) {
      out[1] = message(`v${n}a1`, 'assistant', '', {
        model: 'mock-1',
        content: [
          { type: 'text', text: `${searchPhrase}：第 ${n} 轮第一步的命令与结果都在下面。` },
          { type: 'tool_use', id: `tu-v${n}-1`, name: 'Bash', input: { command: `npm test -- --run feature-${n}` } },
        ],
      })
    }
    out.push(message(`v${n}a`, 'assistant', answer, { model: 'mock-1' }))
    return out
  }

  const messagesFor = (count) => {
    const out = []
    for (let n = 1; n <= count; n++) out.push(...turnMessages(n))
    return out
  }

  return [
    mk('varied', '行高差异会话', messagesFor(30), { updatedAt: Date.now() - 1715 }),
    mk('varied-huge', '行高差异大会话 · 300 轮', messagesFor(300), { updatedAt: Date.now() - 1716 }),
  ]
}
