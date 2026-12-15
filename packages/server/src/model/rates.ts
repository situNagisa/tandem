// 选档（MODEL-4/44）：按提示 token 与请求时间选这一次的单价；菜单展示用头条单价。
import { tierFor } from './tiers.js';
import type { Price, PriceRates } from './types.js';

function plainRates(price: Price): PriceRates {
  return {
    input: price.input!,
    output: price.output!,
    ...(price.cacheRead !== undefined ? { cacheRead: price.cacheRead } : {}),
    ...(price.cacheWrite5m !== undefined ? { cacheWrite5m: price.cacheWrite5m } : {}),
    ...(price.cacheWrite1h !== undefined ? { cacheWrite1h: price.cacheWrite1h } : {}),
  };
}

/** 这次请求适用的单价：先按提示 token 与请求时间选档；没有适用档位时用无分档单价，都没有则 undefined。 */
export function ratesFor(price: Price, promptTokens: number, at: number): PriceRates | undefined {
  const tier = tierFor(price.tiers, promptTokens, at);
  if (tier) return tier.rates;
  return price.input !== undefined && price.output !== undefined ? plainRates(price) : undefined;
}

/** 展示用的单价：有无分档单价取它，否则取第一档。 */
export function headlineRates(price: Price): PriceRates | undefined {
  if (price.input !== undefined && price.output !== undefined) return plainRates(price);
  return price.tiers?.[0]?.rates;
}
