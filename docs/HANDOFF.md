# 交接页（任何新会话先读这一页，再读 AGENTS.md）

更新：2026-12-15。目的：协调者的会话很长，随时可能换一个全新会话接手；这一页让接手者 5 分钟内知道"现在在哪、正在做什么、在等谁"。

## 当前版本
- 已发布 v0.4.6（本地标签，未 push）。产物在 Windows「下载」：`Tandem-Setup-0.4.6-x64.exe`（发布版）、`Tandem-Setup-0.4.6-debug-x64.exe`（调试版）、`tandem-release.apk/.aab`、`tandem-debug.apk`、`latest.yml`（指向 0.4.6 发布版）。
- 发布流程：`node scripts/release.mjs <版本>`（先在 `packages/web/src/lib/changelog.ts` 手写导览条目，否则脚本会中止）→ `node scripts/check.mjs` 全过 → `npm run apk:release -w @tandem/mobile`、`npm run apk -w @tandem/mobile`、`npm run dist:win -w @tandem/desktop`（发布版）、`npm run dist:win:debug -w @tandem/desktop`（调试版）。**check 不过不打包。** 先打发布版、最后再跑一次 `dist:win`，否则调试版会覆盖 `latest.yml`。
- **发给用户体验用调试版，正式发布用发布版**：调试版走 `npm run build:debug` + `npm run apk -w @tandem/mobile`（`tandem-debug.apk`）+ `npm run dist:win:debug -w @tandem/desktop`（`Tandem-Setup-<版本>-debug-x64.exe`），带反馈模式、演示工作区、体验清单与调试角标；正式包走 `apk:release` + `dist:win`，不含这些功能。桌面调试版与发布版同一 appId/安装目录，不能同时安装。构建开关与清单见 `docs/features/release.md` 第 0 节。
- 安卓签名密钥：`~/.tandem-release/`（不在仓库；用户需离线备份）。

## 正在进行
- 2026-12-15 价格页档位格改为「拉开就是预设列表，档位归预设所有并带 auto」，两种协议各一个下拉，数值编辑框只占本格，预设与档位右键弹窗用 ui/Menu 紧挨鼠标弹出、列表调窄（规格 MODEL-27/30/31/32/46/47 已同步，main `0155c60`）；只改了前端，刷新页面即生效，不用重启。验收测试与 e2e（`thinking-effort.acceptance`、`model-table.acceptance`、[MODEL-27/29/30/31/32/41/46/47]、#7-05）还没按新模型改，等产品所有者实机看过再派子代理改；「LiteLLM」预设因数据里没有思考强度没做。
- 2026-12-15 模型价格改造（MODEL-38…47）已合入 main，等用户实机验证；全量 `node scripts/check.mjs` 与回归在后台跑，结果出来再报。单价、最大输出、上下文长度与思考档位都按「模型价格」页手填 → 官方模型表 → LiteLLM 取（档位再往后是上游声明）；分组只留倍率；最大输出没有默认值，三处都查不到时不能发送；「只在 LiteLLM 里有的型号」一栏已删。升级后 `model-prices.json`（v7）改名保留并按内置快照（2026-12-15 重新生成）重建，`model-prices-custom.json` 记下按型号名选好的思考档位预设。其中 MODEL-47（预算形状下新增的档位没有预算时按 1024 token 发送）是协调者按契约与验收测试补进规格的，用户未确认；不同意就改成发送时报错，或预算形状下不允许新增档位。
- 最近一次给用户的包：2026-12-11 20:28 的调试版（main 44b19cd：思考档位随模型价格页从官方页面拉取，MODEL-27…32；minmax 分组里的 `m4` 改名 `minimax-m4`；数据文件格式版本 7，旧文件改名保留后按内置快照重建）。规格 29e254d、协议 daf9e30、契约 f372adb（合入后已删）、验收测试 0771349/533a593/847e632（豁免已登记）、实现 13c8326/eaf1166/aaa930e/b818d10/99f13ba、仲裁 905d5bf。检查：全量 `node scripts/check.mjs` 的 test / smoke / release 通过；回归 319/320，唯一失败是 [MODEL-5] 按固定列序取单元格（新增一列后取错），改成按表头定位后 MODEL 相关 25 条全过。他数据的副本上：minimax-m4 / minimax-m3.1-flash 五档默认 max，minimax-m3 没有，deepseek 两个型号三档默认 high；实际刷新两家的官方页面，结果与快照一致。
- 2026-11-27 **治理**（产品所有者委托协调者全权处理，目标：一个干净、读得懂、迭代后仍可维护的版本）：做法在 `product/principles.md`，步骤与进度在 `product/ROLLOUT.md`，接手先看表里第一个未完成的行。基线标签 `pre-governance-20261127`（等于用户手上 11-27 18:25 的调试包）。治理期间新功能暂停，用户碰到的问题按 ROLLOUT 的顺序并入。
- 治理第 5 步（上下文长度只有一个来源）与第 7 步（线、轮与位置）已完成：规格 `product/features/context-length.md`、`product/features/turn-jump.md`、`product/features/compaction-line.md`，长期有效的约定在 `docs/architecture.md`（第 4 节「线、轮与位置」、第 6 节模型表一行）。下一步看 `product/ROLLOUT.md`：第 6 步（计价路径合一、思考档位的来源）、8b 余下的账号设置组件、第 9 步其余领域。
- 真实数据验收的做法：`cp -r ~/.tandem /tmp/<目录>/h`，删掉副本里的 `local-host/schedules.json`、`boards`、`tasks`、`evals`、`demo-host`、`remote-hosts`，把每个会话 meta 里的 `runState` 去掉（否则会续跑真实会话），用 `step7` 的构建以 `TANDEM_HOME` 指向副本、独立端口启动；要发消息的会话先改成默认权限、提示词写明不调用工具；启动后先对比副本与原数据里每个会话的标题、消息条数、更新时间（升级不应改动任何旧会话）；测完删除副本。验收脚本自己写（放 `e2e/zz-*.tmp.mjs`，用完删）。 两个集成分支合并之后、合入 main 之前也要这样走一遍升级（旧的数据文件、旧会话）：第 5 步与第 7 步各自通过、合起来才暴露了两处问题（见 `product/escapes.md`）。
- 真实数据验收里看到、还没处理的（按影响排序，前两条等产品所有者定）：① 手动压缩失败时原因只出现在一闪而过的提示条里，对话区只有「回合执行出错 · 重试 · 详情」，点「详情」看不到原因；② 模型菜单「上下文」那一行右侧的值写的是「完整 / 200K」，展开后的选项叫「跟随模型 / 只用 200K」，两处叫法不一致；③ `packages/web` 没有开「未使用的局部变量」检查，这次有一个回调定义了却没接上就是这样漏掉的（列入第 9 步）；④ 全量回归里 [MODEL-23]、[MODEL-25] 两条界面用例在机器负载高时偶发超时（单跑通过）；⑤ CPU 4 倍节流下跳到未加载的轮，换窗口那一帧 240–470ms（内容首次挂载的 Markdown 与高亮），不节流 60–70ms；⑥ 已有数据里的演示账号（demo-model）上下文长度与输出上限显示「未知」，重新进入演示工作区会按现在的定义更新（未验证）；⑦「换窗口后按估计高度误判已盖满」这处修正还没有能证明它会失败的回归种子（需要一段首次挂载只有十几条消息、真实总高只比视口多几十像素的外部会话），其余三处真实数据上的原因都有断言。
- 官方模型表：八家都取原厂官方页面（规则在「模型价格」页可改；`pages`、`text`、`efforts` 三种形状见 `docs/architecture.md`）。内置快照 2026-12-15 按同一套规则重新生成：Anthropic 21、OpenAI 64、Gemini 11、DeepSeek 2、GLM 23、Kimi 6、Qwen 29、MiniMax 4 个型号；官方定价页上撤下的型号（Gemini 2.5 Flash、2.5 Pro）不在表里。官方没逐型号公布的就是未知。通义单价取国际站美元价、China (Beijing) 地域。回归里有两条用例钉着内置快照的具体价格（R08、R65），快照变化时会失败，届时改成自备模型表。真实网关现状：`ai gateway` 账号的 aws 分组额度用尽、coding 分组无可用账号，实测只能用 deepseek-v4 分组（映射 deepseek-v4-pro → claude-opus-4-8、deepseek-flash → claude-sonnet-5），且只在 /tmp 的数据副本里用。
- 启动方式：`npm start` 即工作站（8481，数据 ~/.tandem，本机主机在 ~/.tandem/local-host）。产品不做启动时的数据布局检测（用户明确要求）。
- 瘦主机（用户定的方向）：agent/会话/工具在工作站，远程机器只跑 Go 单文件执行器（packages/executor，出站 WSS，双向认证），说明见 `docs/features/executor.md`。已接入产品（一行命令装执行器，工作站 `executor/hub.ts` 为每台执行器建远端 Host 上下文）；待做：设备/浏览器/MCP、断线续跑、远端检查点回退、自更新。等用户 Windows 代测（`docs/test-guides/workstation.md`）。原则：最小可用。
- 待做（治理之后）：反馈2102#07 @ 选择文件（可选文件夹、选中后蓝字只显示文件名）；「验证策略」维度；任务看板空状态加用途说明；regression 跑完偶尔不退出；UI 打分卡 U3 芯片/徽标等用户选。

## 等用户实机验证（我这边只能模拟）
按价值排序：
0. 模型价格页（重启工作站后）：格子点击手填与「自定义」标记、思考档位下拉与预设、多行档位与区间标注、刷新预览里的冲突选择、「清空手填值」；MiniMax 分组对话能正常发送
1. Windows 一行命令添加主机：`docs/test-guides/workstation.md` 五之二（重新生成令牌后复制命令到 PowerShell 执行；窗口停在"已连接工作站"即成功；失败请把窗口输出发回）
2. 账号级模型账号与旧主机 profiles 迁移：登录工作站后设置 → 账号与模型应显示账号级数据；加入工作站的主机本地 `profiles.json` 应在上传后删除，主机目录搜不到 Key 明文
3. 余额查询：给账号选自动/平台/自定义查询，设置列表与模型菜单应显示余额；失败显示「—」，点刷新强制重查
4. 审批内联：需要授权时审批应作为对话里的一条消息出现在工具之后，处理完原位留结果，输入框保持可用
5. 桌面与 Edge 网页端的调试账号自动登录（回环地址打开即进，不闪登录页）
6. 桌面调试版反馈草稿目录实时写入与关窗后恢复（WSL 无法启动 Electron，未实测）：进反馈模式写 2 条 → 看「下载/Tandem 反馈/草稿-…」有文件 → 关窗重开提示已恢复 → 导出 .tfb 改 .zip 能解压
7. 手机预览与真机调试触摸：`docs/features/mobile-preview.md`、`docs/test-guides/mobile-debugging.md`（Windows 调试版打开预览、触摸滑动、旋转；调试 APK 的 chrome://inspect）
8. 工作站服务模式：`docs/test-guides/workstation.md`（注册/登录、添加主机、绑定码、授权）
9. 工作站与设备共享：`docs/test-guides/devices.md`（安卓手机 + USB 串口板，两台机器）
10. 账号制：`docs/test-guides/workstation.md`
11. 手机审批（局域网本地通知）、PR/CI（`docs/test-guides/pr-ci.md`）、Windows 路径与中文编码
用户可以先用「设置 → 关于 → 演示工作区 / 体验清单」体验，反馈用反馈模式导出 `.tfb` 发飞书（旧 `.json` 仍可解包）。

## 等用户决定
- 保存分组时，Key 输入框里已填但还没按回车确认的内容，要不要当作已确认一起保存（2026-11-26 问过，未答）。
- 分工默认「适度」后，主会话只在明显独立的多步任务上开放 Task（以前模型随时可派），接受吗？「验证策略」何时做？命令面板「切换委派倾向」标题未改（`lib/commands.ts` 被其他子代理占用），现在统一改名吗？
- UI 打分卡 U3（芯片/徽标，推荐 B）、反馈1919#01 完成提示（推荐 C 完成勾）——图已发飞书，用户未选
- 是否准备上架（需补隐私政策页、权限说明；软著与商店账号由用户办）——见 docs/features/release.md
- 桌面代码签名是否购买证书——见 docs/features/release.md

## 用户已定的方向（不要回退）
`docs/design.md` 的 P01–P22 是原则；具体决定在 `scripts/decisions-check.mjs`、`ui-audit` 与回归「用户决定」检查里。最近的：暂不做 iOS；做任务看板；工作站与设备共享；账号制；分工路由（不在同会话切模型、简单任务不能变复杂、要能人工选择）；输入框「分工 × 取向」（2026-11-10 用户原话，见 decisions-check route-labels）；宽内容与正文同宽；消息时间/用量悬停显示；添加远程主机统一通过工作站一行命令。
## 没有用户时怎么推进
- 自用测试闭环：代理用户用真实账号副本走 5 个真实任务 → 用反馈模式记录 → 在概念的家里修并补行为测试 → 下一轮复验。
- 新功能来自用户提议与自用测试发现；治理期间暂停。
- 巡检：低频巡检 cron（每天 09:23/13:23/17:23/21:23），一切正常不打扰用户。

## 协调者工作习惯（踩过的坑）
- 子代理会卡在"等一个问题的回复"上：prompt 里写明"不要提问、不要等待回复，拿不准选最保守的做法并在回复中列出"；卡住时先 interrupt 再 send_message 唤醒，二次卡住就换新子代理接手（把它留下的改动交代清楚）。
- heavy 档子代理多次长时间只读不写；优先 midheavy/standard，任务拆小、写明第一步命令。
- 多个子代理并行时按文件划分；各自只 add 自己的文件；验证已提交状态用干净 worktree。
- 不读 git remote 的值、不 push；不连公网；测试 Host 一律 TANDEM_HOME=/tmp/…；不用 pkill -f。
- 回归跑的是 web 的构建产物：只改源码不构建，新界面在回归里不存在。新增 lucide 图标后要跑 `node scripts/feedback-adjust-icons.mjs` 重新生成。
- 回归用例之间会经共享会话、最近使用的模型、固定的轮互相影响：全量失败而 `--only` 单跑通过时，用 `--from/--to` 与重复 `--only` 找前序用例；时序类问题用 CDP `Emulation.setCPUThrottlingRate` 放大。
