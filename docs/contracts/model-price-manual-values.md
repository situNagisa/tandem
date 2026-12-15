# 契约：模型数值改为「模型价格」页手填优先、分组只留倍率（总览）

> 本步骤的契约共四份：总览（本文）、数据 `model-price-manual-values-data.md`、思考档位与上游规则 `model-price-manual-values-efforts.md`、接口与界面 `model-price-manual-values-api.md`；合入后一起删除，长期有效的内容并入 `docs/architecture.md`。
> 范围：单价、最大输出、上下文长度、思考档位都改成「模型价格」页手填优先，分组只留倍率。规格在 `product/features/`（pricing、output-limit、context-length、thinking-effort、third-party-model-data、group-edit），冲突时以规格为准并回报协调者；厂商只收自己的模型 = MODEL-43，分段价每一档都收 = MODEL-44，多行展示 = MODEL-45，思考档位预设 = MODEL-46。

## 取值链

逐字段按 手填 → 官方模型表 → LiteLLM 取，先取到的生效。数据文件与档位结构见 `model-price-manual-values-data.md` 的「手填值文件」「官方模型表 v8」「LiteLLM 条目」。

```ts
// 全部在 packages/server/src/model/，只接模型名，不再接覆盖参数
export function priceFor(model: string): PriceHit | undefined   // lookup.ts；PriceHit = { source: 'custom' | 'official' | 'litellm' | 'demo'; vendor?: string; price: Price }
export function findEntry(model: string): { vendor: string; entry: ModelPriceEntry } | undefined                    // 不变
export function litellmEntryFor(model: string): LitellmEntry | undefined                                             // 不变
export function litellmVendorView(vendorId: string): LitellmVendorView                                               // 不再返回 others
export function outputLimitFor(model: string): OutputLimit | undefined   // output-limit.ts；OutputLimit = { maxOutputTokens; source: 'custom' | 'official' | 'litellm' | 'demo' }
export function contextWindowFor(model: string): ContextWindow | undefined   // context-window.ts；ContextWindow = { contextWindow; source: 'custom' | 'official' | 'litellm' | 'demo' }
export function effectiveContextWindowFor(model: string, narrowTo200k?: boolean): number | undefined                 // 语义不变
export function officialEffortsFor(model: string, protocol: EffortProtocol): ModelEffortSpec | undefined             // efforts.ts
export function customEffortsFor(model: string, protocol: EffortProtocol): ModelPriceCustomEfforts | undefined
export function effortsFor(model: string, protocol: EffortProtocol): EffortOptions                                  // 见 model-price-manual-values-efforts.md 的「一个模型在一种协议下的档位」
export interface Price { input?: number; output?: number; cacheRead?: number; cacheWrite5m?: number; cacheWrite1h?: number; tiers?: ModelPriceTier[] }   // types.ts；没有哪一档适用时用无分档单价，没有无分档单价就是未知
export function ratesFor(price: Price, promptTokens: number, at: number): PriceRates | undefined                    // 选档：按提示 token 与请求时间选；没有适用档位也没有无分档单价时 undefined
export function headlineRates(price: Price): PriceRates | undefined                                                 // 有无分档单价取它，否则取第一档
```

| 字段 | 手填 | 官方 | LiteLLM |
|---|---|---|---|
| 最大输出 | `custom.maxOutputTokens` | `entry.maxOutputTokens` | `litellm.maxOutputTokens` |
| 上下文长度 | `custom.contextWindow` | `entry.contextWindow` | `litellm.contextWindow` |
| 无分档单价 5 项 | `custom.<字段>` | `entry.<字段>` | `litellm.<字段>`（输入输出成对才有） |
| 档位单价 5 项 | `custom.tiers[id].<字段>` | `entry.tiers[id].rates.<字段>` | 见下 |

- 档位结构按「官方 → LiteLLM」取（MODEL-44）：官方条目有档位用官方的，没有用 LiteLLM 的；手填不改档位结构。
- 官方有条目且有档位：档内单价只取「手填 → 官方档」，LiteLLM 不补档内单价。
- 官方有条目但没有档位、LiteLLM 有档位（最多两档：基础档、超过阈值的长提示档）：基础档逐字段取「手填 → 官方无分档单价 → LiteLLM 第一档」，手填记在 `custom.tiers['prompt:0']` 下；其余档取「手填 → LiteLLM 该档」。
- 官方模型表里没有这个型号：整条用 LiteLLM，没有手填值。
- `PriceHit.source`：`input` 或 `output`（无分档或第一档）有手填 → `custom`；否则官方有条目 → `official`；否则 LiteLLM 有 → `litellm`；否则演示表有 → `demo`。`ModelPriceInfo.source` 沿用 `'custom' | 'builtin' | 'litellm'`，`custom` 的含义改为「手填」。
- 查不到（官方没有、LiteLLM 没有成对单价、演示表也没有）→ `priceFor` 返回 `undefined`；最大输出、上下文长度四处都没有 → `undefined`：不能发送，没有全局默认值。

## 选档与计价

- `costOfUsage(price, usage, at)`：`at` 是这次请求第一次发给上游的时刻（epoch ms），必填，没有「现在」这种默认值。
- 提示 token = `inputTokens + cacheReadTokens + cacheWriteTokens`；提示长度档取 `from ≤ p < to` 的那一档。
- 时间档：用 `Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(at))` 换算出定价时区的星期与当天分钟数，按顺序取第一个「星期匹配且 `start ≤ t < end`」的档，都不匹配取 `otherwise` 档；法定节假日不做判断，落在星期与时间窗内就按这一档。
- 都没有适用档位：有无分档单价就用它，没有则这次花费未知（`costOfUsage` 返回 `undefined`，界面显示「未知单价」），不借用别的档；档内某项单价缺失而该种 token 有用量 → `undefined`（现状不变）。
- 倍率：`resolvePriceForModel` 对无分档单价与每一档的每一项都乘分组倍率（手填值也乘，MODEL-3），`base` 是不乘倍率的整份 `Price`；`costOf(price, input, output)` 改用 `headlineRates`。
- `at` 的取法：`agent/turn/response.ts` 用这次模型调用发起请求的时刻（上限纠正后的重试沿用第一次）；`workstation/modelProxy.ts`、`gateway/proxy.ts`、`host/compaction.ts`、`wiki.ts` 在发请求前取 `Date.now()`；`model-routing.ts`、`host/turns.ts` 的估算与 `host/usage.ts` 的展示检查用 `Date.now()`。
- `ModelInfo.longContext` = `{ threshold?, timeTiers? }`：`threshold` = 价格里第一个 `from > 0` 的提示长度档的 `from`，`timeTiers: true` = 价格里有时间段档，没有就不带；会话菜单在「200K」旁注明「超过 N token 的提示按更高的价格计费」/「高峰与低谷价格不同」（MODEL-26）。已记账的花费不重算（MODEL-7）。

## 错误文案

每个「未知」有两种文案（MODEL-2 / 17 / 23），两句不互相引用；`lookup.ts` 的 `missingPriceMessage(model, inTable)` 按 `findEntry(model)` 是否找到给出对应的一句。

| 未知项 | 模型在官方模型表里 | 模型不在官方模型表里 |
|---|---|---|
| 单价 | `模型 ${model} 的单价未知，无法发送请求。请到「模型价格」页为这个模型手填单价。` | `模型 ${model} 的单价未知，无法发送请求。它不在官方模型表里，请到「模型价格」页刷新对应厂商的官方数据；官方页面上没有这个型号时无法使用（「模型价格」页没有这一行，手填不到）。` |
| 输出上限 | `模型 ${model} 的单次输出上限未知，无法发送请求。请到「模型价格」页为这个模型手填「最大输出」。` | `模型 ${model} 的单次输出上限未知，无法发送请求。它不在官方模型表里，请到「模型价格」页刷新对应厂商的官方数据；官方页面上没有这个型号时无法使用（「模型价格」页没有这一行，手填不到）。` |
| 上下文长度 | `模型 ${model} 的上下文长度未知，无法发送请求。请到「模型价格」页为这个模型手填「上下文长度」。` | `模型 ${model} 的上下文长度未知，无法发送请求。它不在官方模型表里，请到「模型价格」页刷新对应厂商的官方数据；官方页面上没有这个型号时无法使用（「模型价格」页没有这一行，手填不到）。` |

- 档位名不合法：`档位名只能由小写字母、数字、_、- 组成，以字母或数字开头，最长 32 个字符`；预设形状与协议不符：`预设「x」是 OpenAI 形状，不能用在 Anthropic 协议下`（反过来同理）；预算缺失：`预设「x」的档位 y 没有预算`。
- 表外型号手填：`表里没有模型 ${model}，表外型号不能在价格页手填`；预设不存在：`预设不存在`（404）；手填与预设的其它校验、冲突未选、预览过期、选择与预览不一致：见 `model-price-manual-values-api.md` 的「REST」「刷新预览与写入」。
- 档位数据不满足不变量：`第 N 条规则：模型 X 的档位 …（原因）`，整次刷新失败，已有数据保留（不变量见 `model-price-manual-values-data.md` 的「官方模型表 v8」）。

## 要删掉的东西

**服务端**（路径都在 `packages/server/src/` 下）：

| 文件 | 删掉什么 |
|---|---|
| `model/defaults.ts`、`model/lookup.ts` | `defaults.ts` 整个文件（`DEFAULT_MAX_OUTPUT_TOKENS`）及 `model/index.ts`、`model/output-limit.ts` 里的导出；`priceFor` 的 `customPrices` 参数、`toPrice` 的 `longPrompt` 转换、`litellmVendorView` 的 `others` |
| `model/output-limit.ts`、`model/context-window.ts` | `inheritedOutputLimitFor`、`InheritedOutputLimit`、`inheritedContextWindowFor`、`InheritedContextWindow`；两个文件 `source` 里的 `'group'`，以及 `output-limit.ts` 里的 `'default'` |
| `model/types.ts`、`usage.ts`、`model/fields.ts`、`merge.ts`、`normalize.ts`、`validate.ts`、`parse/*` | `Price.longPrompt`；`scalePrice` / `costOfUsage` 里对 `longPrompt` 的处理；这些文件里的 `longPrompt`（换成 `tiers`） |
| `config.ts`、`types.ts` | `recordOutputLimit`、分组与账号的 `price` / `modelCapabilities` 读写、`normalizePrice`、`normalizeModelCapabilities`；`StoredProfileGroup.price` / `.modelCapabilities`、`StoredProfile.price` / `.modelCapabilities` |
| `providers/capabilities.ts` | 内置能力表与按型号名判断请求形状的全部：`ANTHROPIC_EFFORTS`、`ADAPTIVE_EFFORTS`、`OPENAI_REASONING`、`OPENAI_MINIMAL`、`GEMINI_EFFORTS`、`GROK_MINI`、`GROK_REASONING`、`LABELS`、`EffortStyle`、`styleFor`、`labelFor`、内部 `effortsFor`、`defaultEffortsForKind`、`providerEffortsFor`、`builtinCapabilities`、`overrideFor`、`resolveEfforts`、`adaptiveEfforts`、`adaptiveDefaultEffort`、`adaptiveCanDisable`、`openaiReasoningEffort`、`parseClaudeModel`、`claudeThinkingMode`、`CLAUDE_MODEL`、`ANTHROPIC_THINKING_BUDGETS`；只留 `applyModelCapabilities`（去掉 `overrides` 参数）与 `reasoningReplayFor` |
| `providers/anthropic.ts`、`openai.ts`、`models.ts` | `supportsThinking`、`hasOverride`、对 `capabilities.ts` 的导入、按型号名决定 adaptive / budget 的分支；`openaiReasoningEffort` 与 `max` / `xhigh` 降成 `high` 的映射；`providerCapabilities` 里按协议补档位的分支 |
| `agent/turn/{route,request-build}.ts`、`host/{usage,handoff,sessions,compaction}.ts`、`model-routing.ts`、`context.ts` | 传 `modelCapabilities` / `price` 的参数（`estimateBreakdown` 的 `capabilityOverrides`） |
| `agent/turn/response.ts`、`workstation/modelProxy.ts`、`routes/profiles.ts` | `recordOutputLimit`、`notifyProfilesChanged`、旧提示文字、`store.recordOutputLimit`；转发 `price` / `modelCapabilities` 的代码 |
| `host/helpers.ts`、`host/sessions.ts`、`providers/types.ts` | 会话 `effort` 的七个名字白名单（`EFFORTS` 与创建、改设置、补丁三处校验）改为档位名规则；`StreamRequest.effort` 改用 `ModelEffortLevel`。自动化、评审、子代理、定时任务里选档位的下拉仍是这七个名字，不用改 |

**界面**（路径都在 `packages/web/src/` 下）：

| 文件 | 删掉什么 |
|---|---|
| `components/settings/profiles/PriceOverrides.tsx`、`GroupEditor.tsx` | `PriceOverrides.tsx` 整个文件；`GroupEditor.tsx` 的「自定义单价」区、每个模型的「输出上限」「上下文长度」输入、`price` / `caps` 状态与拉取继承值的逻辑 |
| `components/settings/profiles/shared.ts`、`ProfilesSection.tsx` | `GroupDraft.price` / `.modelCapabilities`、`PriceMap`、`groupDraftOf` / `groupInputOf` / `profileInputOf` 里对应的字段；透传 `price` / `modelCapabilities` 的代码 |
| `components/settings/ModelPricesSection.tsx` | 「只在 LiteLLM 里有的型号」区块（`data-litellm-others`）、最大输出的「默认」标记与 `data-max-output-default`、`table.defaultMaxOutputTokens`；`longPrompt` 单行改为多行档位 |
| `lib/modelPrices.ts` | `resolveRate` / `resolveMaxOutput` / `resolveContextWindow` 改为手填优先（`ValueSource` 增加 `'custom'`） |
| `lib/effort.ts`、`components/composer/{useComposerModelControls,ModelMenu}.tsx`、`components/chat/ContextMeter.tsx` | `offlineEffortsFor` 及其使用；读 `modelCapabilities` / `inherited*` 的代码；`EFFORTS` 只用于排序，`EFFORT_LABEL` 只用于六个官方名字与 `off` 的显示名，其它名字原样显示；`nearestEffort`、`loadLastEffort` 接受任意档位名 |
| 「只用 200K」这个说法 | 会话菜单与分组编辑「新会话默认」的可见文案改为「200K」，提到它的注释、测试断言、e2e 与文档一并改。基线位置（行号会漂移，以文字为准）：`packages/protocol/src/model.ts:11,189`、`packages/server/src/host/usage.ts:175`、`host/sessions.ts:797,806,814`、`host/compaction.ts:30`、`context.ts:51`、`types.ts:63`、`model/context-window.ts:3,18,45`（以上注释）、`packages/web/src/components/composer/ModelMenu.tsx:369`（文案）与 `:71,76,143`（注释）、`components/settings/profiles/GroupEditor.tsx:565`（文案）、`profiles/shared.ts:75`、`components/composer/ComposerProps.ts:31,34`（注释）、`packages/server/test/context-length.acceptance.test.ts`、`context.test.ts`、`e2e/regression/model-accounts.mjs`、`e2e/regression/lib/seeds.mjs`、`docs/features/model-accounts.md:54,55,57`、`docs/architecture.md:208` |

**测试、脚本与文档**：

| 文件 | 改什么 |
|---|---|
| `packages/server/test/` | 用 `modelCapabilities` / `price` / `defaultMaxOutputTokens` / `longPrompt` 做夹具或断言的文件：`context-length.acceptance.test.ts`、`output-limit.acceptance.test.ts`、`model-pricing.acceptance.test.ts`、`model-table.acceptance.test.ts`、`third-party-model-data.acceptance.test.ts`、`thinking-effort.acceptance.test.ts`、`model-map.acceptance.test.ts`、`lines.acceptance.test.ts`、`turns.acceptance.test.ts`、`send-while-running.acceptance.test.ts`、`send-while-running.extra.test.ts`、`turn-stats.test.ts`、`model-families.test.ts`、`model-prices.test.ts`、`model-pages-values.test.ts`、`pricing.test.ts`、`model-routing.test.ts`、`agent-turn.test.ts`、`session-usage.test.ts`、`user-usage.test.ts`、`context.test.ts`、`line-replace-context.test.ts`、`history-replay.acceptance.test.ts`、`truncation-history.test.ts`、`demo-output-limit.test.ts`、`effort-fallback.test.ts`、`anthropic-thinking.test.ts`、`capabilities-endpoint.test.ts`、`account-profiles.test.ts`、`profile-input.test.ts`、`profile-keys.test.ts`、`profile-change-event.test.ts`、`capabilities.test.ts`（内置能力表的单测，整体重写）。其中 `capabilities.test.ts`、`model-families.test.ts`、`capabilities-endpoint.test.ts`、`anthropic-thinking.test.ts`、`effort-fallback.test.ts`、`model-map.acceptance.test.ts`、`output-limit.acceptance.test.ts` 依赖内置能力表或按型号名判断形状，按 `model-price-manual-values-efforts.md` 的「下发与发送」改写或删掉。实现者不改验收测试（`*.acceptance.test.ts`）的断言，由验收测试作者改并登记豁免 |
| `e2e/regression/model-accounts.mjs`、`e2e/regression/conversation.mjs` | 自定义单价、输出上限输入、`defaultMaxOutputTokens`、`data-max-output-default`、思考档位断言；「上游拒绝输出上限」一段不再写进分组，改为提示去价格页手填 |
| `scripts/model-table-snapshot.mjs`、`scripts/governed.json` | 快照脚本随解析器更新；`governed.json` 的 `model-capabilities`、`model-efforts`、`context-length`、`model-prices`、`output-limit` 五条 `note` 改为新顺序；`model-prices` 增加 `model-prices-custom.json` 的登记；`model-efforts` 的 `home` 与 `exceptions`（`packages/web/src/lib/effort.ts` 的离线兜底）随内置能力表删除而调整。实现者不改 `scripts/governed.json` 与 `scripts/product-commit-waivers.json`，在回复里给出要改的文字 |
| 文档（协调者合入时更新） | `docs/architecture.md`（`src/model/` 一行、「改模型能力/思考强度」「改官方模型表」两行）、`docs/features/model-accounts.md`（自定义单价、上下文长度来源、分段价）、`docs/features/routing.md`（价格来源、规则种类）、`docs/HANDOFF.md` |

## 验收口径

验收测试与 e2e 由验收测试作者按规格与这四份契约写，实现者只保证自己名下的单元测试通过；每个子代理提交前跑 `node scripts/check.mjs --changed`，全量检查由协调者在打包前跑一次；测试 Host 用 `TANDEM_HOME=/tmp/xxx` 与独立端口，不碰 `~/.tandem`。

## 文件所有权

P 先合入协议类型，其余四人按契约里的函数签名并行；共享文件只有一个人改。

| 角色 | 拥有的文件 |
|---|---|
| **P 协议** | `packages/protocol/src/model.ts`、`model-prices.ts`，以及放宽 `effort` 类型要动的 `conversation.ts`、`session-tree.ts`、`automation.ts`、`automation-board.ts`、`exec-changes.ts`、`host-projects.ts`、`transport-model-proxy.ts`（都在 `packages/protocol/src/`） |
| **S1 取值链与数据** | `packages/server/src/model/**`（含 `parse/`、`seed.generated.ts`、`litellm.generated.ts`、`presets.generated.ts`、新增 `presets.ts`、`conflicts.ts`、`demo.ts`、`index.ts`）、`packages/server/src/usage.ts`、`scripts/model-table-snapshot.mjs` |
| **S2 路由、分组配置与调用方** | `packages/server/src/routes/model-prices.ts`、`routes/effort-presets.ts`（新增）、`server.ts`（只加路由注册）、`routes/models.ts`、`routes/profiles.ts`、`config.ts`、`types.ts`、`host.ts`、`host/{usage,handoff,sessions,compaction,turns,helpers}.ts`、`agent/turn/{route,request,request-build,response,context}.ts`、`context.ts`、`model-routing.ts`、`gateway/proxy.ts`、`wiki.ts`、`workstation/modelProxy.ts`、`demo/manager.ts`（都在 `packages/server/src/`） |
| **S3 provider 与上游规则** | `packages/server/src/providers/**`（`capabilities.ts`、`anthropic.ts`、`openai.ts`、`models.ts`、`output-limit.ts`、`types.ts`、`workstation.ts`、`complete.ts`） |
| **W 界面** | `packages/web/src/lib/{api,modelPrices,modelPrices.test,effort,newSessionPick}.ts`、`components/settings/ModelPricesSection.tsx`、`components/settings/` 下新增的格子 / 档位 / 预设组件、`components/settings/profiles/{GroupEditor,PriceOverrides,shared}.tsx/.ts`、`components/settings/ProfilesSection.tsx`、`components/settings/DivisionRoutingSection.tsx`、`components/ui/InlineEdit.tsx`（新增）、`components/session/SessionRow.tsx`、`components/NewSessionDialog.tsx`、`components/Composer.tsx`、`components/composer/{ModelMenu,ComposerFooter,ComposerProps,useComposerStore,useComposerModelControls}.tsx/.ts`、`components/chat/ContextMeter.tsx` |
| **T 验收测试** | `packages/server/test/*.acceptance.test.ts`、新增的验收测试、`e2e/regression/model-accounts.mjs`、`e2e/regression/conversation.mjs` |
| **协调者** | `scripts/governed.json`、`scripts/product-commit-waivers.json`、`docs/**`、合入与删除这四份契约 |

- S2、S3、W 只用 P 的类型和「取值链」的函数签名，不等 S1 实现完；S1 改导出签名要先告知协调者。
- S1 负责让 `seed.generated.ts` 成为 v8 形状：能抓页面的厂商用 `scripts/model-table-snapshot.mjs` 重新生成；抓不到的厂商按 v7 快照机械转换（`longPrompt: { threshold, rates }` → `tiers: [prompt:0→threshold（无分档那组单价）, prompt:threshold→（rates）]`），并在回复里写明哪些厂商是抓来的、哪些是转换的。
- S3 的 `applyModelCapabilities` 与两个 provider 的发送依赖 S1 的 `effortsFor` / `effortToSend`（见 `model-price-manual-values-efforts.md` 的「下发与发送」）；S2 的能力缓存键依赖 S1 的 `valueRevision()`（手填值文件与预设文件两个 `revision` 拼成的字符串，任一写盘后变化），预设路由依赖 S1 的 `presetTable` / `createPreset` / `updatePreset` / `deletePreset`，刷新与写入路由依赖 S1 的 `remoteValuesBefore` / `previewConflicts` / `resolveConflicts`（见 `model-price-manual-values-api.md` 的「刷新预览与写入」）。

## 已知取舍

- 手填值挂在「模型 + 字段 + 档位 id」上。远端把某一档的起点改了（`prompt:512000` 变成 `prompt:256000`）或把分档模型改成不分档时，旧格子在新数据里不存在：手填值留在文件里、不生效、预览里不提；「清空手填值」会把它们一并清掉。官方有档位时，档内单价不由 LiteLLM 按字段补。
- 预设迁移只在升级后第一次载入做一次（见 `model-price-manual-values-efforts.md` 的「预设迁移」）：之后用户清掉或改掉的预设不会被重新选上；表外型号与旧规则认不出的型号没有预设，不显示思考强度。迁移只选预设，旧表里逐型号的差异（哪些 adaptive 型号带「关」、Sonnet 4.6 没有 xhigh、个别型号的默认档）不迁移，档位以预设为准。
- 预设不带默认档：选了预设、官方也没有默认档、用户也没手填默认档时，下拉停在「—」，会话菜单显示「未选」，发送时不发思考参数（预算形状下等于不思考）。
- 没有预设形状时，`off` 只会让产品不发 `output_config.effort` / `reasoning_effort`；自适应思考的型号要真的关掉思考，得选 `anthropic-adaptive` 预设并新增 `off` 档位（此时发 `thinking: { type: 'disabled' }`）。
- 改 / 删预设后，手填默认档不在档位列表里时不生效、留在文件里，由 `affected` 报给界面（见 `model-price-manual-values-api.md` 的「REST」）；不自动清掉。
- 预览在服务端内存里：进程重启、同一厂商再次刷新、或预览之后手填值被改过，旧预览都作废（409）。
- 版本升到 8 会让现有的 `model-prices.json` 被改名保留并按内置快照重建（用户改过的解析规则与本地刷新出的型号会丢）。主仓目录就是产品所有者的工作站，合入并重启后这件事会发生在他的数据目录里，需要提前告诉他。
