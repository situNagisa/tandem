// 价格表的公开类型：每百万 token 一组的单价，以及带分段价的单价。
import type { UnitPrice } from '@tandem/protocol';

/** 一组每百万 token 的单价（美元）。 */
export type PriceRates = UnitPrice;

export interface Price extends UnitPrice {
  /** 单次请求提示 token 超过 threshold 时整条请求改用这份单价（如 Haiku 5.5 的 100K 分段）。 */
  longPrompt?: { threshold: number; rates: PriceRates };
}
