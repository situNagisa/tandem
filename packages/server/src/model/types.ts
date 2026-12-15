// 价格表的公开类型：每百万 token 一组的单价，以及带档位（MODEL-44）的单价。
import type { ModelPriceTier, UnitPrice } from '@tandem/protocol';

/** 一组每百万 token 的单价（美元）。 */
export type PriceRates = UnitPrice;

/** 一个模型的单价：无分档单价与档位二选一（LiteLLM 的条目两者都有）；没有哪一档适用时用无分档单价。 */
export interface Price {
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite5m?: number;
  cacheWrite1h?: number;
  tiers?: ModelPriceTier[];
}
