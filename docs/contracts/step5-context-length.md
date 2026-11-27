# 第 5 步契约：上下文长度只来自官方模型表或分组设置

协调者定的接口与行为；验收测试与实现都以此为准。规格：`product/features/context-length.md`（MODEL-23…26）、`product/features/pricing.md`（MODEL-5/6）、`product/features/model-map.md`（MODEL-12）。与规格冲突时以规格为准并告诉协调者。在本地集成分支 `step5`（基于 `step7`）上做。代码、注释、测试里不引用本文件（步骤合入后它会删除）；引用规格编号。

## 一、要消掉的现状
- 上下文长度按模型名前缀写死在两张互相矛盾的表里：`providers/capabilities.ts` 的 `builtinCapabilities`（`deepseek-` 一律 128000，官方 V4 是 1M；`gpt-5` 400000；`kimi` 262144……）与 `context.ts` 的 `CONTEXT_WINDOWS`（查不到返回 200000）。
- 同一次请求里用到不同出处的值：界面读能力接口（含上游模型列表里的各种字段），占用分母与自动压缩读 `contextWindowForModel`，模型路由只读写死的表。
- Claude 的 1M / 200K 由 `claudeLongContext` 按家族与版本号写死，4.6 还要发 `context-1m` 的 beta 头；经非 Anthropic 协议访问 Claude 时一律按 200K。官方文档现在的说法是：有 1M 上下文的模型默认就是 1M，不需要 beta 头。

## 二、目标状态
1. 一个模型的上下文长度只有两个来源，都按**模型名**查：分组里为它设置的值（`effectiveProfile` 合并后的 `modelCapabilities[模型名].contextWindow`，只认完全相同的模型名，正整数）；官方模型表里这个模型名的 `contextWindow`。两处都有用分组的；都没有 = 未知。
2. 解析只有一个入口，在 `packages/server/src/model/`（与输出上限的入口并列，经 `index.ts` 导出）。占用分母、自动压缩阈值、压缩请求的输入预算、交接前"装不装得下"、模型路由的候选筛选、能力接口、会话的上下文快照全部调用它。
3. 未知时：主循环与子代理在发出任何上游请求之前让这一轮以出错结束，错误文字包含模型名与两种补法；能力接口不返回 `contextWindow` 与它的来源；模型路由把上下文长度未知的候选排除，并在路由决策的说明里写明原因。
4. 「只用 200K」的选择（MODEL-26）：官方（或分组设置的）上下文长度超过 200000 的模型才有这个选择；会话的 `longContext === false` 表示选了 200K，其余取值表示不限制；分组的 `longContext` 是新会话的默认。生效的上下文长度 = 选了 200K 时取 `min(来源值, 200000)`，否则就是来源值。没有"强制 1M"。不发 `context-1m` 的 beta 头。
5. 分段价的注明（MODEL-26）：这个模型在官方模型表里有 `longPrompt` 时，能力接口给出阈值，界面在选择旁显示"超过 N token 的提示按更高价格计费"。
6. 上游模型列表里的上下文字段不是来源：`providers/models.ts` 不读它们。

## 三、协议（由协调者先提交到 `step5`，以代码为准）
- `ModelPriceEntry.contextWindow?: number`；`ModelTableField` 增加 `'contextWindow'`（规则的列映射与转置表的行映射都可以取它）。
- `ModelInfo`：`contextWindow?: number`、`contextWindowSource?: 'group' | 'official'`、`officialContextWindow?: number`（官方模型表里的值，与分组是否设置无关）；`longContext?: { threshold: number }`（上下文长度超过 200K、可以选只用 200K 时才有；`threshold` 是这个模型的分段价阈值，没有分段价时不带）替换原来的 `LongContextCapability`；`contextNote` 删除。
- `ModelCapabilities`（分组里的设置）只保留 `contextWindow` 与 `maxOutputTokens` 两个与长度有关的字段；`longContext`、`contextNote` 两个字段从设置里删除（存量数据读到后丢弃）。

## 四、官方模型表
- 规则与刷新沿用现有机制；`contextWindow` 的取值与最大输出共用 token 数的解析（`1M`、`200K tokens`、`1,048,576`；一个单元格里有多个数且没有标注时算取不出）。
- 内置快照重新生成，规则照官方页面写：
  - Anthropic：模型总览的 Markdown 版 `https://platform.claude.com/docs/en/about-claude/models/overview.md` 里表头含 `Capabilities: Context window` 的那张表（同一张表也有最大输出：两个字段都从这里取，覆盖全部在售型号）。
  - DeepSeek：现有那张转置表加一行 `CONTEXT LENGTH`。
  - Z.AI、Qwen、OpenAI：能按规则取到的型号照取（页面与表的位置见协调者转交的调查结果），取不到的型号没有这个字段。Gemini、Kimi 的官方页面没有可按规则解析的逐型号表：这两家的型号没有上下文长度。
  - 抓取失败的厂商如实报错并保留它原有的数据（同第 4 步）。
- 「模型价格」页多一列「上下文长度」，没有值显示「—」；刷新预览的差异包含它。

## 五、要删掉的东西
`providers/capabilities.ts` 里按前缀给 `contextWindow` 的分支、`claudeLongContext`、`contextNoteFor`、`contextWindowWithChoice`、`longContextFor`、`CONTEXT_1M_BETA` 及发 beta 头的代码；`context.ts` 的 `CONTEXT_WINDOWS`、`fallbackWindowFor`、`contextWindowForModel`（改为调用唯一入口）；`providers/models.ts` 里读上游上下文字段的代码；`model-routing.ts` 里自己取上下文长度的地方；前端按 `longContext.default` / `beta` 的分支。`scripts/governed.json` 里 `model-capabilities` 概念的"按模型 id 写死上下文窗口"特征保留并设为 enforced（home 改到 `packages/server/src/model/`）。

## 六、界面
- 分组编辑：每个模型在输出上限旁多一个「上下文长度」输入；没填时占位显示官方值，官方也没有时显示「未知」。「新会话上下文」的选择只有「跟随模型」与「200K」。
- 模型菜单与会话信息：显示上下文长度；未知显示「未知」。上下文长度超过 200K 的模型显示「只用 200K」的选择。
- 界面上不加解释性的句子（原则 P16）；分段价的注明是数据（阈值），不是说明文字。

## 七、测试夹具
规则生效后，用表外模型名发消息的测试都会报"上下文长度未知"。回归种子、冒烟与独立端到端脚本、模拟上游、演示工作区里的分组，凡是用了不在官方模型表里的模型名，都在分组上显式写出 `modelCapabilities[模型名].contextWindow`（与已有的 `maxOutputTokens` 写在一起）。登记过的验收文件里的夹具由验收测试作者改。
