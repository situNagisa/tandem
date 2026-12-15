<!-- 官方 Anthropic 兼容与 OpenAI 兼容 API 参考页（text-anthropic-api.md / text-openai-api.md）里「Thinking Depth Control」一节，原样截取，两种协议各一段。 -->

### Thinking Depth Control (MiniMax-M4 / MiniMax-M4-Highspeed / MiniMax-M3.1-Flash)

`MiniMax-M4`, `MiniMax-M4-Highspeed`, and `MiniMax-M3.1-Flash` support tuning thinking depth through `output_config.effort`, from `low` through `medium`, `high`, `xhigh`, to `max`; all default to `max` when omitted. Higher levels make the model think more thoroughly, producing more thinking tokens at higher latency.

`MiniMax-M3` does not support tuning thinking depth and ignores `output_config.effort`.

MiniMax models do not support `none`; `DeepSeek-Flash` accepts `none` to disable thinking (see [Compare Models](https://platform.minimax.io/docs/guides/text-models-matrix.md)).

### Thinking Depth Control (MiniMax-M4 / MiniMax-M4-Highspeed / MiniMax-M3.1-Flash)

`MiniMax-M4`, `MiniMax-M4-Highspeed`, and `MiniMax-M3.1-Flash` support tuning thinking depth with `reasoning_effort`, from `low` through `medium`, `high`, `xhigh`, to `max`; all default to `max` when omitted. Higher levels make the model think more thoroughly, producing more thinking tokens at higher latency.

`MiniMax-M3` does not support tuning thinking depth and ignores `reasoning_effort`.

MiniMax models do not support `none`; `DeepSeek-Flash` accepts `none` to disable thinking (see [Compare Models](https://platform.minimax.io/docs/guides/text-models-matrix.md)).
