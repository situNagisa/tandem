# 第 4 步契约：输出上限只来自官方模型表或分组设置

协调者定的接口与行为，验收测试与实现都以此为准。规格原文：`product/features/output-limit.md`（MODEL-17…20、CONV-20/21）、`product/features/pricing.md`（MODEL-5/6/21/22）、`product/features/model-map.md`（MODEL-12/13）。与本文件冲突时以规格为准并告诉协调者。在本地集成分支 `step4` 上做，全量检查通过后合入 main。代码、注释、测试里不引用本文件（步骤合入后它会删除）；引用规格编号。

## 一、要消掉的现状（为什么做）
发给上游的 `max_tokens` 现在有四个互不相干的来源：分组/账号里的覆盖（还支持按前缀套到别的模型上）、拉模型列表时存下的 `reportedLimits`、`providers/capabilities.ts` 里按模型名正则写死的数字、常量默认值；另有 `agent/loop.ts` 的 `MAX_TOKENS = 8192` 与 `workstation/modelProxy.ts` 的 `|| 8192` 两个兜底；上游 400 后的纠正值只记在进程内存里，解析不出时自己减半。界面显示的值（`GET /api/models/capabilities`）与真正发出去的值走的是两条路。

## 二、目标状态
1. 一个模型的单次输出上限只有两个来源，都按**模型名**查（MODEL-12；上游 id 只用于请求体的 `model`）：
   - 分组里为这个模型设置的值：`effectiveProfile(账号, 分组)` 合并后的 `modelCapabilities[模型名].maxOutputTokens`，**只认完全相同的模型名**（不按前缀套用），正整数。
   - 官方模型表里这个模型名的 `maxOutputTokens`（与官方单价同一套查找：`normalizeModel` + `modelNameVariants`）。
   两处都有用分组的。两处都没有 = 未知。
2. 解析只有一个入口，在 `packages/server/src/model/`（经 `index.ts` 导出）。显示与发送都调用它，所以显示的就是发出去的（MODEL-19）。
3. 未知时：主循环与子代理在**发出任何上游请求之前**让这一轮以出错结束，错误文字包含模型名与两种补法（到「模型价格」页刷新该厂商的官方数据；在分组里为它设置输出上限）。`GET /api/models/capabilities` 对未知的模型不返回 `maxOutputTokens` 与 `maxOutputTokensSource`。
4. 上游以更小的最大值拒绝（MODEL-20）：只认上游报错里**明确给出最大值**的写法——
   - Anthropic：`max_tokens: 384000 > 128000, which is the maximum allowed number of output tokens for …`
   - OpenAI：`… supports at most 16384 completion tokens …`
   - DeepSeek：`… the valid range of max_tokens is [1, 8192]`
   按给出的值重试一次；重试成功后把这个值写进该分组的 `modelCapabilities[模型名].maxOutputTokens`（写到拥有分组数据的那一处存储，重启后仍在，之后的请求直接用它），并在这一轮里提示实际使用的值。重试仍失败 → 报错，不再重试。
   报错里没有给出最大值 → 不重试，原样显示上游的错误，不写任何东西。
5. 其它带固定小上限的内部请求（压缩摘要 4096、标题 200、审批规则草稿 400、难度判定 8、看板规划 4000、评测评审 600、连通性测试 1/16）保持各自的数值，写成调用处的具名常量；它们不查模型的输出上限。

## 三、协议（`packages/protocol/src`）——已提交在集成分支 `step4`（提交 7539a42），以代码为准
协议按领域分了文件：模型表在 `packages/protocol/src/model-prices.ts`，账号/分组/能力在 `model.ts`。要点：
- `ModelPriceEntry` 增加 `maxOutputTokens?: number`；`input` / `output` 仍然必填。
- `ModelPriceVendor.rules: ModelPriceRule[]`（可以是空数组 = 不能刷新）；`source` 是界面上的来源链接。
- `ModelPriceRule`：`url` 必填。`json` 规则 `path` 必填，元素的键与 `ModelPriceEntry` 的字段同名（不认别名）。`html-table` 的 `table`（选择器）与 `markdown-table` 的 `header` 必填；两者的表形状二选一：`{ columns }`（一行一个模型，`columns.model` 必填）或 `{ transpose: true, modelRow, rows, variant? }`（一列一个模型）。`script-table` 只有 `columns`。字段集合 `ModelTableField` 含 `maxOutputTokens`。
- 转置表里同一字段匹配到多行、又没有 `variant` 能区分 → 这条规则失败（写明哪个字段匹配到哪几行）。
- `ModelPricePreview.skipped: ModelPriceSkippedRow[]`（`{ rule, text, reason }`，`rule` 从 1 起）。
- `ModelPriceTable.version` 为 2，`notice?: string`。
- `ModelInfo.maxOutputTokensSource?: 'group' | 'official'`。
- `ProfileGroup` / `ProfileGroupInput` 没有 `reportedLimits`；存量数据里有这个字段时读取后丢弃。
- 服务端内部的 `StreamRequest` 只保留一个必填的单次输出上限字段；`maxTokens` 兜底字段删除。

## 四、官方模型表（`packages/server/src/model/`）
- 数据文件 `<TANDEM_HOME>/model-prices.json`，`{ version: 2, vendors: [...] }`。
- 文件不存在 → 用内置快照建立。文件读不出来（不是合法 JSON）或 `version` 不是 2 → 原文件改名保留（同目录，名字带上原因与时间，如 `model-prices.v1-20261127-2031.json` / `model-prices.unreadable-….json`），按快照重建，`notice` 写明原文件的新名字与原因；`notice` 在用户下一次保存或写入成功后清空。（MODEL-21）
- 写盘失败要让调用方知道（接口返回错误），不能只打日志。
- 模型名在整张表里唯一：保存厂商配置、写入刷新结果时，与其它厂商的模型重名即报错，写明重名的模型与两个厂商。（MODEL-22）
- 刷新（MODEL-6）：逐条规则抓取、解析，按模型名合并（后面的规则补充前面没有的字段；两条规则给出同一模型同一字段的不同值 → 失败并写明）。任何一条失败 → 整次刷新失败，错误里写「第 N 条规则」与原因，已有数据不动。没有规则 → 失败，原因写明没有配置解析规则。认得出模型名但某个被映射的字段取不出数值的行 → 进 `skipped`，不进 `models`。各条规则合并之后仍然没有单价（`input` / `output`）的模型 → 进 `skipped`，原因写明没有单价。
- token 数的取值：`384K`→384000，`1M`→1000000，`128,000`→128000，`65536`→65536（K=1000，M=1000000）。单元格里只有一个数就取它；有多个数时只在其中一个明确带「max / maximum / 最大」标注时取那个；其余情况算取不出（进 `skipped`，原因带上单元格原文）。
- 内置快照 `model/seed.generated.ts` 由脚本生成：`node scripts/model-table-snapshot.mjs [--vendor <id>]` 用**同一套刷新代码**抓各厂商官方页面，写出快照（每个厂商带 `source`、`rules`、`updatedAt`=抓取日期、`models`）。某个厂商抓取或解析失败 → 脚本以非零退出并列出原因，不写入那个厂商的旧数据之外的任何猜测值。**不手填数字**：官方页面没有可解析的最大输出的厂商，快照里它的模型就没有 `maxOutputTokens`（界面显示未知，由用户在分组里设置）。
- `model/upgrade-builtin-rules.ts` 这套"核对内置规则并替换"的机制删除（格式版本不符时整份按快照重建，见上）。

## 五、REST
- `GET /api/model-prices` → 表（含 `notice`、各厂商 `rules`、各模型 `maxOutputTokens`）。
- `PUT /api/model-prices/vendors/:id`，体 `{ source: string, rules: ModelPriceRule[] }`；校验失败 400，错误写明第几条规则的哪个字段。
- `POST /api/model-prices/vendors/:id/refresh` → `ModelPricePreview`（含 `skipped`）；失败时错误里有「第 N 条规则」与原因。
- `POST /api/model-prices/vendors/:id/apply`，体 `{ models }`。
- `GET /api/models/capabilities?profileId=&groupId=&model=` → `ModelInfo`，其中 `maxOutputTokens` / `maxOutputTokensSource` 按第二节。

## 六、要删掉的东西（实现者核对清单）
`providers/capabilities.ts` 的 `DEFAULT_MAX_OUTPUT_TOKENS`、`officialMaxOutputTokens`、`maxOutputTokensFor`（及其调用）；`agent/loop.ts` 的 `MAX_TOKENS`；`anthropic.ts` / `openai.ts` 的 `req.maxOutputTokens ?? req.maxTokens`；`workstation/modelProxy.ts` 的 `maxTokens || 8192`；`providers/complete.ts` 的默认 64（改为必填参数）；`providers/output-limit.ts` 的进程内纠正缓存与"减半""猜一个比当前小的数"；`reportedLimits` 的全部读写（protocol、config、loop、web 分组编辑器）；`overrideFor` 的前缀匹配对输出上限不适用（其它能力字段这一步不动）。

## 七、界面
- 「模型价格」页：表格增加「最大输出」列，没有值显示「—」；刷新预览的差异包含它，并列出 `skipped`；规则编辑是一段 JSON 数组；`notice` 显示在页面顶部。
- 分组编辑里的输出上限输入框：没填时占位显示官方值，官方也没有时显示「未知」。
- 模型菜单与会话信息：显示数值；未知显示「未知」。
- 界面上不加解释性的句子（设计原则 P16）。

## 八、测试夹具
规则生效后，任何用表外模型名发消息的测试都会报"上限未知"。回归种子、模拟上游、演示工作区里的分组，凡是用了不在官方模型表里的模型名，都在分组上显式写出 `modelCapabilities[模型名].maxOutputTokens`。
