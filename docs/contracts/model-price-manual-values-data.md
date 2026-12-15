# 契约：模型数值改为手填优先（数据）

> 本步骤的契约共四份：总览 `model-price-manual-values.md`、数据（本文）、思考档位与上游规则 `model-price-manual-values-efforts.md`、接口与界面 `model-price-manual-values-api.md`。

## 手填值文件

`model-prices-custom.json` 放在工作站数据目录（与 `model-prices.json` 同级）；不进官方模型表，官方模型表的格式不为手填值改版本。

```ts
// packages/protocol/src/model-prices.ts
export const MODEL_PRICE_CUSTOM_VERSION = 1;
export type ModelValueField = keyof UnitPrice | 'maxOutputTokens' | 'contextWindow';   // 价格页能手填的数值字段
export interface ModelPriceCustomEfforts { presetId?: string; defaultEffort?: ModelEffortLevel; addedLevels?: ModelEffortLevel[] }   // 选中的预设 id；手填默认档（写入时须在当前档位列表里）；新增档位（按添加顺序）
export interface ModelPriceCustomEntry { maxOutputTokens?: number; contextWindow?: number; input?: number; output?: number; cacheRead?: number; cacheWrite5m?: number; cacheWrite1h?: number; tiers?: Record<string, Partial<UnitPrice>>; efforts?: Partial<Record<EffortProtocol, ModelPriceCustomEfforts>> }   // 前两项正整数，单价各项非负有限数；tiers 按档位 id 索引
export interface ModelPriceCustomTable { version: typeof MODEL_PRICE_CUSTOM_VERSION; revision: number; notice?: string; presetMigrated?: true; models: Record<string, ModelPriceCustomEntry> }   // revision 每次写盘 +1（能力缓存键的一部分）；notice = 文件被改名保留时的说明，下一次成功写盘后清空；presetMigrated = 预设迁移已做的标记；models 按官方模型表里的模型名索引（精确同名，小写）
```

- 每个字段可选，缺省 = 这一格没有手填；清空就是删掉这个键，没有「显式清空」这种值。
- 档位名字（`defaultEffort`、`addedLevels`，以及预设的 `levels`）：任意名字，规则 `^[a-z0-9][a-z0-9_-]{0,31}$`——由小写字母、数字、`_`、`-` 组成，以字母或数字开头，最长 32 个字符；`off` 与六个官方名字 `minimal / low / medium / high / xhigh / max` 照旧，其它名字（如 `none`）原样显示、原样发给上游；写入请求里不合规则的名字 → 400，文件里出现不合规则的名字按下面「读不出来」处理。
- 读：文件不存在 → 空表（`revision: 0`）；第一次载入做预设迁移时会写这个文件（见 `model-price-manual-values-efforts.md` 的「预设迁移」）；读不出来、版本不符或任何一格不合法 → 整个文件改名保留为 `model-prices-custom.<unreadable|invalid|vN>-<时间戳>.json`，按空表启动并写 `notice`（页面顶部显示，与官方模型表的 `notice` 同样式），不逐格丢弃、不猜。
- 写：临时文件 + rename（与 `store.ts` 的 `saveVendors` 同样写法），`revision += 1`。
- 查：`customEntryFor(model)` 先按 `findEntry(model)`（原名 / 去日期后缀 / 去 `-latest` 三种写法）找到官方条目，再按条目的模型名取；官方模型表里没有这个型号 → 没有手填值（表外型号不能在价格页手填）。
- 加载入口只有一个：`loadModelPrices(home)`，同时载入 `custom.ts` 的 `loadCustomPrices`。

## 官方模型表 v8

`MODEL_PRICE_TABLE_VERSION` 从 7 升到 8；`longPrompt` 整个删掉，换成 `tiers`。

```ts
// packages/protocol/src/model-prices.ts
export interface PromptPriceTier { kind: 'prompt'; id: string; from: number; to?: number; rates: UnitPrice }   // id = `prompt:<from>`，模型内唯一；提示 token（输入 + 缓存读 + 缓存写）落在 [from, to) 时按 rates 计；to 缺省 = 没有上限；rates 的 input、output 必填
export interface TimePriceTier { kind: 'time'; id: string; label: string; timezone: string; otherwise?: true; windows?: Array<{ start: string; end: string }>; weekdays?: number[]; rates: UnitPrice }   // id = `time:<slug>`（time:peak、time:offpeak），模型内唯一；label = 界面显示的名字（高峰 / 低谷）；timezone = IANA 名（UTC、Asia/Shanghai）；otherwise = 其余时间都按这一档；windows = "HH:MM"，start 含、end 不含，otherwise 档没有；weekdays = 1 周一 … 7 周日，缺省 = 每天
export type ModelPriceTier = PromptPriceTier | TimePriceTier;
export interface ModelPriceEntry { model: string; input?: number; output?: number; cacheRead?: number; cacheWrite5m?: number; cacheWrite1h?: number; tiers?: ModelPriceTier[]; maxOutputTokens?: number; contextWindow?: number; efforts?: Partial<Record<EffortProtocol, ModelEffortSpec>> }   // 单价各项在有分档时都不存在；tiers = 官方页面列出的每一档，与无分档单价二选一
```

不变量（数据文件校验 `validate.ts`、归一 `normalize.ts`、合并 `merge.ts`、解析结果都遵守；违反时解析规则失败，或数据文件按 MODEL-21 重建，不猜）：

- 一个条目要么有完整的无分档 `input` + `output`（缓存各项可选），要么有非空 `tiers` 且没有无分档字段；`tiers` 里各档同为 `prompt` 或同为 `time`，id 唯一。
- 提示长度档：按 `from` 升序；第一档 `from === 0`；相邻档 `tiers[i].to === tiers[i+1].from`；`to > from`；最后一档没有 `to`；`id === 'prompt:' + from`。
- 时间档：恰好一档 `otherwise`；其余档至少一个时间窗，`start` / `end` 是 `HH:MM` 且 `start < end`（不支持跨零点，跨零点的页面由规则拆成两段，拆不出就规则失败）；`timezone` 能被 `Intl.DateTimeFormat` 接受；`weekdays` 是 1–7 的不重复数组。
- 页面列出的档位不满足这些条件时，这条规则失败并写明哪一档、缺什么，不取其中一部分。
- 升级的直接影响：版本号一变，现有的 `model-prices.json`（v7）会被改名保留并按内置快照重建，用户在本地刷新出来的型号与改过的解析规则随之丢失；内置快照 `seed.generated.ts` 必须换成 v8 形状（见 `model-price-manual-values.md` 的「文件所有权」）。

## LiteLLM 条目

`LitellmEntry.longPrompt` 删除，改为 `tiers?: PromptPriceTier[]`。`parseLitellm` 仍按 MODEL-33 只取 `tiered_pricing` 的前两档：条目的无分档单价不变（顶层成对单价，没有时取第一档；缓存价同理）；有两档时写 `tiers`：`prompt:0`（`rates` = 第一档的单价，与无分档单价同一组值）与 `prompt:<range[0]>`（`rates` = 第二档的单价，`to` 缺省）。本地副本 `model-prices-litellm.json` 没有版本号，形状不对时沿用现有的「改用内置快照」。

## 解析规则

数字一律从页面取，规则里不手写数字。

- 提示长度档：`parse/table.ts`（型号格里带档位标记的行）、`parse/markdown-table.ts`（`over N tokens` 行）、`parse/pages.ts`（`Input<=256k` / `256k<Input<=1m` 这类分档区块）、`parse/json.ts`（键从 `longPrompt` 改为 `tiers`）都收全部档位，不再有「还有第 3 档及以后」的 skipped。
- 时间段档：转置表（`html-table` / `markdown-table` 的 `transpose`）现在用 `variant` 选一行，改为能声明多个 variant 各是哪一档（id、label、是否 `otherwise`），并用正则从页面文字取时区、星期与时间窗；正则取不到 → 这条规则失败。语法由 S1 定，定下后回填本节，建议写法：

  ```json
  { "type": "html-table", "url": "…", "table": "table", "nth": 1, "transpose": true, "modelRow": "MODEL", "rows": { "input": "INPUT TOKENS (CACHE MISS)", "…": "…" },
    "timeTiers": { "sentence": "<正则：捕获时区、星期说明与各时间窗>",
      "tiers": [ { "id": "time:peak", "label": "高峰", "variant": "PEAK", "windows": "<正则>", "weekdays": "<正则>" }, { "id": "time:offpeak", "label": "低谷", "variant": "OFF-PEAK", "otherwise": true } ] } }
  ```

- DeepSeek 定价页（2026-12-15）的原句：「Peak hours are 01:00 - 04:00 and 06:00 - 10:00 UTC, Monday through Friday, excluding Chinese public holidays. All other hours are off-peak, including weekends and Chinese public holidays in full.」法定节假日按工作日算（见 `model-price-manual-values.md` 的「选档与计价」）。
- `rules.ts` 的校验拒绝不完整的时间档写法（缺时区、缺时间窗、没有 `otherwise`、id 不以 `time:` 开头等）。
- 多条规则给同一个模型：同一 id 的档位费率不同即失败；不同 id 的档位取并集后再按「官方模型表 v8」的不变量校验；一条规则给无分档单价、另一条给档位即失败。

## 厂商只收自己的模型

`model/` 里新增一张表：厂商 id → 自有型号名的正则（实现时按当前快照里各厂商的型号名核对，确保现有型号都匹配）。刷新时，解析出的型号不匹配该厂商的正则 → 进 `skipped`，原因写 `不是「{厂商}」的模型（厂商页上列出的第三方模型不收）`；厂商 id 没有登记 → 刷新失败，写明 `厂商「x」没有登记自有型号名规则`。已有快照里若已混入第三方型号（如 MiniMax 页上的 DeepSeek-Flash），重新生成快照时去掉。

## 渠道与型号不同家不收

`litellm-parse.ts` 新增「渠道 → 别家型号名前缀」表，按 MODEL-33 只登记 `qwencloud` 与 `dashscope` 两个渠道的 `deepseek` / `glm` / `kimi` 前缀（快照里如 `dashscope/deepseek-v4-flash`、`qwencloud/glm-5.2`、`dashscope/kimi-k3`）；键去掉渠道前缀后的裸名命中前缀的条目在解析时丢弃。`LITELLM_CHANNELS`、`LITELLM_VENDOR_CHANNELS` 与 `litellmEntryFor` 的候选规则不变。

## 分组与账号的新形状

```ts
ProfileGroup      = { id, name, kind?, apiKeyMasked, keys, keyStrategy?, baseUrl?, models, defaultModel, multiplier?, longContext?, fallbackGroupIds?, modelMap? }
ProfileGroupInput = 同上（去掉只读字段）
```

- 删除 `ProfileGroup.price`、`ProfileGroup.modelCapabilities`、`ProfileGroupInput.price`、`ProfileGroupInput.modelCapabilities`，以及账号级 `Profile.modelCapabilities`、`ProfileInput.modelCapabilities` 与服务端 `StoredProfile.modelCapabilities` / `StoredProfileGroup.price` / `StoredProfileGroup.modelCapabilities`；`ModelCapabilities` 类型保留（provider 能力仍用它）。
- 旧数据里的这些字段读时直接丢弃（`config.ts` 构造函数、`normalizeStoredGroups`、`buildGroups` 不再读写），写出时不再包含（`toPublicGroup`、`applyPublicProfiles`、`effectiveProfile`）；`effectiveProfile` 只合并倍率（`groupMultiplier`）与 `modelMap`。
- `config.ts` 的 `recordOutputLimit` 删除；`normalizePrice`、`normalizeModelCapabilities` 没有调用者后删除。

## 演示模型

- `model/demo.ts` 新增内置演示模型表，只有 `demo-model` 与 `demo-backup` 两个名字：上下文长度 32,000、最大输出 8,192、输入输出单价 0。
- 取值链最后一步查这张表（手填 → 官方 → LiteLLM → 演示表），来源在 `OutputLimit.source` / `ContextWindow.source` / `PriceHit.source` 里记为 `demo`，界面标「内置演示」；它是产品内置的常量，不进「模型价格」页、不参与刷新、不能手填、不会被任何刷新覆盖。
- 思考档位：没有档位来源，不显示思考强度。
