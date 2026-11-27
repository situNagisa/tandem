// 模型资料（MODEL 领域）的唯一入口：官方价格表及其查询、读写、刷新。
//
// 官方单价存放在工作站数据目录的 model-prices.json（首启用 seed.generated.ts 的内置表初始化），
// 计价只读这份表；设置里「模型价格」按厂商配置定价页地址与解析规则，一键刷新后先预览差异再写入。
// 只收官方定价页上逐型号列出的价格，不在型号之间借价：型号名须完全相同，或只差日期后缀
// （`-YYYYMMDD` / `@YYYYMMDD`）与 `-latest`（同一型号的不同写法）。
export { priceFileFor, loadModelPrices, modelPriceTable, updateVendorConfig, applyVendorPrices } from './store.js';
export { normalizeModel, modelNameVariants } from './model-name.js';
export { officialPriceFor, toPrice } from './lookup.js';
export { refreshVendorPrices } from './refresh.js';
export type { Price, PriceRates } from './types.js';
