// 思考档位的查询入口：官方模型表里这个模型在某种协议下的档位（MODEL-27/28）。
import type { EffortProtocol, ModelEffortSpec, ProviderKind } from '@tandem/protocol';
import { findEntry } from './lookup.js';

/** 官方模型表里这个模型名在该协议下的思考档位；表里没有这个模型或没收录这个协议时没有。 */
export function officialEffortsFor(model: string, protocol: EffortProtocol): ModelEffortSpec | undefined {
  return findEntry(model)?.entry.efforts?.[protocol];
}

/** 账号/分组协议对应的档位协议：Anthropic 兼容一种，其余 OpenAI 兼容各一种；demo 没有。 */
export function effortProtocolFor(kind: ProviderKind): EffortProtocol | undefined {
  if (kind === 'anthropic') return 'anthropic';
  if (kind === 'openai' || kind === 'openai-compatible' || kind === 'gemini' || kind === 'tandem-gateway') return 'openai';
  return undefined;
}
