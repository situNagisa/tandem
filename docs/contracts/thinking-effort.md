# 契约：思考档位随模型价格页拉取

规格：`product/features/thinking-effort.md`（MODEL-27…32）。协议类型：`packages/protocol/src/model-prices.ts`
（`EffortProtocol`、`ModelEffortSpec`、`ModelPriceEntry.efforts`、规则类型 `efforts`、`ModelEffortTextItem`）。
验收测试由独立作者先写好，实现者不改。

## 数据

- 条目：`efforts?: { anthropic?: ModelEffortSpec; openai?: ModelEffortSpec }`，
  `ModelEffortSpec = { levels: ReasoningEffort[]; defaultEffort?: ReasoningEffort }`。levels 不含 `off`，按官方页面列出的顺序。
- 规则：`{ url, type: 'efforts', items: [{ protocol, models: string[], field, levels, default? }] }`。

## 解析（`packages/server/src/model/parse/efforts.ts`）

- 跑在 `rule.url` 的响应原文上（与 `text` 规则同一份文本、同一个抓取缓存）；等非 text / efforts 的规则都解析完，
  套用到它们产出的型号。
- 每项依次：
  1. `field`：`new RegExp(field)` 必须在原文里命中，否则失败（页面没写明用这个字段）。
  2. `levels`：第 1 个捕获组；按 `/[\s,/`"、]+/` 切成词，去掉 `and` / `or` / `through` / `to`；剩下的词每个都必须是
     `minimal` / `low` / `medium` / `high` / `xhigh` / `max`，否则失败并写出不认识的词；去重（保留第一次出现）；
     没有档位也失败。
  3. `default`（可省略）：第 1 个捕获组，必须是 levels 之一，否则失败。
  4. `models`：每个通配（`^…$`、`*` → `.*`、忽略大小写，与 `text` 规则相同）都要匹配到至少一个这次刷新产出的型号，
     否则失败。命中的型号全部得到这一项的档位。
  5. 同一型号同一协议被多项给出不同的档位或默认档 → 失败。
- 规则失败 → `refresh.ts` 抛出「第 N 条规则：原因」，整次刷新失败，已有数据保留（与其它规则相同）。

## 合并、预览、写入、校验（`packages/server/src/model/`）

- `fields.ts` 的 `TableEntryFields` 加 `efforts`；`combineRules` 合并 `efforts`（不同规则给出不同值即失败，用
  `stableJson` 比较）；`toEntry` 带上。
- `diffVendor`：`efforts` 变化计入 `fields`（`stableJson` 比较）。
- `normalizeEntry`：保留合法的 `efforts`（协议键只有 anthropic / openai；levels 非空且都是那六个名字；
  `defaultEffort` 在 levels 里）；不合法则丢弃这个字段。`validate.ts` 的 `dataFileProblem` 对不合法形状报错
  （按 MODEL-21 改名保留并重建）。
- `mergeVendorModels` 语义不变（解析结果里出现的字段覆盖，页面没解析到的保留原值）。
- `MODEL_PRICE_TABLE_VERSION` 6 → 7。

## 查询入口（`packages/server/src/model/`，经 `index.ts` 导出）

- `officialEffortsFor(model: string, protocol: EffortProtocol): ModelEffortSpec | undefined`：用 `findEntry` 的三种
  名字写法查；表里没有这个模型或没收录这个协议时返回 undefined。
- `effortProtocolFor(kind: ProviderKind): EffortProtocol | undefined`：`anthropic` → `anthropic`；
  `openai` / `openai-compatible` / `gemini` / `tandem-gateway` → `openai`；`demo` → undefined。

## 能力下发与发送（`packages/server/src/providers/`、`packages/server/src/host/usage.ts`）

- `capabilities.ts`：
  - `applyModelCapabilities(info, kind, overrides, provider?)`：efforts 取 `override ?? official ?? provider ?? builtin`；
    `defaultEffort` 取 `override ?? official ?? provider ?? builtin`；`effortLabels`、`effortNote` 顺序不变
    （官方档位不带 labels）。
  - `resolveEfforts(kind, model, overrides)` 同样插入 official。
  - 调用点把上游声明传进 `provider`：`providers/models.ts` 的 `decorate`（用 `providerCapabilities(item, kind)`）；
    `host/usage.ts` 的 `modelCapabilities`（列表项上已解析的 efforts / effortLabels / defaultEffort / effortNote）。
- `anthropic.ts`：官方 anthropic 档位优先——`officialEffortsFor(model, 'anthropic')` 存在时，`req.effort` 在 levels 里
  才发 `body.output_config = { effort: req.effort }`，不发 `thinking` 字段；不在 levels 里（含 `off`）什么都不发。
  官方档位不存在时走现有逻辑。
- `openai.ts`：`openaiReasoningEffort` 先看官方 openai 档位——存在时原名返回（`max`、`xhigh` 不降成 high），
  不在 levels 里返回 undefined；不存在时走现有逻辑。
- 思考内容回放（`reasoningReplayFor`）这次不改。

## 界面（`packages/web/src/components/settings/ModelPricesSection.tsx`）

- 表格加一列「思考档位」：每行按 anthropic、openai 分别列出档位（默认档标出），都没有时显示「—」。
- 预览里 `fields` 含 `efforts` 时显示档位变化（前后档位）。
- 规则编辑框是 JSON，格式不变。

## 内置快照（`packages/server/src/model/seed.generated.ts`，由 `scripts/model-table-snapshot.mjs` 生成）

- `rules.ts`：`RULE_TYPES` 加 `efforts`，按上面的形状校验（protocol、models 非空数组；field / levels / default 是合法
  正则；levels / default 至少一个捕获组）。
- MiniMax 加两条 `efforts` 规则（URL 用 `.md` 版本），DeepSeek 加一条；抓取验证后写入快照，不手填。
  下面是正则的 JSON 写法（已在官方页面上验证命中）：
  - MiniMax anthropic：`url` `https://platform.minimax.io/docs/api-reference/text-anthropic-api.md`；
    `field` `"output_config\\.effort"`；
    `levels` `"[Tt]hinking depth; accepts ((?:`[a-z]+`(?:,\\s+(?:and\\s+)?)?)+)"`；
    `default` `"both default to `([a-z]+)` when omitted"`；`models` `["minimax-m4", "minimax-m3.1-flash"]`。
  - MiniMax openai：`url` `https://platform.minimax.io/docs/api-reference/text-openai-api.md`；
    `field` `"reasoning_effort"`；levels、default、models 同上。
  - DeepSeek（一条规则两项）：`url` `https://api-docs.deepseek.com/guides/thinking_mode.md`；
    `models` `["deepseek-*"]`；`default` `"default effort being `([a-z]+)`"`；
    openai 项 `field` `"reasoning_effort\": \""`、`levels` `"reasoning_effort\": \"([a-z/]+)\""`；
    anthropic 项 `field` `"output_config\": [{]\"effort\":"`、`levels` `"output_config\": [{]\"effort\": \"([a-z/]+)\""`。
  - 预期结果：minimax-m4 / minimax-m3.1-flash 两种协议都是 low / medium / high / xhigh / max，默认 max；
    deepseek-flash / deepseek-v4-pro 两种协议都是 low / high / max，默认 high；minimax-m3 没有档位。

## 治理登记

- `scripts/governed.json` 的 `model-efforts` 概念：note 改成四个来源的顺序。

## 不改

- 内置能力表（`styleFor` 等）保留，排在最后。
- 四处都没有档位时 `efforts` 为空数组，菜单不显示思考强度（不显示「未知」）。
- 不收录「关」；分组编辑不加思考档位的界面入口。

## 文件所有权（并行实现者按此划分）

- A（服务端 model/）：`packages/server/src/model/**`、`scripts/model-table-snapshot.mjs`。
- B（服务端 providers/）：`packages/server/src/providers/**`、`packages/server/src/host/usage.ts`。
- C（界面）：`packages/web/src/**`。
