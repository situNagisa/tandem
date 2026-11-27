/**
 * 窗口与跳转（CONV-28…33）用的种子：行高差异大的会话。
 *
 * `varied`：60 轮、全部在首屏快照里；`varied-huge`：300 轮，早期的轮不在首屏快照里。
 * 内容全部确定（不用随机数），每一轮的用户消息 id 是 `v<轮号>u`，回复是 `v<轮号>a`。
 * 行高按 10 轮一组循环：短消息、长用户消息、长代码块、多段长 Markdown（表格、列表）、
 * 工具调用与长输出、图片；真实行高的中位数接近 90px，并有一批 400–1300px 的行。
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
  return {
    type: 'image',
    mediaType: IMAGE_MEDIA_TYPE,
    dataBase64: Buffer.from(svg, 'utf8').toString('base64'),
  }
}

function codeLines(prefix, count) {
  return Array.from({ length: count }, (_, i) => `  ${prefix}(${i + 1}, '第 ${i + 1} 项')`)
}

function codeBlock(lang, lines) {
  return ['```' + lang, ...lines, '```'].join('\n')
}

function paragraphs(n, count) {
  return Array.from(
    { length: count },
    (_, i) =>
      `第 ${n} 轮第 ${i + 1} 段：这一段用来占出真实行高，内容确定、没有随机数。` +
      `它会换行并撑高消息，长会话里这些行在被渲染之前只有估计高度。`,
  ).join('\n\n')
}

function tableRows(n, count) {
  return [
    `| 序号 | 名称 | 状态 | 说明 |`,
    `| --- | --- | --- | --- |`,
    ...Array.from(
      { length: count },
      (_, i) => `| ${i + 1} | 模块-${n}-${i + 1} | 进行中 | 第 ${n} 轮的第 ${i + 1} 行表格内容 |`,
    ),
  ].join('\n')
}

export function jumpSessions({ message, mk }) {
  // 10 轮一组；每一组的行高分布相同。
  const kinds = ['short', 'tall-user', 'short', 'code', 'short', 'big-code', 'short', 'tool', 'image', 'markdown']
  const searchPhrase = '跳转定位短语'

  const turnMessages = (n) => {
    const kind = kinds[(n - 1) % kinds.length]
    const userText = `第 ${n} 轮：确认一下这一轮的行为。`
    const user = message(`v${n}u`, 'user', userText)
    switch (kind) {
      case 'short':
        return [
          user,
          message(`v${n}a`, 'assistant', n === 31 ? `${searchPhrase}：第 ${n} 轮完成，一切正常。` : `第 ${n} 轮完成，一切正常。`, {
            model: 'mock-1',
          }),
        ]
      case 'tall-user': {
        const lines = Array.from(
          { length: 20 },
          (_, i) => `第 ${n} 轮的说明 ${i + 1}/20：这一行是用户消息里的长文本，用来占出很高的行。`,
        ).join('\n')
        const tallUser = message(`v${n}u`, 'user', `${userText}\n${lines}`)
        return [tallUser, message(`v${n}a`, 'assistant', `第 ${n} 轮读完了。`, { model: 'mock-1' })]
      }
      case 'code': {
        const text = [
          `第 ${n} 轮改了一处实现，先看代码：`,
          '',
          codeBlock('ts', codeLines('writeLine', 40)),
          '',
          '改完后跑了一遍构建，输出见下一条。',
        ].join('\n')
        return [user, message(`v${n}a`, 'assistant', text, { model: 'mock-1' })]
      }
      case 'big-code': {
        const text = [
          `第 ${n} 轮把三段脚本都展开了：`,
          '',
          codeBlock('bash', codeLines('runStep', 40)),
          '',
          '第二段：',
          '',
          codeBlock('bash', codeLines('runStep', 40)),
        ].join('\n')
        return [user, message(`v${n}a`, 'assistant', text, { model: 'mock-1' })]
      }
      case 'tool': {
        const toolUseId = `tu-v${n}`
        const assistant = message(`v${n}a`, 'assistant', '', {
          model: 'mock-1',
          content: [
            { type: 'text', text: `第 ${n} 轮先跑一下命令。` },
            { type: 'tool_use', id: toolUseId, name: 'Bash', input: { command: `npm test -- --run ${n}` } },
          ],
        })
        const output = Array.from(
          { length: 40 },
          (_, i) => `第 ${n} 轮输出第 ${i + 1} 行：测试用例通过。`,
        ).join('\n')
        const result = {
          id: `v${n}r`,
          role: 'user',
          createdAt: user.createdAt + 1,
          content: [{ type: 'tool_result', toolUseId, content: output }],
        }
        return [user, assistant, result, message(`v${n}a2`, 'assistant', `第 ${n} 轮测试通过。`, { model: 'mock-1' })]
      }
      case 'image': {
        const withImage = message(`v${n}u`, 'user', `${userText}（附一张截图）`, {
          content: [imageBlock(n), { type: 'text', text: `${userText}（附一张截图）` }],
        })
        return [withImage, message(`v${n}a`, 'assistant', `第 ${n} 轮的截图收到了。`, { model: 'mock-1' })]
      }
      case 'markdown': {
        const text = [
          `第 ${n} 轮汇总如下。`,
          '',
          paragraphs(n, 4),
          '',
          tableRows(n, 12),
          '',
          '要点：',
          '',
          ...Array.from({ length: 10 }, (_, i) => `${i + 1}. 第 ${n} 轮的要点 ${i + 1}，一行一条。`),
        ].join('\n')
        return [user, message(`v${n}a`, 'assistant', text, { model: 'mock-1' })]
      }
      default:
        return [user, message(`v${n}a`, 'assistant', `第 ${n} 轮完成。`, { model: 'mock-1' })]
    }
  }

  const messagesFor = (count) => {
    const out = []
    for (let n = 1; n <= count; n++) out.push(...turnMessages(n))
    return out
  }

  return [
    mk('varied', '行高差异会话', messagesFor(60), { updatedAt: Date.now() - 1715 }),
    mk('varied-huge', '行高差异大会话 · 300 轮', messagesFor(300), { updatedAt: Date.now() - 1716 }),
  ]
}
