/**
 * 窗口与跳转（CONV-28…33）用的种子：行高与 DOM 重量接近真实会话。
 *
 * `varied`：25 轮、每轮 8 条消息（共 200 条），全部在首屏快照里；`varied-huge`：300 轮，
 * 早期的轮不在首屏快照里。内容全部确定（不用随机数），每一轮的用户消息 id 是 `v<轮号>u`，
 * 两步的助手文本是 `v<轮号>a1` `v<轮号>a2`，工具调用是 `v<轮号>t1` `v<轮号>t2`，
 * 工具结果是 `v<轮号>r1` `v<轮号>r2`，最后的回答是 `v<轮号>a`。
 *
 * 形态按真实会话：工具卡与思考块保持默认折叠（用例里也不展开），重量来自"行多、每行 DOM 重"——
 * 行内代码密集的长段落、带语言标注的代码块（几十行一个）、表格、嵌套列表、两次工具调用；
 * 第 12 轮的用户消息是用户一次贴进来的长文本。
 * 行高（`varied` 的 150 行，强制渲染后）：最小 25px、中位 80px、P75 880px、P90 1245px、最大 1475px。
 */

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
  return ['```', ...lines, '```'].join('\n')
}

/** 表格：单元里也放行内代码，表格布局是真实会话里最重的一块排版。 */
function table(n, rows, cols) {
  const head = ['序号', '模块', '状态', '说明', '路径', '类型', '耗时', '结果'].slice(0, cols)
  const cell = (i, c) => {
    if (c === 0) return `${i + 1}`
    if (c === 1) return `\`m-${n}-${i + 1}\``
    if (c === 2) return i % 3 === 0 ? '已完成' : i % 3 === 1 ? '进行中' : '待复核'
    if (c === cols - 1) return `\`v${n}a${(i % 2) + 1}\``
    return `\`p-${n}-${i + 1}-${c}\``
  }
  return [
    `| ${head.join(' | ')} |`,
    `| ${head.map(() => '---').join(' | ')} |`,
    ...Array.from({ length: rows }, (_, i) => `| ${head.map((_, c) => cell(i, c)).join(' | ')} |`),
  ].join('\n')
}

function nestedList(n, count) {
  const out = []
  for (let i = 1; i <= count; i++) {
    out.push(`${i}. 第 ${n} 轮的要点 ${i}：\`turnId\` 与 \`messageId\` 保持一致`)
    out.push(`   - 子项 ${i}.1：\`scrollTop\` 只由滚动控制写，\`overflow-anchor\` 关闭`)
    out.push(`   - 子项 ${i}.2：\`data-turn-id="${'v' + n + 'u'}\` 是这一轮的开头`)
  }
  return out.join('\n')
}

/** 行内代码密集的段落：一段里十几个 `代码`，DOM 节点多、行高不高。 */
function inlineDense(n, i) {
  return (
    `第 ${n} 轮第 ${i + 1} 段：\`renderWindow\`、\`targetTop\`、\`overflow-anchor\`、` +
    `\`content-visibility\`、\`contain-intrinsic-size\`、\`chat-scroll\`、\`msg-row\`、` +
    `\`turn-hit\`、\`turn-item\`、\`msg-gap-band\`、\`turn-clip\`、\`scrollTop\`、` +
    `\`transform\`、\`will-change\`、\`scroll-behavior\`、\`paint\`、\`layout\`、` +
    `\`composite\` 这些名字要在同一段里出现，排版时才有一整行的行内盒子。`
  )
}

/** 工具输出：40–70 行的测试日志（默认折叠，不展开）。 */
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
  // 带路由说明行的轮：远跳（第 8、20 轮）、居中（第 19 轮）、近跳（第 25 轮）与未加载（第 120、200 轮）的目标轮。
  const ROUTE_NOTICE_TURNS = new Set([8, 19, 20, 25, 120, 200])
  const searchPhrase = '跳转定位短语'
  const farSearchPhrase = '远处的定位短语'
  const big = (n) => n >= 17
  const turnMessages = (n) => {
    const userText = `第 ${n} 轮：把 \`feature-${n}\` 的构建跑一遍，再看看 \`part-${n}.ts\` 里有没有漏掉的分支。`
    const userExtra = {}
    if (n === 12) {
      const lines = Array.from(
        { length: 20 },
        (_, i) => `第 ${n} 轮的说明 ${i + 1}/20：这一行是用户消息里的长文本，真实会话里用户常常一次贴很多行。`,
      ).join('\n')
      userExtra.content = [{ type: 'text', text: `${userText}\n${lines}` }]
    }
    const out = [message(`v${n}u`, 'user', userText, userExtra)]
    // 轮开头后的路由说明行：单独一条通知消息（`notice`），在界面上画成没有 `data-message-id`
    // 的 `.msg-row`（RoutePlanLine），按估计高度先占位、真正排版约 20px。
    if (ROUTE_NOTICE_TURNS.has(n)) {
      out.push({
        id: `v${n}notice`,
        role: 'assistant',
        notice: true,
        createdAt: out[0].createdAt + 0.5,
        routePlan: { mode: 'native', reason: '不需要派子代理', domain: 'general', specialist: false },
        content: [{ type: 'text', text: '单代理（理由：不需要派子代理）' }],
      })
    }

    const tools = [
      { name: 'Bash', input: { command: `npm test -- --run feature-${n}` } },
      { name: 'Read', input: { file_path: `src/feature-${n}/part-${n}.ts` } },
    ]
    for (let t = 1; t <= 2; t++) {
      const tool = tools[t - 1]
      const toolUseId = `tu-v${n}-${t}`
      const text =
        `第 ${n} 轮第 ${t} 步：先确认 \`feature-${n}\`、\`part-${t}.ts\`、\`build\`、\`test\`、\`lint\`、` +
        `\`typecheck\`、\`dist\`、\`entry\`、\`route\`、\`store\`、\`view\`、\`hook\`、\`effect\`、\`frame\`、` +
        `\`raf\`、\`idle\` 的当前取值；命令与结果都在下面的工具调用里，结果里只有 \`PASS\` 与少量 \`FAIL\`。`
      // 助手文本单独一条消息：第一步是 90px 上下的短行，第二步带两个代码块（中等高度）。
      const stepText =
        t === 2
          ? [text, '', inlineDense(n, 5), '', fence('ts', tsLines(n + 5, 18)), '', inlineDense(n, 6), '', fence('bash', shLines(n, 12)), '', fence('ts', tsLines(n + 7, 10))].join('\n')
          : text
      out.push(message(`v${n}a${t}`, 'assistant', stepText, { model: 'mock-1' }))
      out.push(
        message(`v${n}t${t}`, 'assistant', '', {
          model: 'mock-1',
          content: [{ type: 'thinking', text: thinking(n, `step-${t}`) }, { type: 'tool_use', id: toolUseId, name: tool.name, input: tool.input }],
        }),
      )
      out.push({
        id: `v${n}r${t}`,
        role: 'user',
        createdAt: out[0].createdAt + t,
        content: [{ type: 'tool_result', toolUseId, content: toolOutput(n, `step-${t}`, t === 1 ? 70 : 40) }],
      })
    }

    // 回答：行内代码密集的段落 + 带语言标注的代码块 + 表格 + 嵌套列表（都是默认折叠的高度）。
    const blocks = big(n) ? [10, 8] : [n % 2 === 0 ? 8 : 6]
    const answer = [
      `第 ${n} 轮汇总：构建与测试都过了，下面是要落地的改动。`,
      '',
      ...Array.from({ length: big(n) ? 3 : 2 }, (_, i) => [inlineDense(n, i), '']).flat(),
      ...blocks.flatMap((count, index) => [
        fence(index % 2 === 0 ? 'ts' : 'bash', index % 2 === 0 ? tsLines(n + index, count) : shLines(n + index, count)),
        '',
      ]),
      table(n, big(n) ? 5 : 3, 8),
      '',
      '要点：',
      '',
      nestedList(n, big(n) ? 4 : 2),
      '',
      `收尾：把 \`v${n}u\` 这一轮的落点与大纲对齐，再继续下一轮。`,
    ].join('\n')
    // 搜索用例（CONV-29）要两条短消息做居中目标：最后一轮（近）与第 19 轮（远，
    // 上方一屏半以内有第 18 轮那种一千多像素高的回答行）。
    const replaceA1 = (text) => {
      const index = out.findIndex((item) => item.id === `v${n}a1`)
      if (index >= 0) out[index] = message(`v${n}a1`, 'assistant', text, { model: 'mock-1' })
    }
    if (n === 25) replaceA1(`${searchPhrase}：第 ${n} 轮第一步的命令与结果都在下面。`)
    if (n === 19) replaceA1(`${farSearchPhrase}：第 ${n} 轮第一步的命令与结果都在下面。`)
    out.push(message(`v${n}a`, 'assistant', answer, { model: 'mock-1' }))
    return out
  }

  const messagesFor = (count) => {
    const out = []
    for (let n = 1; n <= count; n++) out.push(...turnMessages(n))
    return out
  }

  // 真实外部会话的形状：每轮「用户消息 → 只含工具调用的助手消息与工具结果（界面上并成一行）
  // → 长回答」。32 轮、每轮 8 条消息，首屏快照只带最后 200 条，第 1 轮不在里面。
  // 回答长度差别大（一段到几十段），行高差别跟着大。
  const toolsBase = 900_000
  const toolTurn = (n, out) => {
    const at = toolsBase + n * 9_000
    out.push(message(`jt${n}u`, 'user', `第 ${n} 轮：检查第 ${n} 项构建产物与日志`, { createdAt: at }))
    for (let step = 1; step <= 3; step++) {
      out.push(
        message(`jt${n}t${step}`, 'assistant', '', {
          model: 'mock-1',
          createdAt: at + step * 100 - 50,
          content: [
            {
              type: 'tool_use',
              id: `tu-jt-${n}-${step}`,
              name: step === 2 ? 'Read' : 'Bash',
              input: step === 2 ? { file_path: `build/第${n}项.log` } : { command: `npm run build -- --item ${n}-${step}`, description: `构建第 ${n} 项` },
            },
          ],
        }),
      )
      out.push({
        id: `jt${n}r${step}`,
        role: 'user',
        createdAt: at + step * 100,
        content: [
          {
            type: 'tool_result',
            toolUseId: `tu-jt-${n}-${step}`,
            content: step === 2 ? `第 ${n} 项日志（${step}）：全部通过` : `第 ${n} 项第 ${step} 步：构建成功`,
          },
        ],
      })
    }
    const paragraphs = n % 5 === 0 ? 24 : n % 3 === 0 ? 10 : n % 7 === 0 ? 3 : 1
    const body = Array.from(
      { length: paragraphs },
      (_, i) => `第 ${n} 轮第 ${i + 1} 段：这一轮的检查结果写在这里，段落长度不一，行高差别也大。`,
    ).join('\n\n')
    out.push(message(`jt${n}a`, 'assistant', body, { model: 'mock-1', createdAt: at + 500 }))
  }
  const toolMessages = () => {
    const out = []
    for (let n = 1; n <= 32; n++) toolTurn(n, out)
    return out
  }
  return [
    mk('varied', '行高差异会话', messagesFor(25), { updatedAt: Date.now() - 1715 }),
    mk('varied-huge', '行高差异大会话 · 300 轮', messagesFor(300), { updatedAt: Date.now() - 1716 }),
    mk('jump-tools', '工具段并成一行的 32 轮会话', toolMessages(), { updatedAt: Date.now() - 1717 }),
  ]
}
