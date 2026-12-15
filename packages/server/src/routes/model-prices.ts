// 设置 →「模型价格」：官方模型表按厂商列出、配置来源与解析规则、一键刷新（先预览差异再写入）、
// 价格页手填格子与按厂商清空手填值，以及某个厂商在 LiteLLM 汇总数据里的条目（MODEL-37）。
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type {
  EffortProtocol,
  ModelEffortLevel,
  ModelPriceCellInput,
  ModelPriceChoice,
  ModelPriceConflict,
  ModelPriceEntry,
  ModelPricePreview,
  ModelPriceTableView,
  ModelValueField,
} from '@tandem/protocol';
import {
  applyVendorPrices,
  clearVendorCustom,
  customTable,
  litellmVendorView,
  modelPriceTable,
  presetNotice,
  presetTable,
  previewConflicts,
  refreshLitellm,
  refreshVendorPrices,
  remoteValuesBefore,
  resolveConflicts,
  saveCustomPrices,
  setCustomCell,
  updateVendorConfig,
} from '../model/index.js';
import { bad, str, type RouteDeps } from './common.js';

/** 刷新预览只留在进程内存里：按 previewId 取，写入时核对厂商与当时手填值文件的 revision。 */
interface StoredPreview {
  vendorId: string;
  models: ModelPriceEntry[];
  conflicts: ModelPriceConflict[];
  customRevision: number;
}

const previews = new Map<string, StoredPreview>();

const VALUE_FIELDS: ModelValueField[] = [
  'input',
  'output',
  'cacheRead',
  'cacheWrite5m',
  'cacheWrite1h',
  'maxOutputTokens',
  'contextWindow',
];

const FIELD_LABELS: Record<ModelValueField, string> = {
  input: '输入单价',
  output: '输出单价',
  cacheRead: '缓存读单价',
  cacheWrite5m: '缓存写 5m 单价',
  cacheWrite1h: '缓存写 1h 单价',
  maxOutputTokens: '最大输出',
  contextWindow: '上下文长度',
};

export function registerModelPriceRoutes(app: FastifyInstance, deps: RouteDeps): void {
  app.get('/api/model-prices', async () => {
    const notice = presetNotice();
    return {
      ...modelPriceTable(),
      custom: customTable(),
      presets: presetTable(),
      ...(notice ? { presetNotice: notice } : {}),
    } satisfies ModelPriceTableView;
  });

  app.get('/api/model-prices/litellm', async (req, reply) => {
    const query = (req.query ?? {}) as { vendorId?: unknown };
    const vendorId = str(query.vendorId);
    if (!vendorId) return bad(reply, '缺少 vendorId');
    try {
      return litellmVendorView(vendorId);
    } catch (err) {
      if ((err as Error).message === '厂商不存在') return bad(reply, '厂商不存在', 404);
      throw err;
    }
  });

  app.put('/api/model-prices/vendors/:id', async (req, reply) => {
    const id = (req.params as { id?: string }).id ?? '';
    const body = (req.body ?? {}) as Record<string, unknown>;
    const source = str(body.source);
    if (source && !/^https?:\/\//i.test(source)) return bad(reply, '官方页面地址需要以 http:// 或 https:// 开头');
    try {
      const vendor = updateVendorConfig(id, {
        ...(source ? { source } : {}),
        ...(body.rules !== undefined ? { rules: body.rules } : {}),
      });
      if (!vendor) return bad(reply, '厂商不存在', 404);
      return { vendor };
    } catch (err) {
      return bad(reply, (err as Error).message || '保存失败');
    }
  });

  // 价格页手填 / 清空一个格子（MODEL-38/46）；格子取值与档位的校验在 model/ 里，这里只认请求的形状。
  app.put('/api/model-prices/custom/cell', async (req, reply) => {
    try {
      const custom = setCustomCell(parseCellInput(req.body));
      deps.host.capabilityCache.clear();
      return { custom };
    } catch (err) {
      return bad(reply, (err as Error).message || '保存手填值失败');
    }
  });

  // 清空这个厂商当前所有型号的全部手填内容（MODEL-40）。
  app.delete('/api/model-prices/custom/vendors/:id', async (req, reply) => {
    const id = (req.params as { id?: string }).id ?? '';
    if (!modelPriceTable().vendors.some((vendor) => vendor.id === id)) return bad(reply, '厂商不存在', 404);
    try {
      const { custom, cleared } = clearVendorCustom(id);
      deps.host.capabilityCache.clear();
      return { custom, cleared };
    } catch (err) {
      return bad(reply, (err as Error).message || '清空手填值失败');
    }
  });

  app.post('/api/model-prices/vendors/:id/refresh', async (req, reply) => {
    const id = (req.params as { id?: string }).id ?? '';
    try {
      // 先记下刷新前每一格会生效的远端值，再拉 LiteLLM 汇总数据（拉不到沿用已有副本），
      // 再按规则抓官方页面（MODEL-36/41）；算完冲突后把预览留在内存里等用户确认。
      const before = remoteValuesBefore();
      const litellm = await refreshLitellm();
      const refreshed = await refreshVendorPrices(id);
      const conflicts = previewConflicts(refreshed.models, before);
      const previewId = randomUUID();
      const customRevision = customTable().revision;
      for (const [key, stored] of previews) {
        if (stored.vendorId === id) previews.delete(key);
      }
      previews.set(previewId, { vendorId: id, models: refreshed.models, conflicts, customRevision });
      const preview: ModelPricePreview = { ...refreshed, previewId, conflicts, litellm };
      return { preview };
    } catch (err) {
      const status = (err as Error).message === '厂商不存在' ? 404 : 400;
      return bad(reply, (err as Error).message || '刷新失败', status);
    }
  });

  app.post('/api/model-prices/vendors/:id/apply', async (req, reply) => {
    const id = (req.params as { id?: string }).id ?? '';
    const body = (req.body ?? {}) as Record<string, unknown>;
    const previewId = str(body.previewId);
    const stored = previewId ? previews.get(previewId) : undefined;
    // 没预览过、已被同一厂商的另一次刷新替换、进程重启过、或预览之后手填值被改过：都按过期处理。
    if (!stored || stored.vendorId !== id || customTable().revision !== stored.customRevision) {
      return bad(reply, '预览已过期，请重新刷新', 409);
    }
    let choices: ModelPriceChoice[];
    try {
      choices = parseChoices(body.choices);
    } catch (err) {
      return bad(reply, (err as Error).message);
    }
    const conflicts = new Map(stored.conflicts.map((conflict) => [cellKey(conflict.model, conflict.cell), conflict]));
    const chosen = new Map<string, ModelPriceChoice['choice']>();
    for (const choice of choices) {
      const key = cellKey(choice.model, choice.cell);
      if (!conflicts.has(key) || (chosen.has(key) && chosen.get(key) !== choice.choice)) {
        return bad(reply, '选择与预览不一致，请重新刷新');
      }
      chosen.set(key, choice.choice);
    }
    const undecided = stored.conflicts.filter((conflict) => !chosen.has(cellKey(conflict.model, conflict.cell))).length;
    if (undecided > 0) {
      return bad(reply, `还有 ${undecided} 处手填值与远端不同，没有选择保留手填还是采用远端`);
    }
    try {
      const vendor = applyVendorPrices(id, stored.models);
      if (!vendor) return bad(reply, '没有可写入的价格');
      // 先写官方模型表，再按选择改手填值（resolveConflicts 读的是写完后的官方表）。
      try {
        saveCustomPrices(resolveConflicts(customTable(), stored.conflicts, choices));
      } catch (err) {
        // 手填值文件保持原样，预览留着：重新写入时冲突仍在。
        return bad(reply, `官方数据已写入，手填值没有改动：${(err as Error).message || '写盘失败'}。请重新写入`, 500);
      }
      previews.delete(previewId);
      deps.host.capabilityCache.clear();
      return { vendor, custom: customTable() };
    } catch (err) {
      return bad(reply, (err as Error).message || '写入失败');
    }
  });
}

/** 格子请求的形状：数值格（可带档位 id）、选中的预设、手填默认档、新增档位；取值是否合法由 model/ 判定。 */
function parseCellInput(body: unknown): ModelPriceCellInput {
  const raw = body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
  const model = str(raw.model);
  if (!model) throw new Error('缺少模型名');
  const cell =
    raw.cell && typeof raw.cell === 'object' && !Array.isArray(raw.cell)
      ? (raw.cell as Record<string, unknown>)
      : undefined;
  if (!cell) throw new Error(`模型 ${model}：缺少要手填的格子`);
  const value = raw.value;
  if (typeof cell.field === 'string') {
    const field = cell.field as ModelValueField;
    if (!VALUE_FIELDS.includes(field)) throw new Error(`模型 ${model}：没有「${cell.field}」这个数值格`);
    if (value !== null && (typeof value !== 'number' || !Number.isFinite(value))) {
      throw new Error(`模型 ${model} 的${FIELD_LABELS[field]}需要是数值，清空这一格请传 null`);
    }
    const tier = str(cell.tier);
    return { model, cell: { field, ...(tier ? { tier } : {}) }, value: value as number | null };
  }
  if (cell.effort === 'anthropic' || cell.effort === 'openai') {
    const effort: EffortProtocol = cell.effort;
    if (typeof cell.preset === 'string') {
      if (value !== true && value !== null) throw new Error(`模型 ${model}：预设格只接受 true（选中）或 null（取消）`);
      return { model, cell: { effort, preset: cell.preset }, value };
    }
    if (cell.defaultEffort === true) {
      if (value !== null && typeof value !== 'string') {
        throw new Error(`模型 ${model}：默认档格需要档位名，清空这一格请传 null`);
      }
      return { model, cell: { effort, defaultEffort: true }, value: value as ModelEffortLevel | null };
    }
    if (typeof cell.level === 'string') {
      if (value !== true && value !== null) throw new Error(`模型 ${model}：新增档位格只接受 true（添加）或 null（删除）`);
      return { model, cell: { effort, level: cell.level }, value };
    }
  }
  throw new Error(`模型 ${model}：格子类型无效`);
}

/** 冲突与选择的同一格标识：模型名 + 数值字段与档位 id，或协议下的默认档。 */
function cellKey(model: string, cell: ModelPriceConflict['cell']): string {
  return 'field' in cell
    ? `${model}\u0000${cell.field}\u0000${cell.tier ?? ''}`
    : `${model}\u0000${cell.effort}\u0000default`;
}

function parseChoices(value: unknown): ModelPriceChoice[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new Error('选择与预览不一致，请重新刷新');
  return value.map((item) => {
    const raw = item && typeof item === 'object' ? (item as Record<string, unknown>) : {};
    const model = str(raw.model);
    const cell =
      raw.cell && typeof raw.cell === 'object' && !Array.isArray(raw.cell)
        ? (raw.cell as Record<string, unknown>)
        : {};
    const choice = raw.choice === 'keep' || raw.choice === 'remote' ? raw.choice : undefined;
    if (!model || !choice) throw new Error('选择与预览不一致，请重新刷新');
    if (typeof cell.field === 'string') {
      const tier = str(cell.tier);
      return {
        model,
        cell: { field: cell.field as ModelValueField, ...(tier ? { tier } : {}) },
        choice,
      };
    }
    if (cell.effort === 'anthropic' || cell.effort === 'openai') {
      return { model, cell: { effort: cell.effort, defaultEffort: true }, choice };
    }
    throw new Error('选择与预览不一致，请重新刷新');
  });
}
