# 回复原样回传

> 领域：CONV、MODEL
> 状态：已确认（2026-11-27）

模型的每次回复，除了看得见的文字，还带着上游要求在后续请求里原样带回的内容：思考的签名与加密数据、推理过程文本、工具调用的编号与参数。带不回去，模型就丢了前面的推理，工具循环里每一步都要从头想；有的上游还会直接拒绝请求。

各上游的要求（外部约束）：
- Anthropic：思考块的签名、加密思考块的数据，原样带回；同一轮的工具循环里必须带。参见 [Steering thinking](https://platform.claude.com/docs/en/build-with-claude/thinking-steering-and-cost)。
- DeepSeek（OpenAI 兼容）：请求带工具时，此前所有轮的 `reasoning_content` 都要带回，缺了返回 400。参见 [Thinking Mode](https://api-docs.deepseek.com/guides/thinking_mode/)。
- Gemini 3（OpenAI 兼容）：带函数调用的回复里的 `thought_signature` 要带回，缺了返回 400；签名不得截断、拆分、合并。参见 [Thought signatures](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/thinking/thought-signatures)。

意图：用户感觉不到这件事：不论换哪家上游，模型在工具循环里和之后的轮次里推理都是连续的。

必须：
- **CONV-22** 上游要求带回的内容连同回复一起保存：在工作站与主机之间转发、写盘、重新读入之后保持完整，不被丢弃、截断、拆开或合并。
- **CONV-23** 之后的每一次请求，按各上游的要求带回这些内容：同一轮里工具循环的每一步，以及之后的轮次（带回多少轮由上游型号的规则决定）。
- **CONV-24** 没有完整凭证的回复块（例如被输出上限截断的思考）不带回，也不因此让请求被上游拒绝。
- **CONV-25** 对话历史里的每个工具调用都有与它配对的结果，包括被中断、被截断、执行失败的。

自由：各上游的转换细节、内部存储格式。

验收测试：packages/server/test/history-replay.acceptance.test.ts
