// 思考档位预设的内置初始内容（MODEL-46）：随安装自带，之后存在工作站数据里由用户增删改查。
// 档位与显示名取自原内置能力表，预算取原 ANTHROPIC_THINKING_BUDGETS；id 就是初始名字。
import type { ModelEffortPreset } from '@tandem/protocol';

/** 预设文件不存在或被改名重建时按这份内容建立。 */
export const INITIAL_PRESETS: ModelEffortPreset[] = [
  {
    id: 'anthropic',
    name: 'anthropic',
    shape: 'anthropic-budget',
    levels: ['off', 'low', 'medium', 'high', 'max'],
    labels: { off: '关', low: '低 · 2K', medium: '中 · 8K', high: '高 · 16K', max: '最高 · 32K' },
    budgets: { low: 2048, medium: 8192, high: 16384, max: 32000 },
  },
  {
    id: 'anthropic-adaptive',
    name: 'anthropic-adaptive',
    shape: 'anthropic-adaptive',
    levels: ['low', 'medium', 'high', 'xhigh', 'max'],
    labels: { low: '低 · low', medium: '中 · medium', high: '高 · high', xhigh: '超高 · xhigh', max: '最高 · max' },
  },
  {
    id: 'openai-minimal',
    name: 'openai-minimal',
    shape: 'openai',
    levels: ['minimal', 'low', 'medium', 'high'],
    labels: { minimal: '极低 · minimal', low: '低 · low', medium: '中 · medium', high: '高 · high' },
  },
  {
    id: 'openai-reasoning',
    name: 'openai-reasoning',
    shape: 'openai',
    levels: ['low', 'medium', 'high'],
    labels: { low: '低 · low', medium: '中 · medium', high: '高 · high' },
  },
  {
    id: 'gemini',
    name: 'gemini',
    shape: 'openai',
    levels: ['low', 'medium', 'high'],
    labels: {},
  },
  {
    id: 'grok-mini',
    name: 'grok-mini',
    shape: 'openai',
    levels: ['low', 'high'],
    labels: { low: '低 · low', high: '高 · high' },
  },
  {
    id: 'grok',
    name: 'grok',
    shape: 'openai',
    levels: ['low', 'medium', 'high'],
    labels: { low: '低 · low', medium: '中 · medium', high: '高 · high' },
  },
];
