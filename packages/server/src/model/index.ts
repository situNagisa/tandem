// 模型资料（MODEL 领域）的唯一入口：官方模型表（单价、单次输出上限、思考档位与上下文长度）及其查询、读写、刷新。
//
// 官方数据存放在工作站数据目录的 model-prices.json（首启用 seed.generated.ts 的内置快照初始化），
// 计价、输出上限与上下文长度只读这份表；设置里「模型价格」按厂商配置一条或多条解析规则，
// 一键刷新后先预览差异再写入。只收官方页面上逐型号列出的数据，不在型号之间借价：
// 型号名须完全相同，或只差日期后缀（`-YYYYMMDD` / `@YYYYMMDD`）与 `-latest`。
import type { ModelPriceVendor } from '@tandem/protocol';
import { DEFAULT_VENDORS } from './seed.generated.js';

export { priceFileFor, loadModelPrices, modelPriceTable, updateVendorConfig, applyVendorPrices } from './store.js';
export { normalizeModel, modelNameVariants } from './model-name.js';
export { officialPriceFor, toPrice } from './lookup.js';
export { officialEffortsFor, effortProtocolFor } from './efforts.js';
export {
  DEFAULT_MAX_OUTPUT_TOKENS,
  outputLimitFor,
  inheritedOutputLimitFor,
  missingOutputLimitMessage,
  type OutputLimit,
} from './output-limit.js';
export {
  contextWindowFor,
  effectiveContextWindowFor,
  inheritedContextWindowFor,
  missingContextWindowMessage,
  NARROW_CONTEXT_WINDOW,
  type ContextWindow,
  type InheritedContextWindow,
} from './context-window.js';
export { refreshVendorPrices, fetchVendorModels } from './refresh.js';
export type { Price, PriceRates } from './types.js';

/** 内置快照里的厂商（规则与已收录数据），快照脚本据此抓取官方页面。 */
export function defaultVendors(): ModelPriceVendor[] {
  return structuredClone(DEFAULT_VENDORS);
}
