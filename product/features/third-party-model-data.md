# 第三方汇总数据（LiteLLM）

> 领域：MODEL
> 状态：已确认（2026-12-14）

手填与官方页面都取不到价格、最大输出或上下文长度时，落到哪里。

意图：手填与官方都没有的字段用第三方汇总数据补上，并且看得出来是它补的；三处都没有就明说，不猜。

必须：
- **MODEL-33** 第三方汇总数据是 LiteLLM 维护的 `model_prices_and_context_window.json`（取 main 分支）。只用其中厂商自有渠道的对话模型条目，渠道与厂商的对应是：Anthropic `anthropic`、OpenAI `openai`、Google `gemini`、DeepSeek `deepseek`、智谱 `zai`、Kimi `moonshot`、通义 `qwencloud` 与 `dashscope`、MiniMax `minimax`；云厂商与中转渠道的条目、对话以外的条目都不用。渠道与型号不是同一家厂商的条目不收（`qwencloud` / `dashscope` 渠道里的 deepseek、glm、kimi 型号）。每个条目提供：输入与输出单价（美元每百万 token，必须成对）、缓存读单价、缓存写单价（5 分钟）、分段价（`tiered_pricing` 的第一档作单价，第二档作超过阈值的单价）、上下文长度（`max_input_tokens`）、最大输出（`max_output_tokens`）与它引用的来源链接。它不提供思考档位。
- **MODEL-34** 单价、缓存单价、最大输出、上下文长度各自按顺序取，先取到的生效：用户在「模型价格」页为这个模型手填的值；官方模型表；LiteLLM。查 LiteLLM 时，候选条目是键名去掉渠道前缀后与模型名相同（忽略大小写）的自有渠道条目，模型名的写法只认三种（原名、去日期后缀、去 `-latest`，MODEL-12）；官方模型表里有这个型号的，候选只限它所属厂商的渠道。候选多于一条时取键名与模型名完全相同的那条；没有就取裸名与模型名本身相同的那条；仍有多条时按 MODEL-33 的渠道顺序取第一条。不按前缀借，也不跨厂商借。
- **MODEL-35** 三个来源都取不到时：单价——这个模型不能发送，发送时报错，写明模型名与补法（到「模型价格」页手填），界面上单价显示为「未知」并给出到「模型价格」页的入口（MODEL-2）；上下文长度——不能发送（MODEL-23）；最大输出——不能发送（MODEL-17）。缓存单价取不到时不影响发送。
- **MODEL-36** LiteLLM 数据随「模型价格」页任一厂商的刷新一起拉取，只保留 MODEL-33 列出的字段，存在工作站数据目录的 `model-prices-litellm.json` 里；安装包自带一份快照，没有本地副本时用它。拉不到时沿用已有的副本，刷新结果里写明原因与所用副本的日期，官方数据照常更新。LiteLLM 的数据不写进官方模型表，也不覆盖官方模型表里的值。
- **MODEL-37** 来自 LiteLLM 的值在界面上标明：「模型价格」页在值的旁边标「LiteLLM」，能看到条目键与它引用的来源链接，页面上写明 LiteLLM 数据的取数日期与文件地址。模型菜单与会话信息里单价、输出上限、上下文长度的来源标注同样有「LiteLLM」。

自由：LiteLLM 标记的样式、错误行的措辞。

验收测试：packages/server/test/third-party-model-data.acceptance.test.ts、[MODEL-33]、[MODEL-34]、[MODEL-35]、[MODEL-36]、[MODEL-37]
