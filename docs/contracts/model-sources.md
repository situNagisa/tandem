# 官方模型表的数据来源（调查结论，待产品所有者定来源）

规格：`product/features/pricing.md`（MODEL-5/6/21）、`product/features/output-limit.md`、`product/features/context-length.md`。规则的配置形式属于规格里的「自由」；用不用第三方数据、规格里「价格必须来自厂商官方」要不要改，等产品所有者定。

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

刷新请求不走代理（Node 的 `fetch` 不读代理环境变量，环境里也没有代理）。

## 二、各厂商官方在哪里公布、页面的形状

- **通义**：`help.aliyun.com/zh/model-studio/llms.txt` 逐个列出每个型号的 `.md` 页；型号页里「上下文限制」是横向键值表（`参数|值|参数|值`，如「最大输出长度 | 131072」「上下文长度 | 1000000」），「模型价格」是 `计费项|价格|单位`，按地域分区、有阶梯，中文站是人民币。国际站 `www.alibabacloud.com/help/en/model-studio/<型号>.md` 结构相同、美元。产品的单价是美元（`ModelPriceEntry` 注释），只能取国际站。
- **智谱**：最大输出在每个型号页的卡片（`> [card] Maximum Output Tokens` 下一段 `128K`）；GLM-5.3 写在正文句子里；上下文在总览页表格（含折叠区）与型号页卡片。`pricing.md` 的 markdown 表能取单价，但解析出的模型名把点换成连字符（`glm-5-3`），与现有的 `glm-5.3` 合并不上。
- **Kimi**：上下文写在定价页正文（「All K3 series models support a 1,048,576-token context window」「All K2 series … 262,144-token」）；最大输出写在 API 参考 `docs/api/chat.md` 的 `max_completion_tokens` 说明里（K3 系列最多 1048576），K2 系列没有公布。
- **OpenAI**：官方文档站全部 403。微软的 Azure OpenAI 官方模型页 `learn.microsoft.com/en-us/azure/ai-foundry/openai/concepts/models` 可访问，有 12 张 `Model ID | … | Context Window | Max Output Tokens` 表共 40 行（型号带日期与 Preview/Retired 后缀；上下文格写成 `1,050,000 Input: 922,000 Output: 128,000`）；Azure 定价页的价格由脚本填充，正文没有数字。
- **Gemini**：Google 的所有文档域名网络层不通，Google 没有官方文档的源码仓库。

## 三、第三方汇总数据

| 来源 | 可达 | 内容 | 更新 | 许可 |
|---|---|---|---|---|
| LiteLLM `model_prices_and_context_window.json`（GitHub raw 与 jsDelivr） | 200，约 5MB，7000 多条 | `max_input_tokens`、`max_output_tokens`、每 token 美元单价、缓存单价，按 `litellm_provider` 分 | 一小时多次提交 | MIT |
| models.dev `api.json` | 200，约 6.6MB | `limit.context/output`、`cost.*` | 只有型号级更新日期 | 未找到许可证 |
| OpenRouter 模型接口 | 连不上 | — | — | — |

与原厂核对（抽查）：Anthropic、Kimi 的单价与上下文、最大输出，LiteLLM 与原厂一致；智谱的单价 LiteLLM 与原厂一致（models.dev 不一致，像人民币折算）；OpenAI 的上下文与最大输出，LiteLLM、models.dev 与微软文档一致（LiteLLM 的 `max_input_tokens` 是输入上限 922,000，不是上下文 1,050,000）；通义的单价各来源按地域不同。

## 四、待产品所有者定

OpenAI、Gemini 打不开时用什么；能打开的通义、Kimi、智谱是只用原厂（需要给规则加「逐个型号页按标签取值」「按句子取值」两种取法），还是也改用第三方。定了之后在这里补模型、规则形状、行为与验收。

另记（属于第 6 步计价）：DeepSeek 官方有高峰、低谷两档价，现在的规则只取高峰价，低谷时段的花费按高峰价记。
