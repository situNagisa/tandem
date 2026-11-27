// 内置规则的核对：数据文件里的厂商规则若仍等于下面记录的某个内置版本（用户没改过），
// 读取时替换成 seed.generated.ts 里的当前内置规则；用户改过的规则与地址不动。
import type { ModelPriceRule, ModelPriceVendor } from '@tandem/protocol';
import { sameRule } from './normalize.js';
import { DEFAULT_VENDORS } from './seed.generated.js';

const RECORDED_RULES: Record<string, { source: string; rule: ModelPriceRule }> = {
  anthropic: {
    source: 'https://platform.claude.com/docs/en/about-claude/pricing',
    rule: { type: 'html-table', table: 'table', columns: { model: 0, input: 1, output: 2, cacheWrite: 3, cacheRead: 4 } },
  },
  deepseek: {
    source: 'https://api-docs.deepseek.com/quick_start/pricing',
    rule: { type: 'html-table', table: 'table', columns: { model: 0, input: 1, cacheRead: 2, output: 3 } },
  },
  kimi: {
    source: 'https://platform.moonshot.cn/docs/pricing/chat',
    rule: { type: 'html-table', table: 'table', columns: { model: 0, input: 1, output: 2 } },
  },
};

/** 把仍等于某个内置记录值的规则/地址换成当前内置值；返回是否有改动。 */
export function upgradeVendorDefaults(vendors: ModelPriceVendor[]): boolean {
  let changed = false;
  for (const vendor of vendors) {
    const previous = RECORDED_RULES[vendor.id];
    const next = DEFAULT_VENDORS.find((item) => item.id === vendor.id);
    if (!previous || !next) continue;
    if (next.source !== previous.source && vendor.source === previous.source) {
      vendor.source = next.source;
      changed = true;
    }
    if (next.rule && sameRule(vendor.rule, previous.rule)) {
      vendor.rule = structuredClone(next.rule);
      changed = true;
    }
  }
  return changed;
}
