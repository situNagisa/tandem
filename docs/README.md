# 文档地图

这里放工程笔记；产品是什么、规则是什么看 `product/`（`product/README.md`、`product/principles.md`）。

## 工程笔记

- [HANDOFF.md](HANDOFF.md)：进行中与等用户的事项。
- [architecture.md](architecture.md)：模块地图、数据流、「改 X 去哪里」。
- [workstation.md](workstation.md)：工作站与主机上下文的模型。
- [design.md](design.md)：界面原则 P01–P22，待并入 `product/`。

## 进行中步骤的契约

`contracts/<步骤>.md`：跨多个子代理的步骤，动手前由协调者写下模型、接口与行为，验收测试与实现都以它为准。步骤合入后删除，长期有效的内容并入 [architecture.md](architecture.md)。

## 尚未迁入 product 的功能说明

- [composer.md](features/composer.md)：输入框的 Markdown 编辑与着色、输入 token 估算。
- [conversation.md](features/conversation.md)：轮次大纲与用量着色、消息与轮次耗时、上下文卡。
- [devices.md](features/devices.md)：跨 Host 的 ADB 与串口（界面里的「设备」面板）。
- [executor.md](features/executor.md)：瘦执行器 tandem-exec 的连接、协议与接入产品的方式。
- [feedback.md](features/feedback.md)：反馈模式的采集、实时落盘与 .tfb 包结构。
- [gateway.md](features/gateway.md)：模型请求经一台 Host 统一转发、限流、记账。
- [mobile-preview.md](features/mobile-preview.md)：调试版在电脑上模拟手机尺寸与触摸。
- [model-accounts.md](features/model-accounts.md)：分组 Key 保护、拉取模型、账号级配置的界面与规则。
- [release.md](features/release.md)：版本、签名、更新源与上架材料。
- [routing.md](features/routing.md)：自动路由与分工路由。
- [sandbox.md](features/sandbox.md)：写入保护、Bash 静态分析与网络白名单。
- [secrets.md](features/secrets.md)：项目 Secrets 的加密注入与输出脱敏。
- [session-graph.md](features/session-graph.md)：右栏 git graph 的画法与交互。
- [session-tree.md](features/session-tree.md)：分叉与原会话共用的侧栏行与拓扑。
- [share.md](features/share.md)：内网只读分享链接。
- [taskboard.md](features/taskboard.md)：卡片即后台会话，卡与卡有依赖、审批门与预算。
- [wiki.md](features/wiki.md)：项目 Wiki 的阅读区与增量生成。

## 代测步骤

- [devices.md](test-guides/devices.md)：工作站与设备共享的真实设备代测。
- [mobile-debugging.md](test-guides/mobile-debugging.md)：真机页面投屏与手机预览。
- [pr-ci.md](test-guides/pr-ci.md)：PR / CI 集成的 Windows 实机代测。
- [workstation.md](test-guides/workstation.md)：工作站注册登录、添加主机与授权。

功能迁入 `product/features/` 后，删除这里同名的说明。
