# 回复原样回传

> 更新：2026-11-27。各上游规则见文内链接；设计原则见 [design.md](../design.md) 的 P23（不静默）。

> 规格：[product/features/history-replay.md](../../product/features/history-replay.md)（CONV-22…25）

模型回复里除了看得见的文字，还有上游要求在后续请求中带回的内容：Anthropic 的思考签名与加密思考块（`redacted_thinking`）、DeepSeek 的推理过程文本、Gemini 3 随函数调用下发的思考签名。带不回去，工具循环和后续轮次里模型会丢掉前面的推理，部分上游直接返回 400。

## 保存与转发

- 思考块（`ContentBlock.type === 'thinking'`）带 `signature`（Anthropic 签名）与 `redacted`（加密块原始数据）；工具调用块（`tool_use`）带 `thoughtSignature`（Gemini 的 `thought_signature`）。
- 这些字段随消息一起写盘（`<会话>.jsonl`），重新读入不变。
- 账号级模型账号经工作站代理：签名与加密数据在块结束后才到齐，主机看不到流里的逐字事件。工作站把块 start 事件原样发一次，块结束/签名到齐时再发一条 `block_final`（只带 `signature` / `redacted` / `thoughtSignature`），主机据此补齐自己的块。前端不展示这些字段。

## 各上游的带回规则

发请求前的转换在 `packages/server/src/providers/`：

| 上游 | 字段 | 条件 |
|---|---|---|
| Anthropic | `thinking` + `signature`、`redacted_thinking` + `data` | 思考块有签名（加密块有数据）就带回，不限轮次 |
| DeepSeek（OpenAI 兼容） | assistant 消息的 `reasoning_content` | 模型 id 以 `deepseek` 开头且本次请求带 tools；此前每一轮 assistant 都带，值取该消息里思考块文本拼接 |
| Gemini 3（OpenAI 兼容） | `tool_calls[i].extra_content.google.thought_signature` | provider 种类为 `gemini`；该工具块有 `thoughtSignature` 才带，原样不截断 |
| 其它 OpenAI 兼容模型 | 不带 | 普通模型不认识上述字段 |

判断函数：`reasoningReplayFor(kind, model)`（`providers/capabilities.ts`）。没有完整凭证的块（例如被输出上限截断的思考，没有签名）不带回，也不生成空字段占位。

## 工具配对

历史里被中断、被输出截断、执行失败遗留的 `tool_use` 没有配对结果，直接发出去会被上游拒绝整条请求。`providers/pairing.ts` 的 `ensureToolPairing(messages)` 在 `streamChat` 入口、provider 转换之前跑一次（Anthropic 与 OpenAI 兼容共用）：紧随其后的 user 消息里缺的 `tool_result` 补在最前面（`isError: true`，内容「调用未完成，没有结果」）；没有紧随的 user 消息时插入一条。只作用于本次请求，不改写保存的历史。

## 分享页

分享导出时剥掉思考的 `signature` / `redacted` 与工具块 `thoughtSignature`（`share/sanitize.ts`）；WS 推给前端的会话消息保持完整。

## 验证

- 验收：`packages/server/test/history-replay.acceptance.test.ts`（本地回环假上游，按各家规则校验请求）。
- 真实链路：e2e「思考签名经工作站代理与真实工具循环原样保存并带回上游」（`e2e/regression/conversation.mjs`）——假 Anthropic 上游发带 `signature_delta` 的思考与工具调用，经主机循环与工作站代理确认第二次请求带回签名、落盘文件保留签名与加密数据。
- 未用真实 DeepSeek / Gemini 上游验证：规则按官方文档实现，用本地假上游覆盖。
