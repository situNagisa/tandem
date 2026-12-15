// 内置演示模型表：产品内置的常量，不进「模型价格」页、不参与刷新、不能手填。
// 取值链的最后一步查这张表（手填 → 官方 → LiteLLM → 演示表）。

export interface DemoModel {
  model: string;
  input: number;
  output: number;
  contextWindow: number;
  maxOutputTokens: number;
}

export const DEMO_MODELS: readonly DemoModel[] = [
  { model: 'demo-model', input: 0, output: 0, contextWindow: 32_000, maxOutputTokens: 8_192 },
  { model: 'demo-backup', input: 0, output: 0, contextWindow: 32_000, maxOutputTokens: 8_192 },
];

export function demoEntryFor(model: string): DemoModel | undefined {
  return DEMO_MODELS.find((item) => item.model === model);
}
