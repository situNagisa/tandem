# 账号与模型（设置）

> 更新：2026-11-26。设计原则见 [design.md](../design.md) 的 P21；根因见 [feedback-ledger.md](../feedback-ledger.md) 的 R59/R60/R42/R43/R37/R72/R81。协议字段见 `packages/protocol/src/index.ts`。

## 归属：工作站账号级（反馈12#01 · R59）

- 模型账号（provider 账号、分组、Key、分组倍率、模型勾选）属于**登录的工作站账号**，与具体主机无关。设置 → 账号与模型在所有主机上显示同一份数据，不随「当前主机」变化。
- Key **只加密保存在工作站**：`workstation/profiles.json`（AES-256-GCM，0600），密钥单独放 `workstation/profiles.key`（0600）。主机只同步元数据与 `apiKeyMasked`，任何主机本地文件都没有 Key 明文。
- 主机上的 agent 发起模型请求时，直接调用工作站进程内的模型账号入口（`workstation/bridge.ts`：`profileId/分组/模型/消息/工具` → 真实 Key 调上游 → `block_start/text/tool_input/rate_limit/effort_dropped/done/error`），不签名、不转发。主机回放为原有 provider 回调，所以 UI、工具循环、用量显示都不变。
- 同组多 Key 的故障切换、冷却、额度头解析都在工作站完成；`done` 事件带 `keyId/costUsd`，工作站按账号 + 主机记账到 `workstation/model-usage.json`。
- 不做旧数据搬迁：主机上下文都是工作站进程内新建的，模型账号只在工作站账号级存储里。主机上下文的 `/api/profiles` 返回 410，客户端直接调用 `/api/workstation/profiles`。
- 共享主机：被授权人在该主机上开会话时使用**自己的**账号级模型账号；会话记录 `workspaceAccountId`，模型请求按发起人账号取 Key。管理员也看不到他人 Key 明文（只有掩码）。
- 调试版调试账号自动带一个 `demo` 演示模型账号（不需要 Key）。

设置页实现：登录后 `ProfilesSection` / `KeysPanel` 直接调用 `/api/workstation/profiles*`；`appStore.refreshProfiles` 也从工作站拉取并同步到所有主机运行时缓存。

账号对应一个 Base URL，下面可有多个分组（各自协议与 Key），会话按所选分组运行。

## 账号余额查询（反馈14#08 · R60）

- 每个模型账号可选余额查询：`auto` 只按 baseUrl 自动识别已知平台（OpenRouter / DeepSeek / Moonshot / New API·One API / OpenAI Billing），识别不了就关闭；也可显式选平台或填自定义 GET URL + 金额 JSON 路径（如 `data.balance`），可选币种与低余额阈值。
- 查询由**工作站用该账号的 Key** 发起（Key 不出工作站），结果缓存 5 分钟；打开账号设置或模型菜单时读取缓存/触发查询，点设置页刷新按钮强制重查；不后台轮询。
- 账号设置列表显示「余额 $12.34」（查询失败显示「—」并用 tooltip 说明原因）；模型菜单账号行小字显示余额；低于阈值标警告色。
- 解析：OpenRouter `/api/v1/credits`（credits−usage）、DeepSeek `/user/balance`（`balance_infos[0].total_balance`）、Moonshot `/v1/users/me/balance`（`data.available_balance`）、New API `/api/user/self`（quota/500000）、OpenAI `/dashboard/billing/subscription` 或 `/dashboard/billing/credit_grants`。单测 `packages/server/test/balance.test.ts`（mock fetch）；e2e `workstation-check.mjs` 用 mock 平台验证显示/缓存/刷新。

## 编辑时保护 Key（反馈10#05 / R42）

- 分组编辑界面的「分组 Key」：已有 Key 显示为可点击的掩码按钮（`[data-group-key-mask]`，如 `sk-5****c106`；沿用账号 Key 时显示「沿用账号 Key」）。点掩码进入输入状态（聚焦的密码框 + 显示/隐藏），回车或点旁边的确认才把新 Key 写进编辑器草稿（掩码变成新 Key 的掩码）；Esc 或点到 Key 编辑区外放弃，原 Key 不变。新建分组直接显示输入框。
- 保存时 Key 未修改就不发送 `apiKey`；客户端也永远不会把掩码当明文回传。服务端 `ProfileStore.update` / `buildKeys` 对缺省、空字符串、看起来像掩码（含 `****` / `••••`）的 key 一律保留原值；删除 Key 走分组行里的删除按钮。
- Key 按 `id` 保留未重传的 `apiKey`，改分组其余字段不会丢 Key。Secrets 编辑的值默认为空、留空不改；MCP 的环境变量由 Host 原样返回，编辑不会丢。
- 账号展开后每个分组行是单行：分组名、协议、Key 掩码与状态，行尾铅笔 / 测试 / 删除。铅笔打开该分组的分组编辑界面（`GroupEditor`，与账号编辑里同一个组件），只含分组级内容；保存只替换这一个分组（同账号其它分组与账号设置原样带回），成功后刷新列表、关闭编辑界面并提示，不进入账号的「下一步 / 保存账号」。每个分组只显示一个 Key（反馈1323#02）：没有拖动、故障切换、轮询、添加 Key 与 Key/模型数量。协议与存储仍支持同组多 Key，旧数据里多余的 Key 在显示的那个之外保留、不显示也不删除，服务端照旧可用于故障切换。验证：回归 `[MODEL-14]` / `[MODEL-15]` / `[MODEL-16]`。

## 拉取模型默认只勾选最新一代（反馈10#04 / R43）

- 「自动拉取模型」后按厂商/系列解析模型名：去掉日期快照（`YYYYMMDD` / `YYYY-MM-DD`），把字母部分作为系列、数字部分作为版本。同系列取版本号最大的一代；同版本同时有别名与日期快照时取别名，两个快照取日期更新的；完全判断不出系列/版本（如 `deepseek-chat`）的默认不勾选。
- 用户手动勾选/取消过之后再次拉取：保留原来的选择，只对本次新出现的模型应用「最新一代」规则。没手动改过时，再次拉取会按规则重新收敛。
- 实现：`packages/web/src/lib/modelSelection.ts`（`identifyModel` / `isNewerModel` / `selectLatestModels` / `mergeFetchedSelection`），单测 `modelSelection.test.ts` 覆盖截图里的 claude 系列、别名优先、快照排序与合并规则。

## 下拉与候选列表（反馈10#06 / R37、R01）

- 所有下拉都走 `ui/MenuSelect`（设置里的 `Controls.Select` 也是它的包装）；可输入 + 候选的模型 ID 输入走 `ui/Combobox`（分组自定义单价、预算按模型）：点输入框一次就展开候选（触发器自身的点击/焦点不算点到层外），选中后收起并把焦点还给输入框。
- `scripts/ui-audit.mjs` 新增 `native-datalist`、`native-input-list`，与既有的 `native-select` 一样在 `ui/` 以外直接失败，不设白名单例外。

## 额度交接与预算阻止（反馈0220#02 / R72）

- 交接卡（`components/chat/HandoffCard.tsx`）第一个动作是「继续使用当前分组」：服务端 `chooseHandoff('continue')` 把该原因记进会话级 `handoffBypass` 并继续当前回合；本会话同类提醒不再拦截，冷却中的 Key 也直接重试（`keyCandidates({ includeCooling })`），直到上游返回额度错误才结束（同一原因单轮最多重试 3 次）。
- 设置 → 通用 → 额度交接的「默认策略」可选 `off`（关闭）：服务端 `triggerHandoff` 不建卡、不等待，回合直接跑完；关闭后冷却 Key 同样直接重试。预测性提醒 `forecast` 默认只写一条提示行，不停回合。
- 预算规则（设置 → 预算）：每条规则可单独停用/删除，`blockingRule` 只看启用且达到 100% 的规则，所以停用/删除后新请求不再被阻止（单测 `budgets`）。预算阻止命中时同样先给交接卡；选「继续使用当前分组」后本会话预算阻止不再拦（`assertBudget` 读 `handoffBypass`）。
- 验证：单测 `packages/server/test/handoff.test.ts`、`budgets.test.ts`；回归「反馈0220#02：额度将尽时可继续使用当前分组跑完本轮」「反馈0220#02：关闭额度交接后不再出现交接卡」。

## 长上下文（1M）开关（2026-11-13 · R81）

- 能力表 `providers/capabilities.ts` 的 `claudeLongContext` 按型号给出上下文：原生 1M（Opus 4.7+、Sonnet 5+、Haiku 5.5、Fable/Mythos 5+）默认 1M、无需 beta；Opus 4.6 / Sonnet 4.6 默认 200K，切 1M 时 Anthropic 协议加 `anthropic-beta: context-1m-2025-08-07`（Claude Code 的 `[1m]` 变体等价物，账号/分组能力覆盖可改 beta）；Sonnet 4.5 及以前只有 200K（其 1M beta 已退役）。
- 会话级「上下文：200K / 1M」在模型菜单（思考强度下方），只对支持 1M 的型号显示，选择写入会话 `longContext`。新会话按分组设置「新会话上下文」（跟随模型 / 200K / 1M）默认；未设置时按型号能力。创建后修改走 `PATCH /api/sessions/:id`。
- 开关只改本地预算：上下文卡分母、自动压缩阈值、压缩输入都按有效窗口计算；原生 1M 型号切到 200K 不发任何请求参数。经 OpenAI 兼容协议访问 Claude 时不加 Anthropic beta 头，默认按 200K 保守处理、可手动切 1M，菜单与上下文面板注明「由中转决定」。
- 上下文快照里的分母只在会话变化时更新，读取与下发时按当前型号能力与会话 `longContext` 重算并回写（`sessions.ts` 的 `withLiveWindow`），升级前落库的旧快照打开即按当前窗口显示。
- Haiku 5.5 按单次请求的提示 token 数分段计价：不超过 100K 用低价档，超过 100K 整条请求用高价档（输入 0.5 / 输出 2.5 美元每百万 token），上下文面板同时显示提示。
- provider 返回的 `contextWindow` 仍优先：比 1M 小的窗口把默认改成 200K，但仍可手动切 1M。
- 验证：单测 `capabilities`、`context`、`anthropic-long-context`；回归「1M 上下文开关按型号能力显示，切换后上下文卡分母变化」「旧上下文快照的分母按当前型号与 1M 开关实时计算」。
- 单次输出上限（模型一次回复最多输出多少 token）与上下文窗口同级，见 [output-limit.md](output-limit.md)。

## 模型映射表（MODEL-9…13）

- 每个分组可存一张模型映射表 `modelMap`（模型名 → 发给上游的模型 id），与 `models` 无关，表里没有的模型原样发送。键值都 trim，空键空值丢弃；不传 `groups` 时保留原表，传了就整体替换。`effectiveProfile` 把所选分组的 `modelMap` 合并进运行时 profile（只设映射表、不移动计价/能力判断）：`resolvePriceForModel`、`builtinCapabilities`/`applyModelCapabilities`、会话与用量明细仍然只看模型名，记账也记模型名。
- 发送时替换 `body.model` 的位置：`providers/anthropic.ts`、`providers/openai.ts`、`providers/complete.ts`（标题等一次性补全）、`providers/index.ts` 的 Key 测试、网关原样转发的 `upstream/request.ts`（路由/白名单/预算仍用模型名）。工作站代理只传模型名，由工作站侧同一套 provider 替换。
- 界面：模型菜单、输入框芯片、会话、用量明细、自定义单价都只用模型名。分组编辑器里，拉取出来的模型列表按勾选 + 上游 id 展示；下面单独一张「模型映射」列表（`ModelMapList`，容器与视觉同自定义单价），每项两列「上游 id → 模型名」：上游 id 可输入、可从拉到的模型里选，也可手写；「添加映射」加一项，每项可删除；两边都填了才生效。
- 保存规则：分组 `models` = 勾选的上游 id（原样）∪ 映射项的模型名，被映射的上游 id 只以映射名出现（勾了 `claude-sonnet-5-5` 又映射为 `deepseek-v4-pro`，`models` 里只有 `deepseek-v4-pro`）。`modelMap[模型名] = 上游 id`；默认模型从模型名（含映射名）里选；自定义单价与「已选 N 个」读形成后的模型名集合。同一个模型名对应两个不同上游 id 时保存报冲突并阻止保存（映射项之间同名、映射名与未映射模型同名都算）。
- 重新打开已存分组：`modelMap` 的每一项回到映射列表（上游 id 与模型名都回显），`models` 里不在 `modelMap` 键中的是普通勾选行。再次拉取按上游 id 与已存行合并（「每个系列最新一代」规则不变），映射项保持不动；没拉到的已存行保留，手动添加的模型 ID 同样是勾选行。`routes/profiles.ts` 的 `parseGroupInputs` 放行 `modelMap`。验证：`packages/server/test/model-map.acceptance.test.ts`（MODEL-9/12/13）、回归 `[MODEL-10]`/`[MODEL-11]`。

## 验证

- 单测：`packages/server/test/account-profiles.test.ts`（Key 加密落盘/只回掩码、流式转发/中断/按账号记账）、`profile-keys.test.ts`、`packages/web/src/lib/modelSelection.test.ts`。
- 回归：`e2e/workstation-check.mjs`（工作站 + 本机主机上下文：账号级 Key 只回掩码、主机目录搜不到 Key、会话成功、bob 在共享主机用自己的 Key、旧 `/api/profiles` 返回 410）；`e2e/regression.mjs`「账号编辑：Key 掩码不回传、拉取模型只选最新、无原生下拉」；「菜单行文字行高不被裁切」。
- 全量：`node scripts/check.mjs`。

## 下拉/弹层首次打开不抖（反馈12#10 · R52）

- 共享 `ui/Menu`、`ui/Popover` 等所有 `.popover-panel` 的入场动画只做透明度（`chat-pop-in/out`），**不再写 `transform`**：Radix 用内联 `transform: translate(...)` 做定位，CSS 动画里的 transform 优先级更高、会把它覆盖掉，导致首帧渲染在错误位置再跳回（首次打开、切换控件后再次打开都会复现）。
- 定位从第一帧起保持稳定，不需要额外的 `visibility` 占位。
- 回归：「反馈12#10：下拉首次打开位置稳定（前 10 帧 ≤1px）」对「更多」菜单与模型下拉各测首次/再次打开，rAF 采样前 10 帧 `getBoundingClientRect` 变化 ≤1px。
