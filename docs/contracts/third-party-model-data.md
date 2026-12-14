# 契约：第三方汇总数据 LiteLLM（MODEL-33…37）

规格：`product/features/third-party-model-data.md`（MODEL-33…37）、`pricing.md`（MODEL-1/2/3/5/6）、`output-limit.md`（MODEL-17/19）、`context-length.md`（MODEL-23）。

协议类型已在本分支：`LitellmEntry` / `LitellmTable` / `LitellmVendorView`、`ModelPricePreview.litellm?`、`ModelPriceInfo.source` 加 `'litellm'`、`ModelPriceInfo.officialInput/officialOutput` 改名 `baseInput/baseOutput`、`ModelInfo` 的 `contextWindowSource` / `maxOutputTokensSource` / `inheritedMaxOutputTokensSource` 加 `'litellm'`、`officialContextWindow` 换成 `inheritedContextWindow(+Source)`。实现完成后由协调者把 `ModelPricePreview.litellm` 改成必填。

## 1. 数据与文件

- 取数地址：`https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json`（跟 main）。
- 本地副本：工作站数据目录下的 `model-prices-litellm.json`，内容是 `LitellmTable`（`{ url, fetchedAt, entries }`）。不设格式版本、不重建：文件读不出来或形状不对时改用内置快照，不改动原文件。
- 内置快照：`packages/server/src/model/litellm.generated.ts`，导出 `LITELLM_SNAPSHOT: LitellmTable`；由 `node scripts/model-table-snapshot.mjs --litellm` 生成（抓取地址 → 同一套解析 → 写文件），不手填数字。
- 官方模型表 `model-prices.json` 不变（格式版本仍是 7）；LiteLLM 的数据不写进去。

## 2. 条目映射（MODEL-33）

`model/litellm-parse.ts` 的 `parseLitellm(raw: unknown): LitellmEntry[]`（由 `model/litellm.ts` 再导出）只保留同时满足以下条件的条目，其余丢弃：

- `mode === 'chat'`；
- `litellm_provider` 属于自有渠道：`anthropic`、`openai`、`gemini`、`deepseek`、`zai`、`moonshot`、`qwencloud`、`dashscope`、`minimax`；
- 键去掉渠道前缀（最后一个 `/` 之前）并转小写后是合法模型名（`isValidModelName`）；键原样保留。

字段（LiteLLM 的美元/token × 1e6）：

| LiteLLM 字段 | `LitellmEntry` | 规则 |
|---|---|---|
| `input_cost_per_token`、`output_cost_per_token` | `input`、`output` | 两个都是有限数才写；只有一半时两个都不写 |
| `cache_read_input_token_cost`，没有则 `explicit_cache_read_input_token_cost` | `cacheRead` | 有限数才写 |
| `cache_creation_input_token_cost` | `cacheWrite5m` | 有限数才写 |
| `tiered_pricing` | 单价与 `longPrompt` | 顶层没有成对单价时用第一档；`tiered_pricing[1]` 有成对单价时写 `longPrompt = { threshold: range[0], rates }`，rates 取该档的四个单价 |
| `max_input_tokens` | `contextWindow` | 正整数才写 |
| `max_output_tokens` | `maxOutputTokens` | 正整数才写（与上下文相等也写） |
| `source` | `source` | http(s) 链接才写 |

不收：1 小时缓存写、`deprecation_date`、`max_tokens`、思考档位。输出顺序按文件里的键顺序。

## 3. 匹配（MODEL-34）

`litellmEntryFor(model: string): LitellmEntry | undefined`

1. 渠道范围：官方模型表里有这个型号（`findEntry`）时只限它所属厂商的渠道——`anthropic→anthropic`、`openai→openai`、`gemini→gemini`、`deepseek→deepseek`、`glm→zai`、`kimi→moonshot`、`qwen→qwencloud、dashscope`、`minimax→minimax`；表里没有这个型号时是全部自有渠道。
2. 候选：条目的裸名（键去掉最后一个 `/` 之前的前缀，转小写）等于 `modelNameVariants(model)` 之一。
3. 候选多于一条时取按下面顺序排第一的那条：① 键与模型名完全相同；② 裸名等于模型名本身（不是去日期或去 `-latest` 的变体）；③ 渠道顺序（`anthropic`、`openai`、`gemini`、`deepseek`、`zai`、`moonshot`、`qwencloud`、`dashscope`、`minimax`）；④ 键的字典序。

候选为空就是没有：不按前缀借，不跨厂商借。

## 4. 查询入口（都在 `packages/server/src/model/`，从 `model/index.ts` 导出）

| 入口 | 改成 |
|---|---|
| `priceFor(model, customPrices?)`（`lookup.ts`，取代 `officialPriceFor`） | 返回 `{ source: 'custom' \| 'official' \| 'litellm'; vendor?: string; price: Price } \| undefined`。顺序：分组自定义单价（`customPrices` 的键按 `normalizeModel` 后命中 `modelNameVariants`，同 `usage.ts` 现状；原样返回，不合并）→ 官方模型表条目 → LiteLLM 条目（有 `input` 与 `output` 才算）。单价按字段合并，不是整条替换：官方有条目时 `input`/`output` 用官方的（`source: 'official'`），`cacheRead`、`cacheWrite5m`、`longPrompt` 官方有就用官方的，官方没有而 LiteLLM 条目有时用 LiteLLM 的；官方没有这个型号时才整条用 LiteLLM 的（`source: 'litellm'`）。`vendor`：官方是厂商 id，LiteLLM 是渠道名，自定义没有。 |
| `outputLimitFor` / `inheritedOutputLimitFor` | 分组 → 官方 `maxOutputTokens` → LiteLLM `maxOutputTokens` → 全局默认值（模型在官方或 LiteLLM 任一处有条目时；两处都没有 → `undefined`）。来源加 `'litellm'`。 |
| `contextWindowFor` / `inheritedContextWindowFor` | 分组 → 官方 → LiteLLM；都没有 → `undefined`。 |
| `missingPriceMessage(model)`（新） | `模型 ${model} 的单价未知，无法发送请求。请到「模型价格」页刷新该厂商的官方数据，或在分组里为这个模型设置单价。` |

`usage.ts` 的 `resolvePriceForModel(profile, model)` 改为调用 `priceFor(model, profile?.price)`：自定义单价原样；官方与 LiteLLM 的单价乘分组倍率（缺省 1），倍率不为 1 时在 `base` 里带上未乘倍率的单价。`ResolvedPrice.source` 加 `'litellm'`，`ResolvedPrice.official` 改名 `base`。`priceForModel`、`priceInfoFor`、`costOfUsage` 的签名不变。

## 5. 发送前与路由

- `agent/turn/route.ts`：在输出上限、上下文长度两项检查之后加第三项——`priceFor(model, profile.price)` 为空时 `ctx.reason = 'error'`、`ctx.errorText = missingPriceMessage(model)`、`return { kind: 'break' }`。
- `model-routing.ts`：按 `meta.contextWindow === undefined` 排除候选的三处（约 284、291、524 行）同样排除 `meta.price === undefined` 的候选。
- 压缩（`host/compaction.ts`）、网关透传（`gateway/proxy.ts`、`workstation/modelProxy.ts`）不改。

## 6. 能力接口（`providers/capabilities.ts`）

`contextWindow(+Source)`、`inheritedContextWindow(+Source)`、`maxOutputTokens(+Source)`、`inheritedMaxOutputTokens(+Source)` 都来自第 4 节的入口；`longContext` 的分段阈值用 `priceFor(info.id)?.price.longPrompt?.threshold`。思考档位不变（LiteLLM 不提供）。

## 7. 载入、刷新与接口

- `loadModelPrices(home)` 同时载入 LiteLLM 副本（`loadLitellm(home)`：本地副本 → 内置快照）。
- `refreshLitellm(url = LITELLM_URL): Promise<{ url: string; fetchedAt: string; error?: string }>`：抓取（60 秒超时，走工作站同一套代理设置）→ `parseLitellm` → 写 `<数据目录>/model-prices-litellm.json` → 换成当前副本。抓取或解析失败时不抛，沿用已有副本，`error` 写原因；解析出 0 条按失败处理。
- 刷新路由 `POST /api/model-prices/vendors/:id/refresh`：先 `await refreshLitellm()`，再 `refreshVendorPrices(id)` 按规则抓官方页面（任何一条失败照旧整次失败），预览的 `litellm` 写 `{ url, fetchedAt, error? }`。`refreshVendorPrices` 只管官方规则，不拉 LiteLLM。
- 新接口 `GET /api/model-prices/litellm?vendorId=<id>` → `LitellmVendorView`；厂商不存在返回 404。`matches`：官方表里这个厂商的每个型号名 → `litellmEntryFor(型号名)`，查不到的不出现。`others`：这个厂商的渠道里、官方表里没有同名型号（裸名忽略大小写）的条目，按裸名排序，同名只留渠道顺序靠前的一条。

## 8. 界面（`packages/web/src`）

- 模型价格页：选中厂商时取 `GET /api/model-prices/litellm?vendorId=`。官方表某一行里官方没有、LiteLLM 有的值显示 LiteLLM 的值并标「LiteLLM」，标上能看到条目键与它的来源链接；页面写明 LiteLLM 数据的取数日期与文件地址；`others` 折叠列出。最大输出官方与 LiteLLM 都没有时仍显示默认值并标「默认」。刷新预览里显示 `litellm.error`（没拉到、沿用某日副本）。
- 模型菜单与会话信息：输出上限、上下文长度的来源标注用 `limitSourceLabel`（已有「LiteLLM」）；单价来源是 LiteLLM 时前缀显示「LiteLLM 参考价 · 」，倍率说明里的「官方 $X」按来源换成「LiteLLM $X」；单价未知时照旧显示「未知」并给「设置单价」入口。

## 9. 不做

不把 LiteLLM 的数据写进官方模型表或内置官方快照；不按前缀或跨厂商借；不用云厂商与中转渠道的条目；不定时拉取（只在刷新时拉）；不给 LiteLLM 加思考档位；不改官方规则的失败语义。

## 10. 文件所有权

- A：`packages/server/src/model/**`、`scripts/model-table-snapshot.mjs`。
- B：`packages/server/src/providers/**`、`packages/server/src/host/**`、`packages/server/src/usage.ts`、`packages/server/src/agent/**`、`packages/server/src/model-routing.ts`、`packages/server/src/routes/**`。
- C：`packages/web/src/**`。
- `packages/protocol/**`、`product/**`、`scripts/governed.json` 只由协调者改。

## 11. 测试

验收测试 `packages/server/test/third-party-model-data.acceptance.test.ts`（新建，已登记在规格里）；现有测试按新的来源与字段更新。
