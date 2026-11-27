// Tandem 协议：host 守护进程（server）与各端客户端（web/桌面/手机）之间的契约。
// REST 用于 CRUD，WebSocket (/ws) 用于实时事件。所有请求带 Authorization: Bearer <hostToken>
// （WebSocket 用 ?token=）。

// 各领域共用的基础类型：分工策略与会话执行环境。
export * from './base.js'

// 主机信息、诊断、命令沙箱、预算与配置迁移。
export * from './host.js'

// Host 设置文档：语音、上下文、设备与各领域的设置片段汇总。
export * from './host-settings.js'

// Host 工具：浏览器、应用预览、语音转写、文件系统。
export * from './host-tools.js'

// 项目 Secrets（加密保存、接口只回元信息）。
export * from './host-secrets.js'

// 自建 Key 网关：路由、令牌、成员用量与请求日志。
export * from './host-gateway.js'

// 项目记忆与项目 Wiki。
export * from './host-projects.js'

// 设备与串口：设备列表、挂载、串口租约、adb / logcat。
export * from './devices.js'

// 工作区身份与账号：角色、主机登记、登录令牌。
export * from './workspace-accounts.js'

// 工作站服务接口：注册、主机绑定、邀请与审计。
export * from './workstation.js'

// 模型账号、分组与 Key、余额查询、模型能力。
export * from './model.js'

// 价格表：厂商解析规则、单价条目与刷新预览。
export * from './model-prices.js'

// 用量与花费：单次请求用量、会话按模型拆分、按天统计行。
export * from './model-usage.js'

// 自动模型路由与分工路由：候选池、打分、计划与确认。
export * from './model-routing.js'

// 账号级模型账号：工作站下发给主机的账号资料快照与导入。
export * from './model-workspace-accounts.js'

// 执行权限：审批请求、权限规则与建议、Hooks、计划模式。
export * from './exec-permissions.js'

// 检查点、改动审阅与提交前 AI 评审。
export * from './exec-changes.js'

// 版本控制：仓库能力、PR 与 CI 状态。
export * from './exec-vcs.js'

// 执行入口：斜杠命令、Skills、MCP 服务器、后台任务。
export * from './exec-tools.js'

// 可配置提示词：键、分类与当前文本。
export * from './exec-prompts.js'

// 会话消息：内容块、消息、待送达队列与轮次判断函数。
export * from './conversation-messages.js'

// 会话：摘要、完整会话、创建/更新输入、外部会话、会话分页与轮次大纲。
export * from './conversation.js'

// 配额预估与会话交接：策略、状态与剩余轮数。
export * from './conversation-handoff.js'

// 上下文占用与系统提示注入段落。
export * from './conversation-context.js'

// 会话只读分享：创建、信息与公开页。
export * from './conversation-share.js'

// 会话树：会话图拓扑与子代理预设。
export * from './session-tree.js'

// 自动化：定时任务与评测。
export * from './automation.js'

// 任务看板：看板、卡片、执行配置与合并。
export * from './automation-board.js'

// 查找：全文搜索索引与收件箱事件流。
export * from './nav.js'

// 传输层：WebSocket 客户端与服务端消息。
export * from './transport-ws.js'

// 传输层：主机经隧道代理模型请求的输入与流式事件。
export * from './transport-model-proxy.js'

// 演示工作区：场景与当前状态。
export * from './demo.js'
