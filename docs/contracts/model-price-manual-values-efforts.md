# 契约：模型数值改为手填优先（思考档位与上游规则）

> 本步骤的契约共四份：总览 `model-price-manual-values.md`、数据 `model-price-manual-values-data.md`、思考档位与上游规则（本文）、接口与界面 `model-price-manual-values-api.md`。

取值链（MODEL-27）：手填（预设 / 新增档位）→ 官方模型表 → 上游模型列表接口声明的；三处都没有就不显示思考强度，模型照常可以发送。产品不按型号名或协议猜档位，也不按型号名猜请求形状。

## 预设

预设 = 名字 + 请求形状 + 档位列表 + 各档的显示名（预算形状再加每档的 token 预算）；随安装自带初始内容，之后存在工作站数据里，用户可以增删改查。

```ts
// packages/protocol/src/model-prices.ts
export type ModelEffortShape = 'anthropic-budget' | 'anthropic-adaptive' | 'openai';   // 请求形状：决定档位发在哪个字段、这份预设能在哪种协议下用
export interface ModelEffortPreset { id: string; name: string; shape: ModelEffortShape; levels: ModelEffortLevel[]; labels: Partial<Record<ModelEffortLevel, string>>; budgets?: Partial<Record<ModelEffortLevel, number>> }   // id 稳定，初始七份用现表里的名字，用户新增的由服务端生成；name 去空白后非空、不超过 40 字；levels 非空、不重复，每项符合档位名规则；labels 的键必须在 levels 里，值非空、不超过 40 字；budgets 只给 anthropic-budget，off 没有预算
export interface ModelEffortPresetInput { name: string; shape: ModelEffortShape; levels: ModelEffortLevel[]; labels?: Partial<Record<ModelEffortLevel, string>>; budgets?: Partial<Record<ModelEffortLevel, number>> }
```

- 形状决定协议：`anthropic-budget` 与 `anthropic-adaptive` 只能在 Anthropic 兼容协议下用，`openai` 只能在 OpenAI 兼容协议下用；「选择预设」只列形状与当前协议相符的预设，给模型选形状不符的预设 → 400。
- 预算：`anthropic-budget` 形状的预设里每个不是 `off` 的档位都要有预算（正整数）；其它形状的预设不带 `budgets`（带了 → 400）。
- 存储：工作站数据目录的 `model-effort-presets.json`，形状 `{ version: 1, revision, presets }`（`revision` 每次写盘 +1）；文件不存在时按内置初始内容建立并写盘；读不出来或形状不对时改名保留（`model-effort-presets.<unreadable|invalid>-<时间戳>.json`）、按初始内容重建，并在 `GET /api/model-prices` 的 `presetNotice` 里说明；文件存在而清单为空就是空（用户删光了不再补回）。
- 内置初始内容（`model/presets.generated.ts`），档位与显示名与原内置能力表逐项一致，预算取原 `ANTHROPIC_THINKING_BUDGETS` 的值：

| id = 初始 name | shape | levels | labels | budgets |
|---|---|---|---|---|
| anthropic | anthropic-budget | off, low, medium, high, max | 关；低 · 2K；中 · 8K；高 · 16K；最高 · 32K | low 2048；medium 8192；high 16384；max 32000 |
| anthropic-adaptive | anthropic-adaptive | low, medium, high, xhigh, max | 低 · low；中 · medium；高 · high；超高 · xhigh；最高 · max | — |
| openai-minimal | openai | minimal, low, medium, high | 极低 · minimal；低 · low；中 · medium；高 · high | — |
| openai-reasoning | openai | low, medium, high | 低 · low；中 · medium；高 · high | — |
| gemini | openai | low, medium, high | （没有） | — |
| grok-mini | openai | low, high | 低 · low；高 · high | — |
| grok | openai | low, medium, high | 低 · low；中 · medium；高 · high | — |

- 预设不带默认档；给模型选预设时按「模型 × 协议」记在 `ModelPriceCustomEfforts.presetId`。
- 改预设：引用它的模型立刻跟着变；删预设：同时清掉引用它的 `presetId`；两种操作都在响应里给出受影响的模型（见 `model-price-manual-values-api.md` 的「REST」），界面把它们列在价格页顶部，不静默。
- 载入入口是 `loadModelPrices(home)`；查询与写入函数：`presetTable()`、`createPreset(input)`、`updatePreset(id, patch)`、`deletePreset(id)`。

## 预设迁移

升级后第一次载入（`loadModelPrices(home)`）时做一次：给官方模型表里的每个型号、每种协议按旧规则选一份预设，写进手填值文件的 `efforts[协议].presetId`，并在手填值文件里记下标记 `presetMigrated: true`（字段见 `model-price-manual-values-data.md` 的「手填值文件」）；标记存在就不再做，用户清掉或改掉的预设不会被重新选上。只认官方模型表里的型号，表外型号不选。

| 协议 | 型号 | 预设 |
|---|---|---|
| Anthropic | Claude 4.7 及以后 | `anthropic-adaptive` |
| Anthropic | Claude 3.7–4.6 | `anthropic` |
| OpenAI | Claude 3.7 及以后（旧规则认不出的更早的 Claude 不选） | `openai-reasoning` |
| OpenAI | gpt-5 及以后 | `openai-minimal` |
| OpenAI | o 系列 | `openai-reasoning` |
| OpenAI | grok-3-mini | `grok-mini` |
| OpenAI | grok-4 | `grok` |
| OpenAI | gemini-2.5 / gemini-3，且在官方模型表里属于 `gemini` 厂商（旧规则要求账号种类是 gemini；迁移按协议做、没有账号种类，用厂商代替这个条件） | `gemini` |
| 两种协议 | 其余 | 不选 |

- 判断写成 `model/` 里一段明确的型号名判断（`model/preset-migration.ts` 的 `presetForMigratedModel(model, protocol, vendorId)`），不依赖已删除的内置能力表。
- 核对：已按现表（原 `styleFor`）对内置快照的 159 个型号、两种协议核过，上表与旧规则逐型号一致（Anthropic：13 个 `anthropic-adaptive`、8 个 `anthropic`；OpenAI：31 个 `openai-reasoning`、35 个 `openai-minimal`、9 个 `gemini`）。换快照或改写判断后要再核一遍，结果与上表不一致的以旧规则为准，并在回复里列出。
- 迁移只选预设，不迁移旧表里逐型号的差异（哪些 adaptive 型号带「关」、Sonnet 4.6 没有 xhigh、个别型号的默认档）；迁移后档位以预设为准。

## 一个模型在一种协议下的档位

```ts
export interface EffortOptions { levels: ModelEffortLevel[]; defaultEffort?: ModelEffortLevel; manualDefault?: ModelEffortLevel; labels?: Partial<Record<ModelEffortLevel, string>>; presetId?: string; shape?: ModelEffortShape; budgets?: Partial<Record<ModelEffortLevel, number>>; custom: boolean }
```

`levels`：档位列表，空数组 = 手填与官方都没有给出档位；`defaultEffort`：手填默认档 ?? 官方默认档（后者须仍在 `levels` 里），只用于显示；`manualDefault`：手填默认档，发送时只有它会被当作会话没选时的档位；`labels`：各档显示名，只来自预设；`presetId` / `shape` / `budgets`：选中的预设与它的形状、预算；`custom`：选了预设或新增了档位。

- 选了预设：`levels` = 预设的档位（按预设顺序）+ 不在预设里的新增档位（按添加顺序），官方档位不再并入；没选预设：`levels` = 官方档位（按官方顺序）+ 新增档位。
- 手填默认档不在 `levels` 里（改 / 删预设之后）→ 不生效：`manualDefault` 与 `defaultEffort` 都不取它，按没有手填处理，值留在文件里（见 `model-price-manual-values.md` 的「已知取舍」）。
- 官方模型表里没有这个型号：没有手填值（表外型号不能选预设、加档位、设默认档）；预设 id 指向不存在的预设（删除时会清，不应出现）→ 按没选处理。
- 「自定义」标记：选了预设、新增了档位，或手填默认档与官方默认档不同。

## 下发与发送

能力下发（`applyModelCapabilities(info, kind, provider?)`，协议由 `effortProtocolFor(kind)` 得出）：

- `effortsFor(model, protocol).levels` 非空 → `info.efforts` 用它，`info.effortLabels` 用预设的显示名（有预设时），`info.defaultEffort` = 手填默认档 ?? 官方默认档（仍在 `levels` 里时） ?? 上游声明的默认档，都没有就不返回。
- 为空 → `info.efforts` 取上游声明的（`provider?.efforts`；`[]` 表示明确不支持），`effortLabels` / `defaultEffort` / `effortNote` 同取上游声明的。
- 三处都没有 → 不返回 `efforts` 与 `defaultEffort`，界面不显示思考强度。
- 上游声明（`providers/models.ts` 的 `providerCapabilities`）只认两类：明确的档位列表（`efforts` / `reasoning_efforts`、`capabilities.effort.levels`）和明确的「不支持」（`supported === false` → `[]`）；只声明「支持」而不给档位列表的（`thinking.supported === true`、`supported_parameters` 含 `reasoning_effort` / `reasoning`）不补任何档位，不显示思考强度，模型照常可以发送。

发送（`providers/anthropic.ts`、`providers/openai.ts`）——发在哪个字段由形状决定，不再看型号名：

```ts
// model/efforts.ts
export interface EffortSend { level: ModelEffortLevel; shape?: ModelEffortShape; budget?: number }
export function effortToSend(model: string, protocol: EffortProtocol, sessionEffort?: ModelEffortLevel): EffortSend | undefined   // 这次要发的档位：会话选的（须在列表里）→ 手填默认档（须在列表里）→ undefined（不发）
```

- `effortsFor(model, protocol).levels` 非空：`send = effortToSend(model, protocol, req.effort)`；`send` 为 `undefined` → 不发思考参数，否则按下表按 `send.shape` 发送。
- `levels` 为空：上游声明了档位列表且 `req.effort` 在里面 → 按协议发送（Anthropic `output_config.effort`；OpenAI `reasoning_effort`），原名；否则不发。
- 会话没选档位（`req.effort` 缺省）：有手填默认档 → 按它发送；没有手填默认档 → 不发思考参数，由上游用它的官方默认（MODEL-31）。官方默认档不再由产品发出去。
- `L` 是档位名，按原名发（`max` / `xhigh` 不降成 `high`）；新增的档位名同样原样发。

| 形状 | 怎么来的 | `L` 不是 `off` | `L` 是 `off` |
|---|---|---|---|
| `anthropic-budget` | 选中的预设 | `thinking: { type: 'enabled', budget_tokens }`；预算 = 预设里这一档的 `budgets[L]`，新增档位没有预算时用 1024；夹在 1024 与 `max_tokens − 1` 之间 | 不发 |
| `anthropic-adaptive` | 选中的预设 | `thinking: { type: 'adaptive', display: 'summarized' }` + `output_config: { effort: L }` | `thinking: { type: 'disabled' }` |
| 无形状（Anthropic 协议） | 官方模型表或上游声明 | `output_config: { effort: L }`，不发 `thinking`（MODEL-28） | 不发 |
| `openai` | 选中的预设 | `reasoning_effort: L` | 不发 |
| 无形状（OpenAI 协议） | 官方模型表或上游声明 | `reasoning_effort: L` | 不发 |

现有三条 fallback 不变：预算形状被上游拒绝后改发 adaptive、思考参数被拒后去掉重试一次并提示、上限纠正后重新夹预算。

## 上游报错的解析规则列表

```ts
// providers/output-limit.ts
export interface UpstreamLimitRule { name: string; pattern: RegExp }   // 第 1 个捕获组 = 上游给出的最大值
export const UPSTREAM_LIMIT_RULES: readonly UpstreamLimitRule[] = [ /* 三条现状规则：anthropic-max-tokens（max_tokens: N > M, which is the maximum allowed）、openai-completion-tokens（supports at most N completion tokens）、deepseek-valid-range（the valid range of max_tokens is [1, N]） */ ];
export function correctionMaxTokens(text: string): { name: string; maxTokens: number } | undefined
```

认得出（且给出的值比请求的小）→ 按上游的值重试一次（现有 fallback 不变），本轮出一次会话提示（见 `model-price-manual-values-api.md` 的「会话提示」），**不落盘**；认不出 → 上游的错误原样显示。`StreamResult.limitCorrected` 保留（只用于本轮提示）。
