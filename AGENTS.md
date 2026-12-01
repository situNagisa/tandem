# Tandem 项目手册（给接手的人 / agent）

任何新会话、子代理、或新加入的人，先读这一页再动手。**协调者接手时先读 `docs/HANDOFF.md`**（进行中的工作、等用户的事项）与 `product/ROLLOUT.md`（治理的步骤与进度）。

## 产品
类 Claude Code Desktop 的 agent 工作台；多端（PC/浏览器/安卓）互联；每会话可选账号/分组/模型/思考强度；可管理远程机器上的任务。产品所有者：徐奥（通过飞书话题沟通）。

## 事实来源（按优先级）
0. **`product/` —— 产品定义与原则，最高优先级，先读它。** `product/README.md`（领域表、功能索引）、`product/principles.md`（跨功能的原则与怎么守）、`product/features/`（每个功能一份规格）。与代码、文档冲突时以它为准。只能经产品所有者确认、以 `spec:` 单独提交修改；实现提交不得改 `product/`，也不得改动其中登记的验收测试（按用例比对，同一文件新增用例不算改）。
1. 尚未写进 `product/` 的功能：`docs/features/<功能>.md`、`docs/design.md`（界面原则 P01–P22）、`scripts/decisions-check.mjs` 与 `scripts/ui-audit.mjs` 里的用户决定。用户明确提过的要求不要回退。
2. `packages/protocol/src/` —— 客户端与 Host 的唯一契约，按领域分文件（`index.ts` 的文件头说明每个文件放什么）；改接口先改这里。
3. `docs/architecture.md` —— 模块地图、数据流、"改 X 去哪里"；`README.md` —— 构建、打包、目录；代测步骤在 `docs/test-guides/`。

## 工作方式
- 用户可随时反馈，不必等他；每轮自己定优先级。视觉方向性选择才发「打分卡」（编号 + 现状/方案对比图）。
- **规格先行**：要改效果、行为或定过的取法，先在会话里向产品所有者问清楚，确认后以 `spec:` 写进 `product/`，再写验收测试，再实现。
- **跨多个子代理的步骤先写契约**：模型、接口、行为与要删掉的东西写进 `docs/contracts/<步骤>.md`（进仓库，不放 `/tmp` 或工具目录），验收测试与实现都以它为准；步骤合入后删除，长期有效的内容并入 `docs/architecture.md`。
- **布置任务只按用户原话**：每条写「原话 → 现在 → 改成 → 不改什么」。理解超出原话、或与原则冲突时先问用户；自己的建议不进任务。
- **一个概念一个家**：动手前先找这个概念的家（`scripts/governed.json` 的登记、`docs/architecture.md`）。新逻辑写进家里，调用处只调用。要改的东西有多份实现时，先合成一份（行为与测试不变），单独提交，再做改动。
- **不静默**：规格没写明默认值的地方不取默认值，查不到就报错，错误里带上查的是什么、键是什么、去哪里补。
- **只写现状**：规格、文档、注释只写现在是什么；改掉的做法、犯过的错只留在提交信息与 `product/escapes.md`。删掉的功能不留"不许加回"的检查。
- **检查只有两种**：按行为编号的测试；`scripts/structure-check.mjs` 的结构检查。`scripts/decisions-check.mjs` 只减不增：改到它钉住的代码时，把那一条换成行为测试后删掉。
- **记账只有三处**：提交信息（做了什么、为什么）；`product/escapes.md`（检查全过但产品所有者发现的问题：漏在哪层、补了什么）；`docs/HANDOFF.md`（进行中与等用户的事项）。判断依据都在文件里，新会话只读文件就能接手。
- 用户的具体问题通过产品内「反馈模式」（Ctrl+Shift+F）导出 `tandem-feedback-*.tfb`（zip 容器，改扩展名可解压）发到飞书；桌面调试版同时把每条实时写进 `<下载>/Tandem 反馈/草稿-*/`（用户在本机时可直接读 `/mnt/c/Users/JDHC/Downloads/Tandem 反馈/`）。用 `lark-cli im +messages-mget --message-ids <id> --download-resources` 下载，`node scripts/feedback-unpack.mjs <tfb|json|草稿目录> <outDir>` 解包后逐条处理，逐条回报并附修复后截图；包格式见 `docs/features/feedback.md`。
- 同一类问题第二次出现，在概念的家里修，并补行为测试或结构检查，不只修表面。
- 交付前协调者亲自用 Playwright 点击验收用户反馈的每一条（只截静态图会漏掉"点了没反应、弹层被裁"类问题）。
- **检查分级（为了快）**：子代理日常与提交前跑 `node scripts/check.mjs --changed`（文档/结构/product/单测 + 只跑改动相关的回归）；协调者合并后同样只跑 `--changed`；**全量 `node scripts/check.mjs` 只在打包给用户前跑一次**。任务分大小：样式/文案/位置类小改动用便宜子代理直接改、只跑相关回归；动核心模型或跨领域才走"先写验收再实现"。同一反馈包里互不相干的条目按文件拆开并行；修好的先打包给用户，不等整包。
- 每轮结束：`npm run build`，`npm run apk -w @tandem/mobile`，`npm run dist:win -w @tandem/desktop`（产物会复制到 Windows「下载」目录）。

## 约束
- 主仓目录就是产品所有者正在用的工作站（`npm start`，端口 8481，数据 `~/.tandem`）：网页界面由它从 `packages/web/dist` 现读，服务端代码只在启动时加载。所以在主仓构建（包括打包）会让他的界面立刻变新、服务端仍是旧的。构建之后要么经他同意立刻重启这个进程，要么在汇报第一行请他重启并写明不重启会怎样。
- 测试 Host 一律用 `TANDEM_HOME=/tmp/xxx` 与独立端口，不碰 `~/.tandem`。真实 Key 只在复制到 /tmp 的副本里用，测试后删除；Key 与中转 URL 不进日志/文档。
- `~/.claude`、`~/.codex` 只读。
- 杀进程用 `ps -eo pid,args | awk '/<特征>/ && !/awk/ {print $1}' | xargs -r kill`，不要 `pkill -f`（会杀掉执行命令的 shell）。
- 不读 git remote 的值；不 push（除非用户要求）。
- **不部署任何服务到公网、不让 Host/工作站对公网暴露、不接入第三方推送/云服务**（开发环境在公司内网，有安全风险）。工作站、推送等只做代码与本机回环测试；需要对外开放端口或向第三方发送数据的动作先问用户。用户自己的 Windows 环境可以上公网：需要公网验证时，写好测试步骤（命令、预期现象、要回传什么）请他代测。
- worktree 里缺依赖时，只在 worktree 内建软链：worktree 根 `node_modules` 指向主仓 `node_modules`，`<worktree>/packages/*/node_modules/@tandem/*` 指向本 worktree 的包；**不要改主仓 `node_modules/@tandem/*` 的软链**（否则主仓会构建到 worktree 的旧代码）。
- 多个子代理并行时按文件划分所有权；改共享文件前 `git diff <file>`，不覆盖他人未提交改动；每批构建通过即提交。

## 架构速览
- `packages/server`：Fastify REST + WS；agent 循环 `src/agent/loop.ts`；providers（anthropic / openai 兼容）；工具 `src/tools/`；权限、hooks、MCP、worktree、用量、外部会话 `src/external.ts`、工作站与主机上下文 `src/workstation/`（本机 `local-host/`、执行器 `remote-hosts/`）。
- `packages/web`：React 19 + Tailwind v4 + zustand；`src/components/ui/*` 是统一组件（Button、Menu、Tooltip…），新 UI 必须复用。
- `packages/desktop`（Electron）、`packages/mobile`（Capacitor）；远程连接统一走工作站。
