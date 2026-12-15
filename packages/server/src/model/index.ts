// 模型资料（MODEL 领域）的唯一入口：官方模型表、LiteLLM 汇总数据、价格页手填值与思考档位预设的查询、读写、刷新。
//
// 官方数据存放在工作站数据目录的 model-prices.json（首启用 seed.generated.ts 的内置快照初始化），
// 计价、输出上限、上下文长度与思考档位逐字段按 价格页手填值（model-prices-custom.json）→ 官方模型表 →
// LiteLLM 的 model-prices-litellm.json（没有本地副本时用 litellm.generated.ts 的快照，MODEL-36）取；
// 取值链的最后一步是内置演示模型表（demo.ts）。
// 设置里「模型价格」按厂商配置一条或多条解析规则，一键刷新时先拉 LiteLLM，再抓官方页面；
// 官方数据只收页面上逐型号列出的值，不在型号之间借价：型号名须完全相同，或只差日期后缀
// （`-YYYYMMDD` / `@YYYYMMDD`）与 `-latest`。
import type { ModelPriceVendor } from '@tandem/protocol';
import { DEFAULT_VENDORS } from './seed.generated.js';

export { priceFileFor, loadModelPrices, modelPriceTable, updateVendorConfig, applyVendorPrices } from './store.js';
export { normalizeModel, modelNameVariants } from './model-name.js';
export { customEntryFor, findEntry, litellmEntryFor, litellmVendorView, missingPriceMessage, priceFor, toPrice } from './lookup.js';
export { headlineRates, ratesFor } from './rates.js';
export {
  customEffortsFor,
  effortProtocolFor,
  effortsFor,
  effortToSend,
  officialEffortsFor,
  type EffortOptions,
  type EffortSend,
} from './efforts.js';
export { EFFORT_LEVEL_NAME_MESSAGE, isEffortLevelName } from './effort-level.js';
export {
  missingOutputLimitMessage,
  outputLimitFor,
  type OutputLimit,
} from './output-limit.js';
export {
  contextWindowFor,
  effectiveContextWindowFor,
  missingContextWindowMessage,
  NARROW_CONTEXT_WINDOW,
  type ContextWindow,
} from './context-window.js';
export { refreshVendorPrices, fetchVendorModels } from './refresh.js';
export {
  LITELLM_URL,
  litellmFileFor,
  litellmTable,
  loadLitellm,
  parseLitellm,
  refreshLitellm,
} from './litellm.js';
export type { Price, PriceRates } from './types.js';
export { customFileFor, customTable, saveCustomPrices } from './custom.js';
export { clearVendorCustom, setCustomCell } from './custom-cell.js';
export {
  createPreset,
  deletePreset,
  presetById,
  presetFileFor,
  presetFitsProtocol,
  PresetNotFoundError,
  presetNotice,
  presetProtocol,
  presetTable,
  shapeMismatchMessage,
  updatePreset,
  validatePreset,
} from './presets.js';
export {
  presetAffected,
  previewConflicts,
  remoteValuesBefore,
  resolveConflicts,
  unchosenConflicts,
  type RemoteValue,
} from './conflicts.js';
export { DEMO_MODELS, demoEntryFor } from './demo.js';
export { presetForMigratedModel } from './preset-migration.js';
export { tiersProblem } from './tiers.js';

import { customRevision } from './custom.js';
import { presetRevision } from './presets.js';

/** 能力缓存键的一部分：手填值文件与预设文件两个 revision 拼成的字符串，任一写盘后变化。 */
export function valueRevision(): string {
  return `${customRevision()}:${presetRevision()}`;
}

/** 内置快照里的厂商（规则与已收录数据），快照脚本据此抓取官方页面。 */
export function defaultVendors(): ModelPriceVendor[] {
  return structuredClone(DEFAULT_VENDORS);
}
