// 思考档位预设（MODEL-46）：工作站数据目录的 model-effort-presets.json，形状 { version: 1, revision, presets }。
// 文件不存在时按内置初始内容建立并写盘；读不出来或形状不对时改名保留、按初始内容重建并写 presetNotice；
// 文件存在而清单为空就是空（用户删光了不再补回）。
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type {
  EffortProtocol,
  ModelEffortLevel,
  ModelEffortPreset,
  ModelEffortPresetInput,
  ModelEffortShape,
} from '@tandem/protocol';
import { customTable, saveCustomPrices } from './custom.js';
import { EFFORT_LEVEL_NAME_MESSAGE, isEffortLevelName } from './effort-level.js';
import { INITIAL_PRESETS } from './presets.generated.js';

const PRESET_FILE = 'model-effort-presets.json';
const PRESET_VERSION = 1;
const SHAPES: ModelEffortShape[] = ['anthropic-budget', 'anthropic-adaptive', 'openai'];
const MAX_TEXT = 40;

interface PresetFile {
  version: typeof PRESET_VERSION;
  revision: number;
  notice?: string;
  presets: ModelEffortPreset[];
}

let current: PresetFile = { version: PRESET_VERSION, revision: 0, presets: structuredClone(INITIAL_PRESETS) };
let currentHome: string | undefined;

export class PresetNotFoundError extends Error {
  constructor() {
    super('预设不存在');
    this.name = 'PresetNotFoundError';
  }
}

/** 预设文件：工作站数据目录下的 model-effort-presets.json。 */
export function presetFileFor(home: string): string {
  return path.join(home, PRESET_FILE);
}

/** 全部预设（副本）。 */
export function presetTable(): ModelEffortPreset[] {
  return structuredClone(current.presets);
}

/** 预设文件被改名保留并重建时的说明；用户下一次写入后清空。 */
export function presetNotice(): string | undefined {
  return current.notice;
}

export function presetRevision(): number {
  return current.revision;
}

export function presetById(id: string): ModelEffortPreset | undefined {
  return current.presets.find((preset) => preset.id === id);
}

/** 预设形状对应的协议：Anthropic 的两种形状只能在 Anthropic 兼容协议下用，openai 只能在 OpenAI 兼容协议下用。 */
export function presetProtocol(preset: Pick<ModelEffortPreset, 'shape'>): EffortProtocol {
  return preset.shape === 'openai' ? 'openai' : 'anthropic';
}

export function presetFitsProtocol(preset: Pick<ModelEffortPreset, 'shape'>, protocol: EffortProtocol): boolean {
  return presetProtocol(preset) === protocol;
}

export function shapeMismatchMessage(preset: Pick<ModelEffortPreset, 'name' | 'shape'>, protocol: EffortProtocol): string {
  const shape = presetProtocol(preset) === 'openai' ? 'OpenAI' : 'Anthropic';
  return `预设「${preset.name}」是 ${shape} 形状，不能用在 ${protocol === 'openai' ? 'OpenAI' : 'Anthropic'} 协议下`;
}

function textLength(text: string): number {
  return [...text].length;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** 预设校验（失败时抛出，文字写明预设与原因）：名字、形状、档位、显示名与预算。 */
export function validatePreset(preset: ModelEffortPreset): void {
  const name = typeof preset.name === 'string' ? preset.name.trim() : '';
  if (!name) throw new Error('预设名称不能为空');
  if (textLength(name) > MAX_TEXT) throw new Error(`预设名称不能超过 ${MAX_TEXT} 个字`);
  if (!SHAPES.includes(preset.shape)) throw new Error(`预设形状需要是 ${SHAPES.join(' / ')} 之一`);
  const levels = preset.levels;
  if (!Array.isArray(levels) || !levels.length) throw new Error('预设至少要有一个档位');
  for (const level of levels) {
    if (!isEffortLevelName(level)) throw new Error(EFFORT_LEVEL_NAME_MESSAGE);
  }
  if (new Set(levels).size !== levels.length) throw new Error(`预设「${name}」的档位有重复`);
  for (const [level, label] of Object.entries(preset.labels ?? {})) {
    if (!levels.includes(level)) throw new Error(`预设「${name}」的显示名「${level}」不在档位列表里`);
    if (typeof label !== 'string' || !label.trim()) throw new Error(`预设「${name}」的档位 ${level} 的显示名不能为空`);
    if (textLength(label.trim()) > MAX_TEXT) throw new Error(`预设「${name}」的档位 ${level} 的显示名不能超过 ${MAX_TEXT} 个字`);
  }
  const budgets = preset.budgets;
  const given = budgets ? Object.entries(budgets) : [];
  if (preset.shape !== 'anthropic-budget') {
    if (given.length) throw new Error(`预设「${name}」不是 Anthropic 预算形状，不能带预算`);
    return;
  }
  for (const [level, budget] of given) {
    if (!levels.includes(level)) throw new Error(`预设「${name}」的预算档位「${level}」不在档位列表里`);
    if (level === 'off') throw new Error(`预设「${name}」的档位 off 没有预算`);
    if (!Number.isInteger(budget) || (budget as number) <= 0) throw new Error(`预设「${name}」的档位 ${level} 的预算需要是正整数`);
  }
  for (const level of levels) {
    if (level !== 'off' && budgets?.[level] === undefined) throw new Error(`预设「${name}」的档位 ${level} 没有预算`);
  }
}

/** 按输入与原预设合成一份干净的预设并校验；dropUnknown = 丢掉不在 levels 里的 labels / budgets 键（改预设时给了 levels）。 */
function buildPreset(id: string, input: Partial<ModelEffortPresetInput>, base: ModelEffortPreset | undefined, dropUnknown: boolean): ModelEffortPreset {
  const levels = (input.levels ?? base?.levels ?? []) as ModelEffortLevel[];
  const keep = (level: string) => !dropUnknown || levels.includes(level);
  const labels = input.labels ?? base?.labels ?? {};
  const budgets = input.budgets ?? base?.budgets;
  const preset: ModelEffortPreset = {
    id,
    name: String(input.name ?? base?.name ?? '').trim(),
    shape: (input.shape ?? base?.shape) as ModelEffortShape,
    levels: [...levels],
    labels: Object.fromEntries(Object.entries(labels).filter(([level]) => keep(level))),
    ...(budgets && Object.keys(budgets).length
      ? { budgets: Object.fromEntries(Object.entries(budgets).filter(([level]) => keep(level))) }
      : {}),
  };
  validatePreset(preset);
  return preset;
}

function presetsProblem(raw: unknown): string | undefined {
  if (!Array.isArray(raw)) return 'presets 不是数组';
  const ids = new Set<string>();
  for (const [index, item] of raw.entries()) {
    if (!isRecord(item)) return `第 ${index + 1} 个预设不是对象`;
    if (typeof item.id !== 'string' || !item.id) return `第 ${index + 1} 个预设缺少 id`;
    if (ids.has(item.id)) return `预设 id「${item.id}」重复`;
    ids.add(item.id);
    try {
      buildPreset(item.id, item as unknown as ModelEffortPresetInput, undefined, false);
    } catch (err) {
      return `第 ${index + 1} 个预设：${(err as Error).message}`;
    }
  }
  return undefined;
}

function stamp(): string {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
}

/** 读预设文件；文件不存在时按内置初始内容建立并写盘，读不出来或形状不对时改名保留后重建。 */
export function loadPresets(home: string): void {
  currentHome = home;
  const file = presetFileFor(home);
  if (existsSync(file)) {
    let data: unknown;
    let reason = '';
    let label = 'invalid';
    try {
      data = JSON.parse(readFileSync(file, 'utf8'));
    } catch (err) {
      reason = `不是合法 JSON（${(err as Error).message}）`;
      label = 'unreadable';
    }
    if (!reason) {
      const problem = presetsProblem((data as { presets?: unknown } | null)?.presets);
      if (problem) reason = `预设文件不合法（${problem}）`;
    }
    if (!reason) {
      const table = data as PresetFile;
      current = {
        version: PRESET_VERSION,
        revision: Number.isInteger(table.revision) && table.revision >= 0 ? table.revision : 0,
        presets: table.presets.map((preset) => buildPreset(preset.id, preset, undefined, false)),
        ...(typeof table.notice === 'string' && table.notice.trim() ? { notice: table.notice } : {}),
      };
      return;
    }
    const target = path.join(path.dirname(file), `model-effort-presets.${label}-${stamp()}.json`);
    let notice: string;
    try {
      renameSync(file, target);
      notice = `预设文件「${PRESET_FILE}」${reason}，已改名为「${path.basename(target)}」，按内置初始预设重建。`;
    } catch (err) {
      notice = `预设文件「${PRESET_FILE}」${reason}，改名失败（${(err as Error).message}），按内置初始预设重建。`;
    }
    rebuild(notice);
    return;
  }
  rebuild();
}

function rebuild(notice?: string): void {
  const presets = structuredClone(INITIAL_PRESETS);
  current = { version: PRESET_VERSION, revision: 0, presets, ...(notice ? { notice } : {}) };
  try {
    commit(presets, true);
  } catch (err) {
    current.notice = `${notice ? `${notice} ` : ''}写盘失败（${(err as Error).message}），下次保存时重试。`;
  }
}

/** 写预设文件（revision +1）并换成当前清单；失败时抛出。 */
function commit(presets: ModelEffortPreset[], keepNotice = false): void {
  if (!currentHome) throw new Error('预设尚未加载（缺少数据目录）');
  const next: PresetFile = {
    version: PRESET_VERSION,
    revision: current.revision + 1,
    presets,
    ...(keepNotice && current.notice ? { notice: current.notice } : {}),
  };
  const file = presetFileFor(currentHome);
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8');
  renameSync(tmp, file);
  current = next;
}

/** 新增预设；id 由服务端生成。 */
export function createPreset(input: ModelEffortPresetInput): ModelEffortPreset {
  const preset = buildPreset(`preset-${randomUUID().slice(0, 8)}`, input, undefined, false);
  commit([...current.presets, preset]);
  return structuredClone(preset);
}

/** 修改预设（补丁：没给的字段不变）；引用它的模型立刻跟着变。找不到时抛出 PresetNotFoundError。 */
export function updatePreset(id: string, patch: Partial<ModelEffortPresetInput>): ModelEffortPreset {
  const existing = presetById(id);
  if (!existing) throw new PresetNotFoundError();
  const preset = buildPreset(id, patch, existing, patch.levels !== undefined);
  commit(current.presets.map((item) => (item.id === id ? preset : item)));
  return structuredClone(preset);
}

/** 删除预设，同时清掉手填值里引用它的 presetId；返回剩余预设。找不到时抛出 PresetNotFoundError。 */
export function deletePreset(id: string): ModelEffortPreset[] {
  if (!presetById(id)) throw new PresetNotFoundError();
  commit(current.presets.filter((preset) => preset.id !== id));
  const table = customTable();
  let changed = false;
  for (const entry of Object.values(table.models)) {
    for (const efforts of Object.values(entry.efforts ?? {})) {
      if (efforts.presetId === id) {
        delete efforts.presetId;
        changed = true;
      }
    }
  }
  if (changed) saveCustomPrices(table);
  return presetTable();
}

