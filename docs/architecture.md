# Tandem 架构地图

> 目标：新加入的人或 agent 只读这一页 + 目标目录的少量文件，就能安全修改；改完用 `node scripts/check.mjs --changed` 自动发现回归。
> 与 `AGENTS.md`、`product/`、`docs/design.md`、`packages/protocol/src/` 冲突时，以它们为准。

## 1. 顶层目录

| 路径 | 职责 |
|---|---|
| `packages/protocol/src/` | 客户端 ↔ 工作站/主机唯一契约，按领域分文件：REST/WS 消息、Session/Profile/Permission/Budget 等类型；`index.ts` 汇总导出并说明每个文件放什么 |
| `packages/server` | 工作站服务：账号、主机上下文（本机 + 执行器）、Fastify REST + WS、agent 循环、provider、工具、权限、持久化 |
| `packages/web` | React 19 客户端；桌面端与安卓 App 复用同一份构建 |
| `packages/desktop` | Electron 壳：内置工作站服务、窗口/托盘/通知、Windows 打包 |
| `packages/mobile` | Capacitor 安卓壳：前台服务、本地通知、APK 打包 |
| `e2e/smoke.mjs` | Playwright 端到端冒烟：临时工作站 + 假 provider |
| `scripts/ui-audit.mjs` | UI 原语防回退审计 |
| `scripts/check.mjs` | 提交前总检查：docs → 产品定义 → 结构 → build（含远端执行器）→ debug-artifacts → ui-audit → decisions → test → smoke → regression → release；`--changed` 只跑改动相关的回归 |
| `scripts/structure-check.mjs` + `scripts/governed.json` | 已治理目录的结构与措辞检查（体积、模块边界、概念唯一、不取默认值）；目录名单与入口在 `scripts/governed.json` |
| `scripts/release.mjs` | 发布：统一版本、生成 CHANGELOG/新功能导览、提交并打本地标签 |

主机与客户端之间唯一的远程连接路径是工作站。

## 2. Server 模块地图

| 文件/目录 | 职责 |
|---|---|
| `src/cli.ts` | 入口：解析 `--port/--host`，启动工作站服务（`createWorkstation`）与 `doctor` |
| `src/net/proxy.ts` | 对外请求的代理：进程启动时 `configureProxy()` 让全局 `fetch` 与 `http`/`https` 的默认 Agent 按 `HTTP_PROXY` / `HTTPS_PROXY` / `NO_PROXY` 转发（Windows 桌面版传 Electron 解析到的系统代理），回环地址直连；诊断的「网络代理」与报错里写「直连 / 经代理 主机:端口」都读这里 |
| `src/server.ts` | Fastify 服务：启动、token 鉴权、WS 升级、静态托管；路由按资源在 `routes/` 下注册 |
| `src/routes/` | REST/WS 路由：`common.ts`（依赖与鉴权）、`sessions.ts`、`permissions.ts`、`host.ts`、`updates.ts`（可选 `/updates/` 桌面更新文件托管）、`profiles.ts`、`models.ts`、`usage.ts`、`tasks.ts`、`mcp.ts`、`skills.ts`、`hooks.ts`、`memory.ts`、`schedules.ts`、`evals.ts`、`subagent-presets.ts`、`prompt-templates.ts`、`commands.ts`、`external.ts`、`fs.ts`、`pair.ts`、`budgets.ts`、`config.ts`、`ws.ts` |
| `src/board/` + `routes/board.ts` | 任务看板：`manager.ts`（调度器：依赖/并发上限/重试/审批门/单卡预算/worktree 合入依赖与按序合并/重启续跑/AI 评审收尾/冲突解决/运行时提议，1s tick）、`graph.ts`（环检测、`decideSchedule`、规划草稿解析，纯函数）、`git.ts`（自动提交与统计、依赖分支合入）、`planner.ts`（AI 拆分，一次性 `completeText`，只返回草稿）、`pr.ts`（集成分支 + gh/glab 聚合 PR 与状态刷新）、`store.ts`（`~/.tandem/boards/<id>.json`）；卡片 = 带 `SessionRecord.board` 的顶层会话；`tools/propose-cards.ts` 是卡片会话的提议工具 |
| `src/model-routing.ts` / `src/routing-settings.ts` | 自动模型路由：按消息长度/关键词/上下文/失败信号打难度分，在用户候选池按快速·均衡·强力与省钱·均衡·质量偏好选模型；连续失败升级、简单成功回落，统计相对强力档的节省；设置有会话入口 |
| `src/host.ts` | Host 类：持有全部状态与构造，方法按职责转调到 `host/`（外部 API 不变） |
| `src/access.ts` | 连接身份（所有者 / 工作站账号 / 设备令牌）、角色边界、项目可见性、REST 白名单 |
| `src/accounts/` + `src/workstation/` + `routes/accounts.ts` | 工作站：`accounts/store.ts`（初始化/注册/绑定码/主机登记/逐主机授权、Ed25519 访问/刷新令牌与 `perHost` 声明、吊销快照）、`accounts/host-identity.ts`（主机长期 Ed25519 身份）；`workstation/server.ts`（工作站进程：账号 API、Web UI、`/h/<hostId>` 直转主机上下文、`listen/close`）；`workstation/context.ts`（Host + Fastify 上下文，只监听回环随机端口）、`local.ts`（运行工作站的这台机器：进程内本机上下文 `localHostEnv`）、`bridge.ts`（模型账号进程内入口）/`client.ts`（主机上下文侧）、`debug/hosts.ts`（调试版本机 + 演示主机自动登记）；远端机器只跑 `packages/executor`，`executor/hub.ts` 建远端上下文（`RemoteHostEnv`）；设计 `docs/workstation.md`、`docs/features/executor.md` |
| `src/host/` | Host 实现按职责拆分（纯搬移）：`sessions.ts`（读取/转换/CRUD）、`turns.ts`（发送/回合/排队/中断/compact）、`commands.ts`（斜杠命令/本地消息）、`permissions.ts`（审批/plan/恢复）、`keys.ts`（账号/分组/Key 轮询）、`usage.ts`（上下文/预算/模型）、`subagents.ts`（子代理/委派/工具可见性）、`vcs.ts`（git 环境/worktree）、`rewind.ts`（检查点回退）、`hooks.ts`、`inbox.ts`、`external.ts`（外部会话通知/导入）、`compaction.ts`（压缩开新线与撤销）、`helpers.ts`（无状态纯函数） |
| `src/conversation/` | 线与轮的家（已治理，入口 `index.ts`）：`turns.ts`（一条线的轮列表、轮号、预览、起止下标）、`stats.ts`（一轮的用量、耗时、上下文占用与子代理用量）、`lines.ts`（原线文件的文件头、读写、删除，加载时得出 `lines`）、`log.ts`（当前线与原线共用的日志行格式、原子写与分页读取）、`messages.ts`（一条消息是否开一轮、轮数）。需要轮或原线的地方只调用这里 |
| `src/agent/` | agent 的家（已治理，入口 `index.ts`）：`loop.ts` 只编排一轮；每一步在 `turn/` 下（`context` 建上下文、`route` 选账号/模型与请求对象、`request-build`/`request` 构造与发送请求、`response` 落账与回填、`tool-step`/`tools` 执行工具、`division` 分工确认、`stop` 无工具收尾、`cheap` 便宜直做、`finish` 收尾、`step`/`steer`/`keys`/`notices`）；系统提示 `prompt.ts`、命令 `commands.ts`、续跑 `resume.ts`、重试 `retry.ts` |
| `src/model/` | 官方模型表与 LiteLLM 汇总数据（单价、单次输出上限、思考档位、上下文长度）的唯一入口（已治理，入口 `index.ts`）：数据文件与内置快照、型号名归一、查价（手填 → 官方 → LiteLLM）、刷新合并、输出上限、思考档位；调用方只经入口 |
| `src/agent/prompt.ts` | 系统提示组装（含注入段落清单） |
| `src/agent/commands.ts` | 斜杠命令解析与内置命令表 |
| `src/agent/resume.ts` / `retry.ts` | Host 重启续跑、网络失败重试 |
| `src/providers/` | `anthropic.ts` / `openai.ts` 适配、模型列表、能力、HTTP 错误、空闲超时；SSE 与 usage 解析在 `src/upstream/` |
| `src/upstream/` | 共享上游转发引擎：`request.ts`（请求构造、错误文本、参数降级重试）、`sse.ts`（SSE 读取与 usage 累计）、`usage.ts`（OpenAI/Anthropic usage 归并）、`keys.ts`（Key 换用循环）；网关 `gateway/proxy.ts` 与工作站 `workstation/modelProxy.ts` 共用，鉴权/限流/记账仍留在各自入口（`usage.json(memberId)` / `model-usage.json(accountId)`） |
| `src/tools/` | 每个工具一个文件（Bash/Read/Write/Edit/Glob/Grep/Task/Todo/Memory/WebFetch…），`index.ts` 注册与执行 |
| `src/store.ts` | 会话 JSON 持久化、防抖落盘、快照/恢复 |
| `src/run-state.ts` | 运行意图落盘（断点续跑、悬空审批） |
| `src/events.ts` | WS Hub：订阅、广播、每会话 seq、环形缓冲与断线重放 |
| `src/external.ts` | 只读扫描 Claude Code / Codex 会话，注入清理、标题提取、导入 |
| `src/changes.ts` | git 状态/diff/丢弃/提交（参数数组调用，不拼 shell） |
| `src/vcs.ts` | PR/CI 能力检测、创建/合并 PR、检查轮询 |
| `src/permissions.ts` | Host 级 allow/ask/deny 规则匹配 |
| `src/hooks.ts` | Claude Code 兼容 hooks 执行（只读来源 + Tandem 可编辑） |
| `src/mcp.ts` | MCP 服务器配置、连接、工具暴露 |
| `src/skills.ts` | Claude skills 扫描与启用状态 |
| `src/subagent-presets.ts` | 子代理预设（Tandem 自定义 + agents/*.md 只读） |
| `src/prompt-templates.ts` / `src/prompts/registry.ts` | 可配置提示词模板与默认值 |
| `src/memory.ts` / `src/agent/...` | 项目/全局长期记忆（写入需审批） |
| `src/wiki.ts` / `routes/wiki.ts` | 项目 Wiki：`~/.tandem/wiki/<hash>/` 分页 Markdown、模块划分、增量更新与只读生成会话；`tools/wiki-*.ts` 提供 WikiSearch/WikiRead；提示词见 registry 的 `wikiHint/wikiGenerate/wikiUpdate` |
| `src/host/message-paging.ts` + `store.ts` 的 `readMessagePage` | 会话分页：首屏尾部 200 条/2MB、`before`/`around`/`after` 翻页、超大工具输出只发首尾；JSONL 从文件末尾按块倒序读取 |
| `src/preview.ts` + `routes/preview.ts` | 应用预览：Host 端 Playwright 打开本机开发地址，截图流、设备尺寸、元素点选（选择器/可访问名/React 位置），Write/Edit 后自动刷新与改前快照；域名受浏览器白名单约束 |
| `src/devices/` + `routes/devices.ts` | 工作站设备：`adb.ts`（本机 adb devices/shell/install/logcat）、`serial.ts`（传输层：Mock 虚拟串口 + 可选 serialport）、`manager.ts`（设备级令牌、跨 Host 挂载/代理、串口锁与租约、WS 字节流、审计 `~/.tandem/devices/`）；`tools/device.ts` 暴露 DeviceList/Adb*/Serial* |
| `src/schedules.ts` | cron 解析与进程内定时任务 |
| `src/tasks.ts` | Bash 后台任务、输出缓冲、Kill |
| `src/budgets.ts` / `src/usage.ts` | 预算规则、周期累计、用量与价格计算 |
| `src/quota.ts` + `src/host/handoff.ts` | 配额预估与会话交接：读 provider 限流头与 429 冷却，按最近几轮估算可跑轮数；Key 全冷却/预算阻止/额度将尽时先存检查点再切换到备用分组或等待 |
| `src/sandbox.ts` | 命令沙箱：Write/Edit 写保护与 Bash 静态分析、网络白名单、Linux bwrap / macOS sandbox-exec 真隔离；设置页与 `docs/features/sandbox.md` |
| `src/secrets.ts` + `routes/secrets.ts` | 项目 Secrets：`~/.tandem/secrets.json` 加密存储，按项目/全局注入进程环境，日志与工具输出脱敏 |
| `src/doctor.ts` + `routes/doctor.ts` | Host 诊断：Node/数据目录/磁盘/监听/账号连通性/git/CLI/MCP/Hooks 等逐项检查，失败排序、Key 脱敏、纯文本报告；CLI `tandem-host doctor` 同款 |
| `src/key-rotation.ts` | 同组多 Key：可用性、failover/round-robin、失败分类与冷却 |
| `src/checkpoints.ts` / `src/worktree.ts` | 文件检查点回退、git worktree 会话 |
| `src/evals.ts` | 评测：用例落盘 `~/.tandem/evals`、git/目录快照、临时工作区、批量运行、检查命令、评审模型与结果持久化 |
| `src/inbox.ts` | 跨会话收件箱（审批/回合结束/预算/CI） |
| `src/demo/` + `routes/demo.ts` | 演示工作区：`manager.ts` 生命周期（创建/重播/清除/静态页回环服务）、`seed.ts` 17 个场景造数、`provider.ts` 内置演示模型（按剧本流式输出，无网络请求）；数据全部带 `demo` 标记，清除时一并移除会话/检查点/记忆/看板/评测/Wiki/任务/收件箱事件 |
| `src/search.ts` | 会话全文索引：纯 JS 倒排（英文词、中文单字+bigram+Segmenter），覆盖 Tandem/外部会话正文与工具命令/路径，增量更新并落盘 `~/.tandem/index/search.json` |
| `src/config.ts` | `~/.tandem` 路径、账号存储、Host 配置、密钥掩码 |
| `src/migrate.ts` | 配置加密导出/导入 |
| `src/util/` | 纯工具：路径、编码、glob、fs-walk、文本、HTML、文件预览 |

## 3. Web 模块地图

| 文件/目录 | 职责 |
|---|---|
| `src/App.tsx` | 布局、hash 路由、全局快捷键、移动端抽屉 |
| `src/store/useAppStore.ts` | 全局 store 入口：只做初始 state 与各 slice 的组合（实现在 `store/appStore/`） |
| `src/store/appStore/` | `types.ts` 状态与 action 签名；`helpers.ts` 纯工具与连接表；`sessionCore.ts` 会话内部辅助（`patchActive`/`applySnapshot`/`ensureConnection` 等）；`serverMessages.ts` WS 消息 switch；`hostsSlice.ts`、`sessionsSlice.ts`、`messagesSlice.ts`、`inboxSlice.ts`、`worktreeSlice.ts`、`uiSlice.ts` 按职责拆分的 action |
| `src/store/useUiStore.ts` | 弹窗、侧栏、右栏、主题等纯 UI 状态；侧栏分组折叠状态在 `collapsedProjects`（键由 `components/session/sessionListUtils.ts` 的 `hostCollapseKey` / `projectCollapseKey` 生成：主机 hostId + 项目仓库根路径） |
| `src/store/useEvalStore.ts` | 评测用例/运行/轨迹缓存与轮询（独立于 useAppStore） |
| `src/store/useFeedbackStore.ts` | 反馈模式条目与标注状态 |
| `src/store/useWikiStore.ts` | 项目 Wiki 元数据/页面/任务缓存，接 `wiki_updated/wiki_job` |
| `src/lib/api.ts` | 所有 REST 调用（工作站账号令牌或主机上下文令牌；主机地址是 `<工作站>/h/<hostId>`） |
| `src/lib/ws.ts` | WS 连接、重连、seq 重放、收件箱订阅 |
| `src/lib/types.ts` | 客户端内部类型（UiMessage、SettingsTab、路由） |
| `src/lib/fileLinks.ts` | 文件引用识别：Markdown 链接、行内代码、纯文本路径 |
| `src/lib/format.ts` / `profileModels.ts` / `turnWindow.ts` | 纯函数：格式化、账号模型分组、轮次大纲的可见区间 |
| `src/conversation/` | 轮的只读视图与交互的家（已治理，入口 `index.ts`）：`model.ts`（把服务端 `turns` 变成视图用的轮）、`useConversation.ts`（轮列表、当前轮状态、窗口操作）、`currentTurn.ts`（视口顶部所在的轮）、`jump.tsx`（`JumpRunner`、跳转请求、落点与落点处的行先渲染）、`jumpMotion.ts`（跳转的运动：位置 = 此刻的落点 + 起跳距离 ×（1 − 缓动进度））、`scrollCore.ts`（状态与写入，唯一写 `scrollTop` 的地方）、`scroll.ts`（打开/跟随/跳转/事件分发）、`scrollFollow.ts`（贴底跟随）、`scrollJump.ts`（跳转的启动、推进、结束与打断）、`scrollAnchor.ts`（阅读时按视口首行保持位置）、`scrollDom.ts`/`scrollInput.ts`/`scrollObservers.ts`（DOM 观察与输入，只报告不写位置）、`backToBottom.ts`（回到底部：窗口不在线尾时先换成线尾一页）、`window.ts`/`windowEdges.ts`（一段连续窗口与边缘接续）、`fetch.ts`（按方向/目标/线尾取数）、`viewedLine.ts`（正在看哪条线）、`lineSession.ts`（原线数据来源）、`progress.ts`（每个视图的轮次导航状态） |
| `src/components/readonly/` | 只读会话视图的唯一实现：`ReadOnlySessionView.tsx`（外部会话、子代理、看原线共用消息列表、轮次图、窗口与跳转）、`LineSessionView.tsx`（看原线的顶部说明与「回到当前线」） |
| `src/components/sessionGraph/` | 会话图：`layout.ts`（唯一布局、列复用与行序）、`lines.ts`（原线段汇入摘要节点与接入连线）、`data.ts`（服务端树/只读消息流 → 布局输入）、`useGraphTree.ts`（按树拉取缓存）、`SessionGraphView.tsx`/`SessionGraphCard.tsx`（渲染、卡片与全高）、`GraphDirectionButton.tsx`（方向切换） |
| `src/components/ui/*` | Button/Menu/Modal/Tooltip/Controls 等唯一 UI 原语来源 |
| `src/components/Composer.tsx` | 输入框、附件、模型/权限/思考菜单 |
| `src/components/MessageList.tsx` | 消息列表：把窗口里的消息画出来、按服务端轮标记分组、流式块 |
| `src/components/PermissionCard.tsx` | 工具审批卡（对话流内联的一条消息，按 `toolUseId` 落在触发工具之后）与“添加为规则” |
| `src/components/RightPanel.tsx` | 右栏：计划、待办、子代理、上下文、Wiki、PR |
| `src/components/wiki/*` | 项目 Wiki 视图（页面树/全文搜索/手写段落）与生成确认（账号/模型/预算/预计花费）；右栏卡片见 `right-panel/WikiCard.tsx` |
| `src/components/ChangeReviewPanel.tsx` | 改动审阅、行评论、提交/丢弃 |
| `src/components/settings/*` | 设置各页；`SettingsDialog.tsx` 是导航与挂载点；`../workstation/WorkstationSection.tsx` 是工作站（主机/账号/授权/注册策略/审计） |
| `src/components/accounts/*` + `store/appStore/hostsSlice.ts` | 工作区登录页（账号中心地址+用户名+密码/TOTP）；登录后把可访问 Host 自动写入主机列表、令牌到期前向中心刷新，账号菜单在侧栏底部 |
| `src/components/evals/*` | 评测轨迹/并排对比/提示词覆盖/存用例弹层；设置「评测」页见 `settings/EvalsSection.tsx` |
| `src/components/chat/*` | 轮次导航、上下文环、消息辅助组件；`TurnRail`/`TurnOutlineSheet` 是桌面轮次条与手机底部大纲，轮与当前轮来自 `conversation` |
| `src/components/PreviewPanel.tsx` + `src/lib/previewElement.ts` | 应用预览画布：地址与本地候选、设备尺寸（手机默认手机档）、截图/嵌入、元素点选、改前对比与自动刷新提示 |
| `src/components/workstation/*` + `src/store/useDevicesStore.ts` | 工作站：按 Host 分组列 ADB/串口、挂载/卸载、令牌代理；串口终端（实时输出、时间戳、搜索、保存日志、波特率重连）；环境条设备胶囊 |
| `src/components/feedback/*` | 反馈模式浮条、区域截图、标注、抽屉；`lib/feedbackFeatures.ts` 按组件/设置页/路由推断功能标签，`lib/feedbackCauses.ts` 按台账规则建议根因 |
| `src/components/demo/*` | 演示工作区弹层（场景打开/重播/清除）与体验清单（进度、导出报告、有问题进反馈） |
| `src/components/split/*` | 多会话分屏：桌面 2/3 列与 2×2、上下分屏、分隔条、拖拽分区、手机圆点滑动、分屏打开选择器 |
| `src/components/board/*` | 任务看板视图：`BoardView`（七列拖动 / 手机分组列表 / 对话框编排）、`BoardCardItem`、`BoardDrawer`（详情与动作）、`BoardDialogs`（创建看板、卡片编辑、AI 拆分、打回意见、确认）；`lib/board.ts`（列与拖动规则等纯函数）、`lib/boardRoute.ts`、`store/useBoardStore.ts`（缓存 + 轮询，`board_updated` 加速刷新） |
| `src/components/session/SessionScope.tsx` | 会话作用域：窗格内组件读取自己的 `ActiveSession`，快捷键/焦点与全局 `active` 对齐 |
| `src/lib/split.ts` / `splitActions.ts` | 分屏布局校验与持久化、窗格增删替换、聚焦/关闭、拖拽落区 |
| `src/styles/` + `index.css` | 设计 tokens 与复杂组件样式（Tailwind v4） |

## 4. 数据流

```
Web/Desktop/Android
  ├─ REST (lib/api.ts) ── token ──> server.ts 路由 ──> Host 方法 / 纯模块
  └─ WS   (lib/ws.ts)  ── token ──> /ws ──> Hub
                                              │
用户发送 ── WS {type:'send'} ──> Host.send ──> agent/loop.runTurn
                                              ├─ providers/* 流式请求
                                              ├─ 工具调用 ──> tools/*（Bash/Read/…）
                                              ├─ 需审批 ──> Host.askPermission
                                              │              └─ Hub: permission_request
                                              └─ 每步 Hub: message_start / block_delta / message_end
客户端 store ── 按 session seq 应用事件；断线带 sinceSeq 重放，不足则用 snapshot
```

模型账号是账号级，主机上下文不持有 Key；主机上下文与工作站同进程，直接调用进程内桥接：

```mermaid
sequenceDiagram
  participant C as 客户端（工作站账号令牌）
  participant W as 工作站
  participant H as 主机上下文（agent）
  participant U as 上游 provider

  C->>W: 登录 / GET /api/workstation/profiles（只回掩码）
  C->>H: 新建会话 + 发消息（经工作站 /h/<hostId>）
  H->>W: 进程内 bridge.runProxy（accountId/profileId/消息）
  W->>U: 用账号 Key 发起流式请求
  U-->>W: SSE
  W-->>H: 事件（block_start/text/tool_input/done/usage/costUsd）
  W->>W: 按账号 + 主机记账（model-usage.json）
  H-->>C: WS 会话事件（与本地 provider 相同）
```

- 本机上下文（`workstation/local.ts`）只监听回环随机端口，`HostEnv` 是 `localHostEnv`；执行器上下文是 `RemoteHostEnv`。两者用同一份 Host 代码，客户端只经 `/h/<hostId>` 访问。
- REST 负责“请求-响应”（列表、设置、diff、导入导出）；WS 负责会话内实时事件与跨端同步。
- 所有会话事件带每会话单调 `seq`；`Hub` 保留最近 2000 条，重连用 `subscribe {sinceSeq}`。
- 持久化：会话 `store.ts`（防抖写盘）、运行意图 `run-state.ts`（原子写）、上传/导出按需。
- 审批语义：`allow` 本次 / `allow_always` 会话级规则 / `deny`；Host 规则 deny 在 bypass 模式下仍生效。
- 子代理：`Task` 创建 `parentId/depth` 会话，审批冒泡到主会话，结果回传父会话。

### 线、轮与位置

- **存储布局**：当前线的消息就是会话记录的 `messages`，日志文件 `<会话id>.jsonl`；每条原线一个 `<会话id>.line-<线id>.jsonl`，第一行是文件头（线 id、冻结时间、接替它的摘要消息 id、被压缩到哪条消息），其后是冻结时的全部消息。原线登记由这些文件在加载时得出，写入 `Session.lines`。
- **压缩 = 在同一个会话里开一条新线**：当前线完整写成原线文件，当前线日志原子地换成「摘要消息 + 保留的轮」，保留的轮沿用消息 id。分叉是在新会话里开线。四个压缩入口共用 `packages/server/src/host/compaction.ts` 的 `compactLine`。
- **轮由服务端算**：`packages/server/src/conversation/` 从一条线的消息得出轮列表。协议里 `Session.turns`（`SessionTurnMark[]`）是当前线的完整大纲，`Session.lines`（`SessionLine[]`）是原线登记，`MessagePage.firstMessageTurnId` 是本页第一条消息所在的轮；WS `message_start` / `message_end` 在开一轮时带 `turn`。读原线用 `GET /api/sessions/:id/lines/:lineId` → `SessionLineView`，分页与大纲接口接受 `line=<线id>`。
- **位置只用消息 id**（轮的 id = 它开头那条消息的 id），轮号只用于显示。
- **替换当前线只走一个函数**：`packages/server/src/host/line-replace.ts` 的 `replaceLine`（压缩、撤销压缩、清空、回退、删掉空的助手占位都调用它）换消息并落盘、更新会话的更新时间、按新的当前线重估上下文占用、广播快照与会话摘要。会话上的占用是「最近一次请求（按真实 usage 校准）或最近一次替换当前线」时的数。`scripts/governed.json` 的 `current-line-replace` 概念强制别处不直接改写消息数组。
- **跳转的画面**：动画的量是「目标到落点的距离」，每一帧与途中内容高度变化的同一帧绘制前都按目标元素此刻的位置重算；远处与未加载的目标先出现在落点前一小段（从来的方向，来向在发起跳转时按消息先后定）再滑入；第一帧之前，落点处视口里会露出的行先按真实内容渲染。消息行按可见范围渲染（`content-visibility: auto`），含表格或代码块的行由行组件标记为一直渲染。
- **客户端**：`packages/web/src/conversation/` 用服务端的轮标记组织轮列表与当前轮；对话区只挂载所看那条线上连续的一段，两端接近时自动接续；跳转按目标消息 id 取段并滚动。看原线时数据来自 `lineSession.ts`，只读视图共用 `components/readonly/`。

## 5. 关键约定

1. **协议优先**：新增/修改 REST 字段、WS 消息、共享类型，先在 `packages/protocol/src/` 对应领域的文件里定义，再改 server/web。
2. **UI 原语唯一来源**：菜单、弹层、下拉、按钮只能来自 `packages/web/src/components/ui/`；禁止手写 `role="menu"`、`popover-panel`、原生 `<select>`。
3. **ui-audit**：`node scripts/ui-audit.mjs` 必须 0 问题；确需例外在该行写 `ui-audit-ignore` 并说明原因。
4. **测试 Host 隔离**：一律 `TANDEM_HOME=/tmp/tandem-xxx` + 独立端口；不碰 `~/.tandem`。真实 Key 只放 `/tmp` 副本，测试后删除，Key/中转 URL 不进日志与文档。
5. **Windows 路径**：客户端传来的路径统一走 `server/src/util/path.ts`（`normalizeIncomingPath` / `resolveHostPath`）；git 输出统一成仓库相对 posix 路径（`changes.ts` 的 `gitPath`）。前端展示用 `fileLinks.ts` / `format.ts`。
6. **编码**：子进程输出必须用 `util/encoding.ts` 的 `decodeProcessOutput`（UTF-8 严格 → GBK 回退）；Windows cmd 用 `cmdUtf8Command` 先切 65001。
7. **持久化**：写 `~/.tandem` 的文件用 `writePrivateFile`（600 + 原子替换）；新增数据文件先想清楚迁移与损坏回退。
8. **安全边界**：Host/工作站不暴露公网、不接第三方推送/云服务；远程连接与推送只做本机回环测试。`~/.claude`、`~/.codex` 只读。
9. **进程管理**：测试脚本自行管理子进程；手工清理用 `ps -eo pid,args | awk '/特征/ && !/awk/ {print $1}' | xargs -r kill`，不用 `pkill -f`。
10. **重复实现警戒**：跨端/跨模块的格式化、路径、模型能力、Key 选择逻辑先找现有纯函数，再决定是否新增。

## 6. “改 X 去哪里”速查

| 要做的改动 | 入口文件 / 步骤 |
|---|---|
| 加一个工具 | `server/src/tools/<name>.ts` 实现 `definition` + `run`；在 `tools/index.ts` 的 `TOOLS/TOOL_MAP` 注册；涉及权限时设 `readOnly/requiresApproval`；前端工具卡在 `ToolCard.tsx` |
| 改对外请求的代理 | `server/src/net/proxy.ts` 的 `configureProxy`（读取变量、回环白名单、无内置接口时用 undici）、`proxyStatus`（诊断）、`routeForUrl` + `describeRoute`（报错里的去向）；启动处是 `server/src/cli.ts`、`packages/desktop/main.js` 的 `startWorkstation` 与 `scripts/model-table-snapshot.mjs`；诊断页那一项在 `server/src/doctor.ts` 的 `proxyCheck` |
| 加一个 REST 接口 | 先在 `protocol` 注释/types 定义；`server/src/server.ts` 加路由（后续放 `routes/`）；`web/src/lib/api.ts` 加方法 |
| 改连接身份/可见范围 | `server/src/access.ts` + `routes/ws.ts` + 账号授权（`accounts/store.ts` 的 `perHost`）；前端 `runtimes[hostId].team`（只读角色与可见目录） |
| 改工作站/账号 | 协议 `Workspace*` / `Workstation*`；服务端 `src/accounts/store.ts`、`src/workstation/server.ts`、`routes/accounts.ts`、`server.ts` 的 token 解析；前端 `components/auth/LoginGate.tsx`、`components/workstation/AddHostDialog.tsx`（唯一的添加主机对话框，含「添加这台电脑」→ `POST /api/workstation/hosts/local`）、`settings/HostsSection.tsx`（唯一主机列表与详情）、`hostsSlice` 的 `workspaceLogin/applyWorkstationLogin/syncWorkstationHosts`；设计 `docs/workstation.md`，回归在 `e2e/regression.mjs`「登录门 / 主机管理」 |
| 改账号级模型账号 | 协议 `Profile` / `WorkspaceProfilesSnapshot` / `WorkspaceModelProxy*`；工作站 `src/workstation/profiles.ts`（加密存储）、`modelProxy.ts`（流式转发+记账）、`bridge.ts`/`client.ts`（主机上下文进程内直连）；主机镜像 `host.ts` 的 `enableWorkstationProfiles/syncWorkstationProfiles/profileProxyFor`；provider 入口 `providers/workstation.ts`；前端 `ProfilesSection` + `KeysPanel` + `hostsSlice.refreshProfiles`；说明 `docs/features/model-accounts.md`；回归 `e2e/workstation-check.mjs` |
| 加一个 WS 事件 | `protocol` 的 `ServerMsg/ClientMsg`；server 用 `Hub.broadcastSession/broadcastAll`；web `appStore/serverMessages.ts` 事件 switch + `ws.ts` 类型 |
| 加一个设置页 | `web/src/lib/types.ts` 的 `SettingsTab`；`SettingsDialog.tsx` 的 `TABS` 与条件渲染；页面放 `components/settings/`；数据走 `api.ts`。设置项要进 `lib/settingsRegistry.ts` 并给容器加 `data-setting-id`，命令面板/设置搜索才能定位 |
| 加一个命令/快捷键 | `web/src/lib/commands.ts` 的 `COMMANDS`（id、标题、关键词、默认快捷键、run）；外观页快捷键表与全局监听自动读取，自定义存 localStorage |
| 加一个菜单/弹层 | 只用 `components/ui/Menu.tsx`、`Modal.tsx`、`Controls.tsx`；不要手写 role 或原生 select |
| 改会话发送/循环 | `server/src/host/turns.ts` 的 `send/handleUserContent/sendToModel` → `server/src/agent/loop.ts`；一轮的每一步在 `server/src/agent/turn/` |
| 改 agent 一轮里的某一步 | `server/src/agent/turn/` 按步骤分文件（请求构造 `request-build.ts`、发送 `request.ts`、响应 `response.ts`、工具 `tool-step.ts`/`tools.ts`、收尾 `stop.ts`/`finish.ts` 等）；编排在 `server/src/agent/loop.ts` |
| 改轮怎么算 / 轮的用量 | 服务端 `server/src/conversation/turns.ts`（唯一的轮函数与轮号）、`stats.ts`（用量、耗时、上下文占用）；协议 `SessionTurnMark` / `TurnStats` 在 `packages/protocol/src/conversation.ts` |
| 改压缩与原线 | 服务端 `server/src/host/compaction.ts`（四个入口共用的 `compactLine` 与撤销）、`server/src/host/line-replace.ts`（替换当前线的唯一入口）、`server/src/conversation/lines.ts`（原线文件与登记）、`server/src/host/graph.ts`（原线段）；前端看原线 `web/src/conversation/lineSession.ts` + `components/readonly/LineSessionView.tsx` |
| 改对话区的加载窗口 / 跳转 / 滚动 | `web/src/conversation/`：`window.ts` + `windowEdges.ts`（一段连续窗口与边缘接续）、`fetch.ts`（取数）、`jump.tsx` + `jumpMotion.ts` + `scrollJump.ts`（跳转）、`scrollFollow.ts` + `backToBottom.ts`（贴底与回到底部，按钮是 `components/chat/BackToBottom.tsx`，普通会话与只读视图共用）、`scrollCore.ts`（唯一写 `scrollTop` 的地方）；`MessageList.tsx` 只渲染窗口 |
| 改只读视图 | `web/src/components/readonly/ReadOnlySessionView.tsx`（外部会话、子代理、看原线共用）；`ExternalSessionView.tsx`、`chat/SubagentSessionView.tsx`、`readonly/LineSessionView.tsx` 只提供数据来源与顶部 |
| 改会话图的线段 | `web/src/components/sessionGraph/lines.ts`（原线段汇入摘要节点的连线）与 `layout.ts`（列复用、行序）；数据来自 `server/src/host/graph.ts` |
| 改 provider | `server/src/providers/<kind>.ts` + `providers/index.ts`；上游转发/SSE/usage 共用部分在 `src/upstream/`；协议类型在 `providers/types.ts` |
| 改模型能力/思考强度 | `server/src/model/`（档位按 预设与新增档位 > 官方模型表 取，MODEL-27，入口 `effortsFor`；预设与请求形状 `presets.ts`）、`server/src/providers/anthropic.ts` 与 `openai.ts`（按请求形状发送）；前端模型菜单 `components/composer/ModelMenu.tsx` |
| 改官方模型表 / 单价 / 输出上限 / 思考档位 / 上下文长度 | 只在 `packages/server/src/model/`（已治理目录，入口 `index.ts`）：表的读写与数据文件、手填值（`custom.ts`，数据目录的 `model-prices-custom.json`）、解析规则、刷新与合并、按模型名查单价（`lookup.ts` 的 `priceFor`：手填 → 官方模型表 → LiteLLM，按字段合并）、单次输出上限的唯一入口（`output-limit.ts`）、解析规则的形状：`json`、`html-table`、`markdown-table`、`script-table`、`pages`（从索引页收集逐个型号页、按标签取值）、`text`（正文句子按正则取值、按型号名通配套用）、`efforts`（思考档位：页面写明档位发在哪个协议的字段上、列出哪些档位与默认档，按型号名通配套用）；思考档位的唯一入口（`efforts.ts` 的 `effortsFor`：按模型名与协议取 预设与新增档位 → 官方模型表）；上下文长度的唯一入口（`context-window.ts`：手填 → 官方模型表 → LiteLLM，会话选了「200K」时按 200000；查不到就是未知，不能发送）。数据文件的格式版本只在 `packages/protocol/src/model-prices.ts` 的 `MODEL_PRICE_TABLE_VERSION` 定义，文件版本不符时改名保留并按内置快照重建。上下文长度未知的会话没有占用数据（`packages/server/src/host/usage.ts`）。内置快照 `seed.generated.ts` 由 `node scripts/model-table-snapshot.mjs` 按同一套规则从官方页面生成，不手改。LiteLLM 汇总数据（MODEL-33…37）：`litellm-parse.ts` 把 LiteLLM 的文件映射成条目（只收自有渠道的对话模型）；`litellm.ts` 管副本（数据目录的 `model-prices-litellm.json`，没有或读不出来时用内置快照 `litellm.generated.ts`，由 `node scripts/model-table-snapshot.mjs --litellm` 生成）；匹配与按字段合并在 `lookup.ts`（`litellmEntryFor`、`litellmVendorView`）；刷新任一厂商时先拉 LiteLLM，拉不到沿用已有副本。调用方（`agent/loop.ts`、`host/usage.ts`、`providers/*`、`routes/model-prices.ts`）只调用入口；上游报错里的最大值解析在 `providers/output-limit.ts`。协议在 `packages/protocol/src/model-prices.ts`；界面在 `settings/ModelPricesSection.tsx`（格子 `PriceCell.tsx`、思考档位 `EffortCells.tsx`、预设 `EffortPresetManager.tsx`、冲突 `PriceConflicts.tsx`） |
| 改权限规则 | `server/src/permissions.ts`（匹配）+ `host.ts` 的 `authorize` + `PermissionCard.tsx` |
| 改 diff/改动审阅 | `server/src/changes.ts` + `web/src/lib/useChanges.ts` + `ChangeReviewPanel.tsx` |
| 改轮次大纲/用量着色 | 轮与统计来自 `server/src/conversation/turns.ts` / `stats.ts`；前端 `components/chat/TurnRail.tsx`、`turnRailScene.ts` 只显示，格式化与分档在 `lib/turnUsage.ts`；固定视图用 Alt/Option 或大纲下方提示行切换 |
| 改上下文占用 | 契约 `protocol` 的 `ContextBreakdown`；服务端 `server/src/context.ts` 的 `estimateBreakdown`；前端共享 `components/chat/ContextMeter.tsx`（分类与用量），右栏卡片与上下文弹层共用 |
| 改外部会话导入 | `server/src/external.ts`（扫描/清洗/标题）+ `ExternalSessionView.tsx`（只读视图复用 `components/readonly/`） |
| 改定时任务 | `server/src/schedules.ts` + `settings/SchedulesSection.tsx`（`target.kind='wiki'` 直接更新项目 Wiki） |
| 改评测/轨迹回放 | `server/src/evals.ts` + `routes/evals.ts`；前端 `store/useEvalStore.ts` + `settings/EvalsSection.tsx` + `components/evals/*` |
| 改任务看板 | 契约 `protocol` 的 Board* 类型；调度与状态机 `server/src/board/manager.ts`，纯规则 `graph.ts`；接口 `routes/board.ts`；前端 `components/board/*` + `lib/board.ts` + `store/useBoardStore.ts`；设计与取舍 `docs/features/taskboard.md`；回归 `e2e/board.mjs`（API 级）与 `e2e/regression.mjs` 的「任务看板」用例 |
| 改预算/用量 | `server/src/budgets.ts`、`usage.ts` + 对应设置页 |
| 改多 Key 调度 | `server/src/key-rotation.ts` + `host.ts` 的 `keyCandidates/markKeyFailure` |
| 加斜杠命令 | `server/src/agent/commands.ts` + `host.ts` 的 `handleCommand` |
| 改系统提示/注入 | `server/src/agent/prompt.ts`、`prompts/registry.ts`、`host.ts` 的 `buildSystemFor/recordInjections`（项目 Wiki 提示由 `wiki.promptSection` 提供） |
| 改手机/桌面壳 | `packages/mobile`（Capacitor 插件）、`packages/desktop`（Electron 主进程/preload） |
| 改工作站/设备共享 | 协议 `Device*` 与 `/api/devices*`；服务端 `src/devices/manager.ts`（挂载/锁/代理/审计）、`routes/devices.ts`；前端 `components/workstation/*`、`store/useDevicesStore.ts`、`EnvBar` 设备胶囊；设计与取舍 `docs/features/devices.md`；真实设备代测 `docs/test-guides/devices.md`；回归 `e2e/regression.mjs` 的「工作站」用例 |
| 项目 Wiki | 服务端 `src/wiki.ts` + `routes/wiki.ts` + `tools/wiki-*.ts`；前端 `components/wiki/*`、`right-panel/WikiCard.tsx`、`store/useWikiStore.ts`；数据 `~/.tandem/wiki/<hash>/`；回归 `e2e/regression.mjs` 的「项目 Wiki」用例 |
| 加回归用例 | server：`packages/server/test/*.test.ts`；web：`packages/web/src/**/*.test.ts`；端到端：`e2e/smoke.mjs` |

## 7. 测试与检查

```bash
npm test                 # server (node:test + tsx) + web (vitest)
npm run test:server
npm run test:web
npm run smoke            # 需先 npm run build
node scripts/check.mjs --changed   # 日常与提交前：文档/结构/product/单测 + 改动相关的回归
node scripts/check.mjs             # 打包给用户前一次全量
```

- server 测试覆盖纯函数/无副作用模块：Windows 路径、外部会话注入/标题、changes 路径与未跟踪目录、多 Key、预算、GBK 解码、cron；轮与原线的验收在 `packages/server/test/turns.acceptance.test.ts`、`lines.acceptance.test.ts`。
- web 测试覆盖 `lib/` 纯函数：fileLinks、模型分组、格式化、轮次窗口、轮次用量。
- 端到端回归按功能分文件放在 `e2e/regression/`，`e2e/regression.mjs` 汇总运行。
- smoke：临时 `HOME` + `TANDEM_HOME`、随机端口、本机假 OpenAI 端点；新建会话 → 流式回复 → Bash 审批 → 设置 16 页无 console error。
- 修 bug 时先补一条能复现的用例（用例名写清现象/来源），再改代码。

## 8. 已治理目录

`scripts/governed.json` 登记已治理目录、入口文件与概念；`scripts/structure-check.mjs` 在这些目录里按错误兑现四条规则：文件 ≤400 行、函数 ≤100 行、查不到就报错（不取没写明的默认值）、只经入口文件被外部引用。概念的识别特征也在 `scripts/governed.json`，模块之外出现同类计算会被拦下；注释与 `product/`、`AGENTS.md`、`docs/HANDOFF.md` 只写现状。目录数、行数与占比以 `node scripts/structure-check.mjs` 的打印为准。

| 目录 | 概念 | 入口 |
|---|---|---|
| `packages/protocol/src/` | 客户端与 Host 的契约，按领域分文件 | `index.ts`、`wire.ts` |
| `packages/server/src/model/` | 官方模型表、LiteLLM 汇总数据、单价、单次输出上限、思考档位、上下文长度 | `index.ts` |
| `packages/server/src/conversation/` | 线、轮、轮的统计、消息日志与原线文件 | `index.ts` |
| `packages/web/src/conversation/` | 轮的列表、当前轮、窗口、跳转、滚动、正在看的线 | `index.ts` |
| `packages/server/src/agent/` | 一轮的模型/工具循环 | `index.ts` |

后续步骤与进度见 `product/ROLLOUT.md`。
