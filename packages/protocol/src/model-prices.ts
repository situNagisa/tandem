// 价格表：厂商解析规则、单价条目与刷新预览。

import type { UnitPrice } from './model.js'

/** 官方单价（每百万 token 美元）；缓存价逐型号收录，缺省时按协议倍率折算。 */
export interface ModelPriceInfo {
  input: number;
  output: number;
  cacheRead?: number;
  /** 缓存写（5 分钟 TTL）。 */
  cacheWrite?: number;
  /** 缓存写（1 小时 TTL），仅官方表逐型号收录时下发。 */
  cacheWrite1h?: number;
  /** 价格来源：分组自定义单价，或内置官方价（菜单显示「参考价」）。 */
  source?: 'custom' | 'builtin';
  /** 官方价（未乘倍率），仅在倍率不为 1 时下发，用于 tooltip 说明。 */
  officialInput?: number;
  officialOutput?: number;
  /** 实际生效的分组倍率；缺省视为 1。 */
  groupMultiplier?: number;
}

/** 官方价解析规则：JSON 数组、HTML 表格（可转置）、Markdown 表格，或页面脚本里内嵌的表格。 */
/** 解析规则的列映射；`cacheWrite` 指缓存写 5m，`cacheWrite1h` 指缓存写 1h。 */
export type ModelPriceColumns = Partial<
  Record<'model' | 'input' | 'output' | 'cacheWrite' | 'cacheWrite1h' | 'cacheRead', number>
>;

export type ModelPriceRule = {
  /** 实际抓取地址；缺省用厂商的 source（界面上的来源链接）。 */
  url?: string;
  /** 读到这段文字就停止读取；用于 llms-full.txt 这类整站合并的大文件。 */
  until?: string;
} & (
  | { type: 'json'; path?: string }
  | {
      type: 'html-table';
      table?: string;
      /** 列映射；转置表（transpose）可省略。 */
      columns?: ModelPriceColumns;
      /** 表是转置的（型号为列、价格项为行）时为 true。 */
      transpose?: boolean;
      /** 转置表的型号名所在行（首列文字），默认 MODEL。 */
      modelRow?: string;
      /** 转置表里每个价格项对应的行文字（包含即可）。 */
      rows?: Partial<Record<'input' | 'output' | 'cacheRead' | 'cacheWrite' | 'cacheWrite1h', string>>;
      /** 同一价格项有多行（如 PEAK / OFF-PEAK）时只取包含这段文字的行。 */
      variant?: string;
    }
  | {
      type: 'markdown-table';
      /** 表头包含这段文字的那张 Markdown 表格；缺省取第一张。 */
      header?: string;
      columns: ModelPriceColumns;
    }
  | {
      /** 页面脚本里以 JSX `rows:[[…]]` 内嵌的表格（Mintlify DocTable）。 */
      type: 'script-table';
      columns: ModelPriceColumns;
    }
);

/** 厂商价格表里的一条模型单价（每百万 token 美元）。 */
export interface ModelPriceEntry extends UnitPrice {
  model: string;
  /** 分段价：单次请求提示 token 超过 threshold 时整条按 rates 计。 */
  longPrompt?: { threshold: number; rates: UnitPrice };
}

/** 一个厂商的官方价获取方式与已收录单价。 */
export interface ModelPriceVendor {
  id: string;
  label: string;
  /** 定价页地址，界面上作为来源链接。 */
  source: string;
  /** 一键刷新用的解析规则；缺省按 JSON `models` 数组解析。 */
  rule?: ModelPriceRule;
  /** 最近一次写入/刷新日期（YYYY-MM-DD）。 */
  updatedAt?: string;
  models: ModelPriceEntry[];
}

export interface ModelPriceTable {
  version: number;
  /** 价格数据文件位置（工作站数据目录）。 */
  file?: string;
  vendors: ModelPriceVendor[];
}

/** 刷新预览：新价格先给差异，用户确认后才写入。 */
export interface ModelPriceChange {
  model: string;
  status: 'added' | 'changed' | 'removed' | 'same';
  before?: ModelPriceEntry;
  after?: ModelPriceEntry;
  /** 发生变化的单价字段（input / output / cacheRead / cacheWrite5m …）。 */
  fields: string[];
}

export interface ModelPricePreview {
  vendorId: string;
  source: string;
  fetchedAt: number;
  changes: ModelPriceChange[];
  /** 解析出的完整价格表，确认时原样写回。 */
  models: ModelPriceEntry[];
}

// GET /api/models/prices?profileId=&groupId= -> { prices: Record<model, ModelPriceInfo> }
// 思考强度能力来源：provider 模型列表接口若提供（如 OpenRouter supported_parameters、Anthropic models 的 capabilities）则用之；
// 否则 Host 内置能力表按模型 id 前缀匹配（如 claude-*-4/4.5/5 支持 thinking；o1/o3/o4/gpt-5 系列支持 reasoning_effort；deepseek-reasoner 不可调）。
// GET /api/models/capabilities?profileId=&groupId=&model= -> ModelInfo   单个模型的能力（含 efforts、contextWindow）
// GET /api/sessions/:id/context -> ContextBreakdown
// POST /api/sessions/:id/handoff { action: 'continue' | 'switch' | 'wait' | 'pause' } -> SessionSummary
//        额度将尽时选择继续方式：继续使用当前分组（到真正耗尽为止，本会话同类提醒只提示、不拦截）/ 切换备用分组 /
//        等待重置后自动继续 / 暂停。
