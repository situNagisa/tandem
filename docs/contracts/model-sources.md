# 官方模型表：七家都从原厂官方页面取（契约）

规格：`product/features/pricing.md`（MODEL-5/6/21）、`product/features/output-limit.md`、`product/features/context-length.md`。产品所有者 2026-12-01 定：七家都只用原厂官方页面，不用第三方数据。规则的配置形式属于规格里的「自由」，下面第五、六节是协调者定的形状与行为，验收测试与实现都以它为准。

## 一、现状（2026-12-01，在用户同一网络下用刷新的同一套代码实测）

| 厂商 | 现有规则 | 刷新结果 |
|---|---|---|
| Anthropic | `platform.claude.com/llms-full.txt` 两张 markdown 表 | 21 个型号，单价、上下文、最大输出齐全 |
| DeepSeek | `api-docs.deepseek.com/quick_start/pricing` 转置表 | 2 个型号，三项齐全 |
| 智谱 | `docs.z.ai` 定价页与总览页的 html 表 | 17 个型号，9 个有上下文，最大输出 0 个 |
| Kimi | `platform.kimi.ai/docs/pricing/chat` 页面脚本里的表 | 6 个型号，只有单价 |
| 通义 | `help.aliyun.com/zh/model-studio/models` html 表 | 失败：页面是脚本渲染，正文里没有表 |
| OpenAI | `developers.openai.com/api/docs/pricing` | 失败：HTTP 403（浏览器请求头也一样，边缘拒绝） |
| Gemini | `ai.google.dev/gemini-api/docs/pricing` | 失败：Google 的域名网络层连不上 |

OpenAI、Gemini 打不开的原因在工作站：产品所有者的 Windows 开着系统代理（本机 7897 端口），WSL 把它同步成工作站进程里的 `HTTP_PROXY` / `HTTPS_PROXY` / `NO_PROXY`，浏览器走它所以能打开；工作站的 Node `fetch` 不读这些变量，直连就被拒（403）或不通。经这个代理两家官方页面都是 200。工作站对外请求走系统代理是另一项工作（`packages/server/src/net/`）；这一项在开发和生成快照时给进程加 `NODE_OPTIONS=--use-env-proxy` 与这三个变量。

## 二、各厂商官方在哪里公布、页面的形状

- **通义**：`help.aliyun.com/zh/model-studio/llms.txt` 逐个列出每个型号的 `.md` 页；型号页里「上下文限制」是横向键值表（`参数|值|参数|值`，如「最大输出长度 | 131072」「上下文长度 | 1000000」），「模型价格」是 `计费项|价格|单位`，按地域分区、有阶梯，中文站是人民币。国际站 `www.alibabacloud.com/help/en/model-studio/<型号>.md` 结构相同、美元。产品的单价是美元（`ModelPriceEntry` 注释），只能取国际站。
- **智谱**：最大输出在每个型号页的卡片（`> [card] Maximum Output Tokens` 下一段 `128K`）；GLM-5.3 写在正文句子里；上下文在总览页表格（含折叠区）与型号页卡片。`pricing.md` 的 markdown 表能取单价，但解析出的模型名把点换成连字符（`glm-5-3`），与现有的 `glm-5.3` 合并不上。
- **Kimi**：上下文写在定价页正文（「All K3 series models support a 1,048,576-token context window」「All K2 series … 262,144-token」）；最大输出写在 API 参考 `docs/api/chat.md` 的 `max_completion_tokens` 说明里（K3 系列最多 1048576），K2 系列没有公布。
- **OpenAI**：官方文档站全部 403。微软的 Azure OpenAI 官方模型页 `learn.microsoft.com/en-us/azure/ai-foundry/openai/concepts/models` 可访问，有 12 张 `Model ID | … | Context Window | Max Output Tokens` 表共 40 行（型号带日期与 Preview/Retired 后缀；上下文格写成 `1,050,000 Input: 922,000 Output: 128,000`）；Azure 定价页的价格由脚本填充，正文没有数字。
- **Gemini**：Google 的所有文档域名网络层不通，Google 没有官方文档的源码仓库。

## 三、第三方汇总数据（不用；调查时的核对结果）

| 来源 | 可达 | 内容 | 更新 | 许可 |
|---|---|---|---|---|
| LiteLLM `model_prices_and_context_window.json`（GitHub raw 与 jsDelivr） | 200，约 5MB，7000 多条 | `max_input_tokens`、`max_output_tokens`、每 token 美元单价、缓存单价，按 `litellm_provider` 分 | 一小时多次提交 | MIT |
| models.dev `api.json` | 200，约 6.6MB | `limit.context/output`、`cost.*` | 只有型号级更新日期 | 未找到许可证 |
| OpenRouter 模型接口 | 连不上 | — | — | — |

与原厂核对（抽查）：Anthropic、Kimi 的单价与上下文、最大输出，LiteLLM 与原厂一致；智谱的单价 LiteLLM 与原厂一致（models.dev 不一致，像人民币折算）；OpenAI 的上下文与最大输出，LiteLLM、models.dev 与微软文档一致（LiteLLM 的 `max_input_tokens` 是输入上限 922,000，不是上下文 1,050,000）；通义的单价各来源按地域不同。

## 四、目标（刷新后，经系统代理）

| 厂商 | 来源 | 刷新后要有 |
|---|---|---|
| Anthropic、DeepSeek | 现有规则 | 不变 |
| 智谱 | `docs.z.ai` | 单价（现有规则）；每个型号的上下文与最大输出（型号页的卡片或句子） |
| Kimi | `platform.kimi.ai` | 单价（现有规则）；上下文（定价页句子）；最大输出（API 参考的句子，官方没写的系列没有） |
| 通义 | 国际站 `www.alibabacloud.com/help/en/model-studio/`（美元） | 单价（国际站按地域分价时取 China (Beijing) 地域）；上下文；最大输出 |
| OpenAI | `developers.openai.com` | 单价；上下文；最大输出 |
| Gemini | `ai.google.dev`（会跳到 `aistudio.google.com`） | 单价；上下文；最大输出 |

官方没有公布的数值就没有这个字段（显示「未知」）；不从别的型号、第三方或同系列推断。官方页面按系列写的数值（「All K3 series models support …」）在规则里写明适用的型号名通配，按官方原话套用到这些型号。

## 五、规则的两种新形状（`packages/protocol/src/model-prices.ts` 的 `ModelPriceRule`，`url` 与 `until` 照旧是公共字段）

```ts
| {
    /** 逐个型号页：在 url（索引页）的正文里按 link 收集型号页地址，逐页按标签取值。 */
    type: 'pages';
    /** 型号页地址的正则（JavaScript 语法）；相对地址按索引页补全，重复的只抓一次。 */
    link: string;
    /** 型号名取自：link 的第 1 个捕获组，或型号页的第一个标题。 */
    model: 'link' | 'title';
    /** 字段 → 型号页上的标签文字（包含即可）。值取：同一行里标签右边那一格；「标签: 值」同一行冒号后；或卡片标题（`> [card] 标签`）下面的那一段。 */
    fields: Partial<Record<ModelTableField, string>>;
    /** 只在型号页里这段文字之后找（如某个地域的价格区块）；页里没有这段文字时，这一页的字段都按缺失处理。 */
    after?: string;
  }
| {
    /** 正文里的句子：每项用 pattern 的第 1 个捕获组取一个数，套用到型号名匹配 models 通配（`*` 匹配任意字符）的型号。 */
    type: 'text';
    items: Array<{ field: ModelTableField; pattern: string; models: string }>;
  }
```

数值的写法沿用现有解析（`1M`、`128K`、`1,048,576`、`$2.5 / 1M tokens`）。现有的 html-table / markdown-table 若要支持 OpenAI、Gemini 页面（表头文字不同、一格里写了多个数），在现有形状里扩展，写进规则的注释。

## 六、行为

1. 逐页抓取：并发不超过 4；某一页 HTTP 非 2xx 或超时，重试一次仍失败，这条规则失败，错误写明规则序号与那一页的地址，已有数据不变（MODEL-6）。
2. 型号页里找不到某个字段的标签：这个型号没有这个字段，列入预览的「跳过」，原因写明页面地址与没找到的标签。
3. 句子规则：pattern 在页面里没匹配到，或 models 通配没有匹配到这次刷新里这个厂商的任何型号，这条规则失败并写明是哪一项。通配只匹配这次刷新中其它规则产出的型号。
4. 型号名与厂商官方 API 的 id 一致（如 `glm-5.3`、`claude-opus-4-5`、`qwen-max`）；同一厂商各条规则产出的同一个型号合并成一行。型号名的规范化只在 `packages/server/src/model/model-name.ts`。
5. 生成快照：`node scripts/model-table-snapshot.mjs` 七家都成功，快照里每家的型号与官方页面一致，字段按第四节。
6. 数据文件的格式版本（`MODEL_PRICE_TABLE_VERSION`）提到 4：规则有了新形状，已有数据文件里存的是旧规则；按 MODEL-21 原文件改名保留、按新快照重建，「模型价格」页顶部写明这件事。

## 七、验收（`packages/server/test/model-table.acceptance.test.ts` 新增用例，名字带 [MODEL-6]，用本地 HTTP 夹具）

- 逐个型号页：索引页里有 3 个型号页的链接（相对、绝对各有，另有 1 个重复）；三页分别用键值表、卡片、「标签: 值」给出上下文与最大输出 → 预览里三个型号都带两项；`model: 'link'` 与 `'title'` 各验一次。
- 一个型号页返回 404 → 刷新失败，错误里有规则序号与那一页的地址；数据文件不变。
- 某页没有最大输出的标签 → 这个型号没有 `maxOutputTokens`，`skipped` 里有它与原因。
- `after`：页里有两个地域的价格区块，取 `after` 之后的那一块。
- 句子：价格规则产出 `kimi-k3`、`kimi-k3.1-pro`、`kimi-k2.6`，句子「All K3 series models support a 1,048,576-token context window」配 `kimi-k3*` → 前两个带上下文，第三个不带；句子不在页面里 → 规则失败；通配匹配不到 → 规则失败。
- 合并：表格规则产出 `glm-5.3`，型号页标题「GLM-5.3」→ 合并成一行，两边的字段都在。

## 八、另记

另记（属于第 6 步计价）：DeepSeek 官方有高峰、低谷两档价，现在的规则只取高峰价，低谷时段的花费按高峰价记。
