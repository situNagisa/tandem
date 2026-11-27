# 输出上限

> 领域：MODEL、CONV。更新：2026-11-27。规格见 [product/features/output-limit.md](../../product/features/output-limit.md)（MODEL-17…20、CONV-20/21）。

模型一次回复最多能输出多少 token（思考与回答合计）。上限是模型能力的一部分，和上下文窗口同级：用户看得到、改得了；回复被它截断时立刻知道。

## 能力与来源（MODEL-17）

- `providers/capabilities.ts` 的 `maxOutputTokensFor(kind, model, overrides?, providerMax?)` 返回 `{ maxOutputTokens, source }`，来源优先级：分组/账号覆盖（`override`）> 上游模型列表上报的 `max_tokens`（`provider`）> 官方最大输出表（`official`）> 保守默认值 8192（`default`）。
- 官方表按 Claude 型号的家族与版本匹配（日期后缀、`.`/`-` 写法都识别），例如 Sonnet 5.5 / Opus 4.6+ / Haiku 5.5 为 128K，Sonnet 4.5 / Opus 4.5 / Haiku 4.5 为 64K，Opus 4 / 4.1 为 32K。表里没有的型号用默认值并标 `default`。
- 拉取模型列表（`providers/models.ts` 的 `listAnthropic`）读每个模型的 `max_tokens` 作为上报值，`ModelInfo.maxOutputTokens` 带回、`maxOutputTokensSource` 标明来源。
- 分组保存时把拉取到的上报值存进 `reportedLimits`（模型名 → max_tokens，进协议、存储与 `effectiveProfile`）；有模型映射时，模型名 N 取上游 id U 的 `max_tokens`。请求时直接用这份上报值，不依赖编辑器里的临时状态。

## 覆盖（MODEL-18）

- 分组编辑「自定义单价」同处有「输出上限」区，为每个已选模型提供输入框（aria-label `{模型名} 的输出上限`）；占位符是当前生效值，来源是默认值时旁边标「默认」。留空 = 不覆盖，只接受正整数。
- 值存在分组 `modelCapabilities[模型名].maxOutputTokens`（服务端归一化时丢弃非法值）。保存后清空能力缓存，新的请求立刻按新值发送。

## 显示（MODEL-19）

- `GET /api/models/capabilities` 返回 `maxOutputTokens` 与 `maxOutputTokensSource`。
- 输入框底栏的模型菜单里，当前模型一行的 tooltip 显示「输出 128K」；来源是默认值时标「默认」。
- 右栏上下文卡显示「单次输出上限」，元素带 `data-output-limit`。两处都在分组覆盖保存后重新拉取能力，同步更新。

## 发送（MODEL-20）

- `agent/loop.ts` 用 `maxOutputTokensFor` 解析当前会话模型的上限，传 `StreamRequest.maxOutputTokens`；工作站代理路径由主机侧解析后随请求下发，代理侧直接用。
- `providers/anthropic.ts` 的 `max_tokens`、`providers/openai.ts` 的 `max_tokens`（新版 OpenAI 推理模型用 `max_completion_tokens`）都取这个值，**不随思考档位改写**：所有档位（含超高）用同一个数。
- 手动 budget 型号（thinking.type=enabled）有硬约束 `budget_tokens < max_tokens`：上限不大于 budget 时把 budget 夹到 `上限-1`，且不小于 1024（Anthropic 最小值）。
- 上游以 400 报 `max_tokens: N > M` 超限时，解析 M 用它重试一次；解析不出就用当前值的一半重试一次，仍失败直接报错（最多一次）。OpenAI 兼容通道的 `max_tokens` / `max_completion_tokens` 同样处理。
- 重试成功后在会话里出一条提示「上游限制单次输出为 M tokens，本次已按此值重试。」；同一进程内按 上游端点+模型 记住被纠正过的值（`providers/output-limit.ts` 的内存缓存，不写盘、不改用户设置），之后的请求直接用，不再先挨一次 400，提示只在纠正发生那一次出。

## 截断（CONV-20 / CONV-21）

- `StreamResult.stopReason` 为 `max_tokens`（Anthropic）/ `length`（OpenAI 兼容）/ `model_context_window_exceeded` 时视为被上限截断（`truncatedByLimit`）。
- 被截断的回复不当作正常完成：这一轮 `reason='error'`，消息流末尾出错行写明上限值与情形——只有思考、没有回答时是「…本次输出全部是思考，没有产生回答」（含「思考」、不含「一部分」）；已有部分正文或含被截断的工具调用时是「…回答只输出了一部分」。上限值取本步实际发送的 `max_tokens`。
- 被截断的工具调用不执行；历史里补一条配对的 `isError` tool_result，内容「输出在上限处被截断，工具调用未执行」，并出一条同样说明的提示（工具卡默认折叠）。对话历史保持有效，之后的普通消息正常处理。
- 只提示：不自动重试、不自动调整思考档位。

## 验证

- 单测：`packages/server/test/output-limit.acceptance.test.ts`（MODEL-17…20、CONV-21）。
- 回归：`[MODEL-18]`、`[MODEL-19]`、`[MODEL-20]`、`[CONV-20]`、`[CONV-21]`（`e2e/regression/model-accounts.mjs`、`conversation.mjs`，假上游分支在 `e2e/regression/lib/mock-provider.mjs`）。
