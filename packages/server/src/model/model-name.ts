// 模型名归一：去掉供应商前缀、小写；同一型号的写法（日期后缀、-latest）只在这些变体之间匹配。

/** 去掉供应商前缀后的小写模型名，兼容 openrouter 的 "vendor/model" 写法。 */
export function normalizeModel(model: string): string {
  const lower = model.trim().toLowerCase();
  const slash = lower.lastIndexOf('/');
  return slash >= 0 ? lower.slice(slash + 1) : lower;
}

/** 同一型号的允许写法：原名、去掉日期后缀（-YYYYMMDD / @YYYYMMDD）、去掉 -latest。 */
export function modelNameVariants(model: string): string[] {
  const name = normalizeModel(model);
  if (!name) return [];
  const out = [name];
  const noDate = name.replace(/[-@]\d{8}$/, '');
  if (noDate !== name) out.push(noDate);
  const noLatest = name.replace(/-latest$/, '');
  if (noLatest !== name) out.push(noLatest);
  return [...new Set(out)];
}
