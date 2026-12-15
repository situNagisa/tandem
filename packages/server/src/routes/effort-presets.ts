// 思考档位预设（MODEL-46）：全部预设的查询与增删改。预设形状与档位的校验在 model/ 里；
// 改 / 删预设后引用它的模型在响应里列出（affected），界面把它们显示在价格页顶部，不静默。
import type { FastifyInstance } from 'fastify';
import type { EffortProtocol, ModelEffortPresetInput } from '@tandem/protocol';
import { createPreset, customTable, deletePreset, effortsFor, presetTable, updatePreset } from '../model/index.js';
import { bad, type RouteDeps } from './common.js';

const PROTOCOLS: EffortProtocol[] = ['anthropic', 'openai'];

/** 改 / 删预设后受影响的模型：预设被删（引用没了）或手填默认档不再在档位列表里（不自动清掉）。 */
interface PresetAffected {
  model: string;
  protocol: EffortProtocol;
  reason: 'preset-removed' | 'default-removed';
}

export function registerEffortPresetRoutes(app: FastifyInstance, deps: RouteDeps): void {
  app.get('/api/effort-presets', async () => ({ presets: presetTable() }));

  app.post('/api/effort-presets', async (req, reply) => {
    const body = presetFields(req.body);
    if (!body) return bad(reply, '预设内容无效');
    try {
      const preset = createPreset(body as ModelEffortPresetInput);
      deps.host.capabilityCache.clear();
      return { preset };
    } catch (err) {
      return bad(reply, (err as Error).message || '新增预设失败');
    }
  });

  app.put('/api/effort-presets/:id', async (req, reply) => {
    const id = (req.params as { id?: string }).id ?? '';
    const body = presetFields(req.body);
    if (!body) return bad(reply, '预设内容无效');
    try {
      const preset = updatePreset(id, body);
      const affected: PresetAffected[] = [];
      for (const ref of referencesOf(id)) {
        if (ref.defaultEffort === undefined) continue;
        if (effortsFor(ref.model, ref.protocol).levels.includes(ref.defaultEffort)) continue;
        affected.push({ model: ref.model, protocol: ref.protocol, reason: 'default-removed' });
      }
      deps.host.capabilityCache.clear();
      return { preset, affected };
    } catch (err) {
      return presetError(reply, err, '修改预设失败');
    }
  });

  app.delete('/api/effort-presets/:id', async (req, reply) => {
    const id = (req.params as { id?: string }).id ?? '';
    // 引用要在删除之前读：删除会清掉手填值表里指向它的 presetId。
    const affected: PresetAffected[] = referencesOf(id).map((ref) => ({
      model: ref.model,
      protocol: ref.protocol,
      reason: 'preset-removed',
    }));
    try {
      const presets = deletePreset(id);
      deps.host.capabilityCache.clear();
      return { presets, affected };
    } catch (err) {
      return presetError(reply, err, '删除预设失败');
    }
  });
}

/** 只取预设的字段：id 由服务端生成，请求里带了也不采用。 */
function presetFields(body: unknown): Partial<ModelEffortPresetInput> | undefined {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return undefined;
  const raw = body as Record<string, unknown>;
  const out: Partial<ModelEffortPresetInput> = {};
  for (const key of ['name', 'shape', 'levels', 'labels', 'budgets'] as const) {
    if (raw[key] !== undefined) Object.assign(out, { [key]: raw[key] });
  }
  return out;
}

function referencesOf(presetId: string): Array<{ model: string; protocol: EffortProtocol; defaultEffort?: string }> {
  const out: Array<{ model: string; protocol: EffortProtocol; defaultEffort?: string }> = [];
  for (const [model, entry] of Object.entries(customTable().models)) {
    for (const protocol of PROTOCOLS) {
      const efforts = entry.efforts?.[protocol];
      if (efforts?.presetId !== presetId) continue;
      out.push({ model, protocol, ...(efforts.defaultEffort !== undefined ? { defaultEffort: efforts.defaultEffort } : {}) });
    }
  }
  return out;
}

function presetError(reply: import('fastify').FastifyReply, err: unknown, fallback: string) {
  const message = (err as Error).message || fallback;
  return bad(reply, message, message === '预设不存在' ? 404 : 400);
}
