// 思考档位预设（MODEL-46）：全部预设的查询与增删改。预设形状与档位的校验在 model/ 里。
import type { FastifyInstance } from 'fastify';
import type { ModelEffortPresetInput } from '@tandem/protocol';
import { createPreset, deletePreset, presetTable, updatePreset } from '../model/index.js';
import { bad, type RouteDeps } from './common.js';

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
      deps.host.capabilityCache.clear();
      return { preset };
    } catch (err) {
      return presetError(reply, err, '修改预设失败');
    }
  });

  app.delete('/api/effort-presets/:id', async (req, reply) => {
    const id = (req.params as { id?: string }).id ?? '';
    try {
      const presets = deletePreset(id);
      deps.host.capabilityCache.clear();
      return { presets };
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

function presetError(reply: import('fastify').FastifyReply, err: unknown, fallback: string) {
  const message = (err as Error).message || fallback;
  return bad(reply, message, message === '预设不存在' ? 404 : 400);
}
