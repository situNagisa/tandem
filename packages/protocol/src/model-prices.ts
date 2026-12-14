// 官方模型表：厂商解析规则、模型条目（单价、单次输出上限、上下文长度）与刷新预览。

import type { ReasoningEffort, UnitPrice } from './model.js'

/** 官方单价（每百万 token 美元）；缓存价逐型号收录，缺省时按协议倍率折算。 */
export interface ModelPriceInfo {
  input: number;
  output: number;
  cacheRead?: number;
  /** 缓存写（5 分钟 TTL）。 */
  cacheWrite?: number;
  /** 缓存写（1 小时 TTL），仅官方表逐型号收录时下发。 */
  cacheWrite1h?: number;
  /** 价格来源：分组自定义单价、官方模型表（菜单显示「参考价」），或第三方汇总数据 LiteLLM。 */
  source?: 'custom' | 'builtin' | 'litellm';
  /** 官方价（未乘倍率），仅在倍率不为 1 时下发，用于 tooltip 说明。 */
  officialInput?: number;
  officialOutput?: number;
  /** 实际生效的分组倍率；缺省视为 1。 */
  groupMultiplier?: number;
}

/** 官方模型表的一个字段：单价各项、单次输出上限与上下文长度。 */
export type ModelTableField =
  | 'input'
  | 'output'
  | 'cacheRead'
  | 'cacheWrite'
  | 'cacheWrite1h'
  | 'maxOutputTokens'
  | 'contextWindow';

/** 一行一个模型的表：每个字段所在的列号（从 0 起）；`cacheWrite` 指缓存写 5m，`cacheWrite1h` 指缓存写 1h。 */
export type ModelPriceColumns = { model: number } & Partial<Record<ModelTableField, number>>;

/** 一列一个模型的表：每个字段所在行的首列文字（包含即可）。 */
export type ModelPriceRows = Partial<Record<ModelTableField, string>>;

/** 表的两种形状。 */
export type ModelPriceTableShape =
  | { columns: ModelPriceColumns }
  | {
      transpose: true;
      /** 模型名所在行的首列文字（包含即可）。 */
      modelRow: string;
      rows: ModelPriceRows;
      /** 同一字段匹配到多行（如 PEAK / OFF-PEAK）时，取包含这段文字的那一行。 */
      variant?: string;
    };

/**
 * 官方数据的一条解析规则：从一个官方页面取若干字段。一个厂商可以有多条，结果按模型名合并。
 * 规则只映射它提供的字段（模型名之外至少一个）。
 */
export type ModelPriceRule = {
  /** 抓取地址。 */
  url: string;
  /** 读到这段文字就停止读取；用于 llms-full.txt 这类整站合并的大文件。 */
  until?: string;
} & (
  | {
      /** JSON：`path` 指向一个数组，元素的键与 ModelPriceEntry 的字段同名。 */
      type: 'json';
      path: string;
    }
  | ({
      type: 'html-table';
      /** 表格的 CSS 选择器。 */
      table: string;
      /** 选择器匹配到多张表时取第几张（从 1 起）；匹配到多张而没有写时这条规则失败。 */
      nth?: number;
    } & ModelPriceTableShape)
  | ({
      type: 'markdown-table';
      /** 表头包含这段文字的 Markdown 表格。 */
      header: string;
      /** 表头匹配到多张表时取第几张（从 1 起）；匹配到多张而没有写时这条规则失败。 */
      nth?: number;
    } & ModelPriceTableShape)
  | {
      /** 页面脚本里以 JSX `rows:[[…]]` 内嵌的表格（Mintlify DocTable）。 */
      type: 'script-table';
      columns: ModelPriceColumns;
    }
  | {
      /** 逐个型号页：在 url（索引页）的正文里按 link 收集型号页地址，逐页按标签取值。 */
      type: 'pages';
      /** 型号页地址的正则（JavaScript 语法）；相对地址按索引页补全，重复的只抓一次。 */
      link: string;
      /** 型号名取自：link 的第 1 个捕获组，或型号页的第一个标题。 */
      model: 'link' | 'title';
      /**
       * 一页多型号：url 本身就是总览页，按 `## ` 分节，每节一个型号（如 Gemini 的定价页）。
       * 节标题里的 `{% id="…" %}` 当作 link 正则的作用对象（`model: 'link'`），没有 id 的节跳过。
       */
      sections?: boolean;
      /**
       * 字段 → 型号页上的标签文字（包含即可）。值取：同一行里标签右边第一个能取出的数（键值表、Markdown 表、
       * `{% table %}` 行都算）；「标签: 值」同一行冒号后；卡片标题（`> [card] 标签`）下面的那一段；
       * 或同一行里标签右边 / 左边的数（「1,050,000 context window」「128K max output tokens」）。
       * 价格分档给出时（如 `Input<=256k`）第一档是单价，第二档写进 longPrompt，更多档位列入跳过；
       * 价格带生效日期（`through` / `starting`）时取覆盖今天的那一个。
       */
      fields: Partial<Record<ModelTableField, string>>;
      /** 只在型号页里这段文字之后找（如某个地域的价格区块）；页里没有这段文字时，这一页的字段都按缺失处理。 */
      after?: string;
    }
  | {
      /** 正文里的句子：每项用 pattern 的第 1 个捕获组取一个数，套用到型号名匹配 models 通配（`*` 匹配任意字符）的型号。 */
      type: 'text';
      items: ModelPriceTextItem[];
    }
  | {
      /**
       * 思考档位：正文里的句子，套用到型号名匹配 models 通配的型号，每项对应一种协议。
       * 各项的正则都跑在 url 的响应原文上。取不到时这条规则失败：field 匹配不到、levels 没有捕获组、
       * 列出的档位名不认、default 不在档位里、models 里有通配没匹配到这次刷新产出的型号。
       */
      type: 'efforts';
      items: ModelEffortTextItem[];
    }
);

/** 思考档位的两种协议：Anthropic 兼容（档位发在 output_config.effort）与 OpenAI 兼容（档位发在 reasoning_effort）。 */
export type EffortProtocol = 'anthropic' | 'openai';

/** 官方模型表里一个模型在一种协议下的思考档位（MODEL-28）。 */
export interface ModelEffortSpec {
  /** 可选档位，按官方页面上列出的顺序；不含「关」。 */
  levels: ReasoningEffort[];
  /** 官方默认档；页面没写时没有。 */
  defaultEffort?: ReasoningEffort;
}

/** 思考档位规则的一项：一种协议下，哪些型号有哪些档位。 */
export interface ModelEffortTextItem {
  /** 适用协议。 */
  protocol: EffortProtocol;
  /** 型号名通配（`*` 匹配任意字符）；每个通配都要匹配到这次刷新里其它规则产出的型号。 */
  models: string[];
  /** 页面必须写明档位发在这个协议的字段上：正则匹配不到即失败。 */
  field: string;
  /** 档位：第 1 个捕获组里列出的档位名，按出现顺序。 */
  levels: string;
  /** 默认档：第 1 个捕获组，必须在档位里。 */
  default?: string;
}

/** 句子规则的一项：pattern 只在这次刷新里这个厂商的其它规则产出的、型号名匹配 models 的型号上套用。 */
export interface ModelPriceTextItem {
  field: ModelTableField;
  /** 正则（JavaScript 语法），第 1 个捕获组是数值。 */
  pattern: string;
  /** 型号名通配，`*` 匹配任意字符。 */
  models: string;
}

/** 官方模型表里的一个模型：单价（每百万 token 美元）与单次输出上限。 */
export interface ModelPriceEntry extends UnitPrice {
  model: string;
  /** 分段价：单次请求提示 token 超过 threshold 时整条按 rates 计。 */
  longPrompt?: { threshold: number; rates: UnitPrice };
  /** 官方的单次最大输出（token，思考与回答合计）；官方页面取不到时没有这个字段。 */
  maxOutputTokens?: number;
  /** 官方的上下文长度（token）；官方页面取不到时没有这个字段。 */
  contextWindow?: number;
  /** 官方页面上写明的思考档位，按协议分别收录（MODEL-28）；没有收录时没有这个字段。 */
  efforts?: Partial<Record<EffortProtocol, ModelEffortSpec>>;
}

/** 一个厂商的官方数据获取方式与已收录的模型。 */
export interface ModelPriceVendor {
  id: string;
  label: string;
  /** 官方页面地址，界面上作为来源链接。 */
  source: string;
  /** 一键刷新用的解析规则，按顺序执行、按模型名合并；空数组表示这个厂商不能刷新。 */
  rules: ModelPriceRule[];
  /** 最近一次写入/刷新日期（YYYY-MM-DD）。 */
  updatedAt?: string;
  models: ModelPriceEntry[];
}

/** 官方模型表数据文件的格式版本：文件读写与版本校验都引用这一个值。 */
export const MODEL_PRICE_TABLE_VERSION = 7;

export interface ModelPriceTable {
  /** 数据文件的格式版本，等于 MODEL_PRICE_TABLE_VERSION。 */
  version: typeof MODEL_PRICE_TABLE_VERSION;
  /** 数据文件位置（工作站数据目录）。 */
  file?: string;
  /** 数据文件被按内置快照重建时的说明（原文件的新名字与原因）；下一次成功保存后清空。 */
  notice?: string;
  /** 官方没有公布最大输出的型号使用的全局默认值（MODEL-17）。 */
  defaultMaxOutputTokens: number;
  vendors: ModelPriceVendor[];
}

/** 刷新预览：新数据先给差异，用户确认后才写入。 */
export interface ModelPriceChange {
  model: string;
  status: 'added' | 'changed' | 'removed' | 'same';
  before?: ModelPriceEntry;
  after?: ModelPriceEntry;
  /** 发生变化的字段（input / output / cacheRead / cacheWrite5m / maxOutputTokens / contextWindow / efforts …）。 */
  fields: string[];
}

/** 刷新时认得出模型名、但取不出数值的一行。 */
export interface ModelPriceSkippedRow {
  /** 第几条规则（从 1 起）。 */
  rule: number;
  /** 这一行的原文。 */
  text: string;
  reason: string;
  /** 型号页上没有这个标签：字段没有，不算取不出，预览里不显示。 */
  kind?: 'missing-label';
}

export interface ModelPricePreview {
  vendorId: string;
  source: string;
  fetchedAt: number;
  changes: ModelPriceChange[];
  /** 解析出的完整模型列表，确认时原样写回。 */
  models: ModelPriceEntry[];
  skipped: ModelPriceSkippedRow[];
  /** 这次刷新用的 LiteLLM 数据（MODEL-36）；error 存在表示这次没拉到，沿用了已有副本。 */
  litellm?: { url: string; fetchedAt: string; error?: string };
}

// GET /api/models/prices?profileId=&groupId= -> { prices: Record<model, ModelPriceInfo> }
// 思考强度能力来源：provider 模型列表接口若提供（如 OpenRouter supported_parameters、Anthropic models 的 capabilities）则用之；
// 否则 Host 内置能力表按模型 id 前缀匹配（如 claude-*-4/4.5/5 支持 thinking；o1/o3/o4/gpt-5 系列支持 reasoning_effort；deepseek-reasoner 不可调）。
// GET /api/models/capabilities?profileId=&groupId=&model= -> ModelInfo   单个模型的能力（含 efforts、contextWindow）
// GET /api/sessions/:id/context -> ContextBreakdown
// POST /api/sessions/:id/handoff { action: 'continue' | 'switch' | 'wait' | 'pause' } -> SessionSummary
//        额度将尽时选择继续方式：继续使用当前分组（到真正耗尽为止，本会话同类提醒只提示、不拦截）/ 切换备用分组 /
//        等待重置后自动继续 / 暂停。

/** LiteLLM 汇总数据里的一条（MODEL-33）：只保留厂商自有渠道的对话模型条目。 */
export interface LitellmEntry {
  /** LiteLLM 文件里的键，如 `zai/glm-4.6`、`claude-sonnet-4-5`。 */
  key: string;
  /** 渠道（LiteLLM 的 litellm_provider）。 */
  provider: string;
  /** 输入单价（美元每百万 token）；与 output 成对出现，只有一半时两者都没有。 */
  input?: number;
  /** 输出单价（美元每百万 token）。 */
  output?: number;
  /** 缓存读单价。 */
  cacheRead?: number;
  /** 缓存写单价（5 分钟 TTL）。 */
  cacheWrite5m?: number;
  /** 分段价：单次请求提示 token 超过 threshold 时整条按 rates 计。 */
  longPrompt?: { threshold: number; rates: UnitPrice };
  /** 上下文长度（LiteLLM 的 max_input_tokens）。 */
  contextWindow?: number;
  /** 单次最大输出（LiteLLM 的 max_output_tokens）。 */
  maxOutputTokens?: number;
  /** 条目引用的来源链接。 */
  source?: string;
}

/** 工作站里的 LiteLLM 副本（数据目录下的 model-prices-litellm.json）。 */
export interface LitellmTable {
  /** 取数地址。 */
  url: string;
  /** 取数时间（ISO 8601）。 */
  fetchedAt: string;
  entries: LitellmEntry[];
}

/** 「模型价格」页用：某个厂商在 LiteLLM 里的数据（GET /api/model-prices/litellm?vendorId=）。 */
export interface LitellmVendorView {
  url: string;
  fetchedAt: string;
  /** 官方模型表里这个厂商的每个型号查到的条目；查不到的不出现。 */
  matches: Record<string, LitellmEntry>;
  /** 这个厂商只在 LiteLLM 里有的型号（官方模型表里没有）。 */
  others: LitellmEntry[];
}
