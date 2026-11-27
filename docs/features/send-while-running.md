# 运行中发送：插队与排队

> 更新：2026-11-27。规格见 [product/features/send-while-running.md](../../product/features/send-while-running.md)（CONV-8…19）；输入框自身的编辑行为见 [composer.md](composer.md)，对话区展示见 [conversation.md](conversation.md)。

## 是什么

模型正在工作（一次请求与它调用的工具）时，用户仍可以补一句。两种发法：

- **插队消息**（运行中按 Enter）：立刻显示为对话末尾的用户气泡，气泡下有「复制」「取消并编辑」「立即插队」三个操作；它不打断正在进行的这一步，等这一步结束后、模型发下一次请求之前送达。
- **排队消息**（运行中按 Ctrl/Cmd+Enter）：不进对话流，显示在输入框上方的队列条里「N 条消息已排队」，每条一条，带「立即发送」「编辑」「删除」。本轮结束后依次发出，每条是独立的一轮，下一条等上一条那一轮结束再发。

模型空闲时 Enter 照常发送；Ctrl+Enter 与 Enter 相同。以 `/` 开头的命令（未识别的 `/xxx` 同样按命令处理）与 `#记住` 记忆指令运行中也只作为排队消息。

## 送达规则

- 插队消息在**这一步结束后、下一次请求之前**按发送顺序送达（工具结果之后），模型的下一次请求带上它们，在同一轮里据此调整；送达后气泡操作消失、显示「已插队」；对话流按服务端历史的真实顺序渲染（插队消息在它被送达的那一步工具结果之后、这条回复之前，与模型所见一致）。
- 插队消息属于它被送达时所在的那一轮：轮次条、大纲、会话图不为它新增条目，回退/重试等按轮的操作把它算作该轮的一部分。
- 这一步之后本轮正好结束（模型给出最终回答、没有后续步骤）时，待送达的插队消息作为新的一轮发出，先于排队消息。
- 「立即插队」中断当前这一步（模型输出或工具执行，已产生的内容保留），随即送达所有待送达的插队消息，模型在同一轮里继续；队列条里的「立即发送」中断当前一轮，把这一条作为新的一轮立刻发出，其余排队消息仍按序。
- 点停止：中断当前一轮，待送达的插队消息与排队消息随后依次发出，先插队、后排队。
- 「取消并编辑」「编辑」把消息从对话/队列里取出，文字、图片与引用条目回到输入框（不覆盖已有草稿：现有草稿在前，取回的内容在后）；「删除」直接丢弃。

## 服务端状态（刷新后仍在）

- 插队消息以普通用户消息保存在会话历史里，`delivery: 'pending-steer'` 待送达、`'steered'` 已送达；并入当前轮的再带 `inTurn: true`。
- 排队消息不进会话消息，保存在会话记录的 `pendingQueue` 里；「立即发送」取出的那一条另存 `pendingPriority`。
- Host 重启恢复完成后，没有未完成回合、但有这两类待送达消息的会话按「立即发送 → 插队 → 排队」的顺序各发一轮；重启前发的消息不会丢。
- 会话快照（WS `session_snapshot` / `GET /api/sessions/:id`）的 `session.pending = { steer, queued }` 恢复刷新后的气泡操作与队列条；变化时服务端推 `pending` 事件，收回消息推 `message_removed`。
- 客户端消息：`send` 带 `mode: 'steer' | 'queue'`、`cancel_pending`、`send_pending_now`；REST 为 `POST /api/sessions/:id/pending/:pendingId/{cancel,send-now}`。

## 实现入口

- 服务端：`packages/server/src/host/turns.ts`（`send` / `pendingOf` / `removePending` / `sendPendingNow` / `drainQueue` / `deliverSteerMessages`）、`agent/loop.ts`（步骤级取消与送达点）、协议 `Message.delivery`、`Session.pending`。
- 前端：`components/chat/UserMessage.tsx`（气泡操作与「已插队」）、`components/composer/QueueBar.tsx`（队列条）、`composer/useComposerSend.ts`（Enter / Ctrl+Enter）、`store/appStore/messagesSlice.ts`（发送 mode 与乐观状态）。

## 验收

- 单测：`packages/server/test/send-while-running.acceptance.test.ts`（CONV-8…19）。
- 回归（`e2e/regression.mjs`）：[CONV-8]…[CONV-19]、「反馈16#11：运行中 Enter 发出的插队消息送达后留在所在轮次里」。
