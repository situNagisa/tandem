// 官方模型表：厂商解析规则、模型条目（单价、单次输出上限、上下文长度）、价格页手填值、思考档位预设与刷新预览。

import type { ModelEffortLevel, ReasoningEffort, UnitPrice } from './model.js'

/** 每百万 token 的单价（美元）；缓存价逐型号收录，缺了就是没有。 */
export interface ModelPriceInfo {
  input: number;
  output: number;
  cacheRead?: number;
  /** 缓存写（5 分钟 TTL）。 */
  cacheWrite?: number;
  /** 缓存写（1 小时 TTL），仅官方表逐型号收录时下发。 */
  cacheWrite1h?: number;
  /** 价格来源：价格页手填（custom）、官方模型表（builtin，菜单显示「参考价」），或第三方汇总数据 LiteLLM。 */
  source?: 'custom' | 'builtin' | 'litellm';
  /** 未乘倍率的单价，仅在倍率不为 1 时下发，用于 tooltip 说明。 */
  baseInput?: number;
  baseOutput?: number;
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
      /**
       * 时间段档（MODEL-44）：同一字段的多行各是哪一档，以及从页面文字取时区、星期与时间窗；取不到时这条规则失败。
       * sentence = 页面正文里写明时区、星期与各时间窗的那句话（正则）；tiers 每项：id（如 `time:peak`，模型内唯一）、
       * label（界面显示的名字）、variant（这一档取包含这段文字的那一行）、windows 与 weekdays（时间窗、星期：正则；
       * weekdays 缺省 = 每天）、otherwise（其余时间都按这一档，这一档没有时间窗）。
       */
      timeTiers?: { sentence: string; tiers: Array<{ id: string; label: string; variant: string; windows?: string; weekdays?: string; otherwise?: true }> };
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
       * 价格分档给出时（如 `Input<=256k`）每一档都写进 tiers；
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

/** 思考档位预设的请求形状：决定档位发在哪个字段、这份预设能在哪种协议下用。 */
export type ModelEffortShape = 'anthropic-budget' | 'anthropic-adaptive' | 'openai';

/** 一份思考档位预设（MODEL-46）：名字、请求形状、档位列表与各档的显示名；预算形状另带每档的 token 预算。 */
export interface ModelEffortPreset {
  id: string;          // 稳定的 id；用户新增的由服务端生成
  name: string;        // 去空白后非空、不超过 40 字
  shape: ModelEffortShape;
  levels: ModelEffortLevel[];                            // 档位列表：不重复，每项符合档位名规则；新增的预设可以先不带档位
  labels: Partial<Record<ModelEffortLevel, string>>;     // 各档显示名：键必须在 levels 里，值非空、不超过 40 字
  budgets?: Partial<Record<ModelEffortLevel, number>>;   // 每档的 token 预算（正整数）：只给 anthropic-budget 形状，off 没有预算
}

/** 新增预设的请求；id 由服务端生成。 */
export interface ModelEffortPresetInput { name: string; shape: ModelEffortShape; levels: ModelEffortLevel[]; labels?: Partial<Record<ModelEffortLevel, string>>; budgets?: Partial<Record<ModelEffortLevel, number>> }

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

/** 提示长度档（MODEL-44）：提示 token（输入 + 缓存读 + 缓存写）落在 [from, to) 时按 rates 计。 */
export interface PromptPriceTier {
  kind: 'prompt';
  id: string;        // `prompt:<from>`，模型内唯一
  from: number;
  to?: number;       // 缺省 = 没有上限
  rates: UnitPrice;  // 这一档的单价；input、output 必填
}

/** 时间段档（MODEL-44）：请求时间换算到 timezone 后落在时间窗里时按 rates 计。 */
export interface TimePriceTier {
  kind: 'time';
  id: string;           // `time:<slug>`（time:peak、time:offpeak），模型内唯一
  label: string;        // 界面显示的名字（高峰 / 低谷）
  timezone: string;     // IANA 时区名（UTC、Asia/Shanghai）
  otherwise?: true;     // 其余时间都按这一档；这一档没有 windows
  windows?: Array<{ start: string; end: string }>;   // 时间窗："HH:MM"，start 含、end 不含；otherwise 档没有
  weekdays?: number[];  // 1 周一 … 7 周日；缺省 = 每天
  rates: UnitPrice;
}

export type ModelPriceTier = PromptPriceTier | TimePriceTier;

/** 官方模型表里的一个模型：单价（每百万 token 美元）、单次输出上限、上下文长度与思考档位。 */
export interface ModelPriceEntry {
  model: string;
  input?: number;         // 输入单价（美元每百万 token）；有 tiers 时不存在
  output?: number;        // 输出单价（美元每百万 token）；有 tiers 时不存在
  cacheRead?: number;     // 缓存读（命中）单价
  cacheWrite5m?: number;  // 缓存写 5 分钟 TTL 单价
  cacheWrite1h?: number;  // 缓存写 1 小时 TTL 单价
  tiers?: ModelPriceTier[];   // 官方页面列出的每一档（提示长度档或时间段档）；与无分档单价二选一：有 tiers 时单价各项都不存在
  maxOutputTokens?: number;   // 官方的单次最大输出（token，思考与回答合计）；官方页面取不到时没有这个字段
  contextWindow?: number;     // 官方的上下文长度（token）；官方页面取不到时没有这个字段
  efforts?: Partial<Record<EffortProtocol, ModelEffortSpec>>;   // 官方页面上写明的思考档位，按协议分别收录（MODEL-28）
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

/** 手填值文件的格式版本：文件读写与版本校验都引用这一个值。 */
export const MODEL_PRICE_CUSTOM_VERSION = 1;

/** 价格页能手填的数值字段：单价各项、最大输出、上下文长度。 */
export type ModelValueField = keyof UnitPrice | 'maxOutputTokens' | 'contextWindow';

/** 一个模型在一种协议下的手填思考档位内容（MODEL-30/46）：presetId = 选中的预设 id；defaultEffort = 手填默认档（写入时须在当前档位列表里）；addedLevels = 新增档位（按添加顺序）。 */
export interface ModelPriceCustomEfforts { presetId?: string; defaultEffort?: ModelEffortLevel; addedLevels?: ModelEffortLevel[] }

/** 一个模型的手填值（MODEL-38）：每个字段可选，缺省 = 这一格没有手填；前两项正整数，单价各项非负有限数。 */
export interface ModelPriceCustomEntry {
  maxOutputTokens?: number;
  contextWindow?: number;
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite5m?: number;
  cacheWrite1h?: number;
  tiers?: Record<string, Partial<UnitPrice>>;   // 分档单价，按档位 id 索引
  efforts?: Partial<Record<EffortProtocol, ModelPriceCustomEfforts>>;
}

/** 价格页手填值文件（工作站数据目录的 model-prices-custom.json）。 */
export interface ModelPriceCustomTable {
  version: typeof MODEL_PRICE_CUSTOM_VERSION;      // 文件的格式版本，等于 MODEL_PRICE_CUSTOM_VERSION
  revision: number;                                // 每次写盘 +1（能力缓存键的一部分）
  notice?: string;                                 // 文件被改名保留时的说明，下一次成功写盘后清空
  presetMigrated?: true;                           // 预设迁移已做的标记
  models: Record<string, ModelPriceCustomEntry>;   // 按官方模型表里的模型名索引（精确同名，小写）
}

/** 价格页上的一个可手填格子（MODEL-38/46）：数值格（tier 是档位 id）、选中的预设、手填默认档、新增档位。 */
export type ModelPriceCell =
  | { field: ModelValueField; tier?: string }
  | { effort: EffortProtocol; preset: string }
  | { effort: EffortProtocol; defaultEffort: true }
  | { effort: EffortProtocol; level: ModelEffortLevel };

/** 手填 / 清空一个格子（PUT /api/model-prices/custom/cell）。value：数值格是数值，清空传 null；预设 true 选中、null 取消；默认档是档位名，清空传 null；新增档位 true 添加、null 删除。 */
export interface ModelPriceCellInput { model: string; cell: ModelPriceCell; value: number | ModelEffortLevel | true | null }

/** 刷新预览里的一处冲突（MODEL-41）：这一格的手填值与这次刷新后的远端值不同。 */
export interface ModelPriceConflict {
  model: string;
  cell: { field: ModelValueField; tier?: string } | { effort: EffortProtocol; defaultEffort: true };   // 数值格或手填默认档格
  manual: number | ModelEffortLevel;    // 手填值：数值格是数，默认档格是档位名
  remote?: number | ModelEffortLevel;   // 采用远端后这一格会生效的值；默认档格在远端没有默认档时缺省
  remoteSource: 'official' | 'litellm';
}

/** 对一处冲突的选择（POST /api/model-prices/vendors/:id/apply）：keep = 保留手填，remote = 采用远端（清掉这一格的手填值）。 */
export interface ModelPriceChoice { model: string; cell: ModelPriceConflict['cell']; choice: 'keep' | 'remote' }

/** 官方模型表数据文件的格式版本：文件读写与版本校验都引用这一个值。 */
export const MODEL_PRICE_TABLE_VERSION = 8;

export interface ModelPriceTable {
  /** 数据文件的格式版本，等于 MODEL_PRICE_TABLE_VERSION。 */
  version: typeof MODEL_PRICE_TABLE_VERSION;
  /** 数据文件位置（工作站数据目录）。 */
  file?: string;
  /** 数据文件被按内置快照重建时的说明（原文件的新名字与原因）；下一次成功保存后清空。 */
  notice?: string;
  vendors: ModelPriceVendor[];
}

/** GET /api/model-prices 的响应：官方模型表 + 价格页手填值 + 思考档位预设；presetNotice = 预设文件被改名保留并重建时的说明。 */
export interface ModelPriceTableView extends ModelPriceTable { custom: ModelPriceCustomTable; presets: ModelEffortPreset[]; presetNotice?: string }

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
  /** 服务端生成的随机串；写入时按它取内存里的这份预览。 */
  previewId: string;
  vendorId: string;
  source: string;
  fetchedAt: number;
  changes: ModelPriceChange[];
  /** 解析出的完整模型列表；写入时服务端按 previewId 取预览时存下的那份。 */
  models: ModelPriceEntry[];
  skipped: ModelPriceSkippedRow[];
  /** 这次刷新里远端值变了的手填格，每格最多一条。 */
  conflicts: ModelPriceConflict[];
  /** 这次刷新用的 LiteLLM 数据（MODEL-36）；error 存在表示这次没拉到，沿用了已有副本。 */
  litellm: { url: string; fetchedAt: string; error?: string };
}

// GET /api/models/prices?profileId=&groupId= -> { prices: Record<model, ModelPriceInfo> }
// 思考档位来源：价格页选的预设与新增的档位、官方模型表、上游模型列表接口声明的（MODEL-27）；三处都没有时不显示思考强度。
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
  /** 分档单价：LiteLLM 的 tiered_pricing 最多两档（基础档、超过阈值的长提示档）。 */
  tiers?: PromptPriceTier[];
  /** 上下文长度（LiteLLM 的 max_input_tokens）。 */
  contextWindow?: number;
  /** 单次最大输出（LiteLLM 的 max_output_tokens）。 */
  maxOutputTokens?: number;
  /** 条目引用的来源链接。 */
  source?: string;
}

/** 工作站里的 LiteLLM 副本（工作站数据目录下的 JSON 文件）。 */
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
}
