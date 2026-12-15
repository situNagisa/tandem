// LiteLLM 汇总数据的内置快照：由 scripts/model-table-snapshot.mjs --litellm 抓取并解析生成。
// 只用自有渠道的对话模型条目；字段含义见 model/litellm-parse.ts（MODEL-33）。
import type { LitellmTable } from '@tandem/protocol';

/** 安装包自带的一份：工作站没有本地副本时用它（MODEL-36）。 */
export const LITELLM_SNAPSHOT: LitellmTable = {
  "url": "https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json",
  "fetchedAt": "2026-12-15T05:53:05.091Z",
  "entries": [
    {
      "key": "claude-haiku-4-5-20251001",
      "provider": "anthropic",
      "input": 1,
      "output": 5,
      "cacheRead": 0.1,
      "cacheWrite5m": 1.25,
      "contextWindow": 200000,
      "maxOutputTokens": 64000
    },
    {
      "key": "claude-haiku-4-5",
      "provider": "anthropic",
      "input": 1,
      "output": 5,
      "cacheRead": 0.1,
      "cacheWrite5m": 1.25,
      "contextWindow": 200000,
      "maxOutputTokens": 64000,
      "source": "https://platform.claude.com/docs/en/about-claude/pricing"
    },
    {
      "key": "claude-sonnet-4-5",
      "provider": "anthropic",
      "input": 3,
      "output": 15,
      "cacheRead": 0.3,
      "cacheWrite5m": 3.75,
      "contextWindow": 200000,
      "maxOutputTokens": 64000,
      "source": "https://platform.claude.com/docs/en/about-claude/pricing"
    },
    {
      "key": "claude-sonnet-4-5-20250929",
      "provider": "anthropic",
      "input": 3,
      "output": 15,
      "cacheRead": 0.3,
      "cacheWrite5m": 3.75,
      "contextWindow": 200000,
      "maxOutputTokens": 64000,
      "source": "https://docs.anthropic.com/en/docs/about-claude/pricing"
    },
    {
      "key": "claude-sonnet-5",
      "provider": "anthropic",
      "input": 2,
      "output": 10,
      "cacheRead": 0.2,
      "cacheWrite5m": 2.5,
      "contextWindow": 1000000,
      "maxOutputTokens": 128000,
      "source": "https://platform.claude.com/docs/en/about-claude/pricing"
    },
    {
      "key": "claude-sonnet-5-5",
      "provider": "anthropic",
      "input": 2,
      "output": 10,
      "cacheRead": 0.1,
      "cacheWrite5m": 2.5,
      "contextWindow": 1000000,
      "maxOutputTokens": 128000,
      "source": "https://platform.claude.com/docs/en/about-claude/pricing"
    },
    {
      "key": "claude-sonnet-4-6",
      "provider": "anthropic",
      "input": 3,
      "output": 15,
      "cacheRead": 0.3,
      "cacheWrite5m": 3.75,
      "contextWindow": 1000000,
      "maxOutputTokens": 128000,
      "source": "https://platform.claude.com/docs/en/about-claude/pricing"
    },
    {
      "key": "claude-opus-4-5-20251101",
      "provider": "anthropic",
      "input": 5,
      "output": 25,
      "cacheRead": 0.5,
      "cacheWrite5m": 6.25,
      "contextWindow": 200000,
      "maxOutputTokens": 64000,
      "source": "https://platform.claude.com/docs/en/about-claude/pricing"
    },
    {
      "key": "claude-opus-4-5",
      "provider": "anthropic",
      "input": 5,
      "output": 25,
      "cacheRead": 0.5,
      "cacheWrite5m": 6.25,
      "contextWindow": 200000,
      "maxOutputTokens": 64000,
      "source": "https://platform.claude.com/docs/en/about-claude/pricing"
    },
    {
      "key": "claude-opus-4-6",
      "provider": "anthropic",
      "input": 5,
      "output": 25,
      "cacheRead": 0.5,
      "cacheWrite5m": 6.25,
      "contextWindow": 1000000,
      "maxOutputTokens": 128000,
      "source": "https://platform.claude.com/docs/en/about-claude/pricing"
    },
    {
      "key": "claude-opus-4-6-20260205",
      "provider": "anthropic",
      "input": 5,
      "output": 25,
      "cacheRead": 0.5,
      "cacheWrite5m": 6.25,
      "contextWindow": 1000000,
      "maxOutputTokens": 128000
    },
    {
      "key": "claude-opus-4-7",
      "provider": "anthropic",
      "input": 5,
      "output": 25,
      "cacheRead": 0.5,
      "cacheWrite5m": 6.25,
      "contextWindow": 1000000,
      "maxOutputTokens": 128000,
      "source": "https://platform.claude.com/docs/en/about-claude/pricing"
    },
    {
      "key": "claude-opus-4-7-20260416",
      "provider": "anthropic",
      "input": 5,
      "output": 25,
      "cacheRead": 0.5,
      "cacheWrite5m": 6.25,
      "contextWindow": 1000000,
      "maxOutputTokens": 128000
    },
    {
      "key": "claude-fable-5",
      "provider": "anthropic",
      "input": 10,
      "output": 50,
      "cacheRead": 1,
      "cacheWrite5m": 12.5,
      "contextWindow": 1000000,
      "maxOutputTokens": 128000,
      "source": "https://platform.claude.com/docs/en/about-claude/pricing"
    },
    {
      "key": "claude-fable-5-1",
      "provider": "anthropic",
      "input": 10,
      "output": 50,
      "cacheRead": 0.25,
      "cacheWrite5m": 12.5,
      "contextWindow": 1000000,
      "maxOutputTokens": 128000,
      "source": "https://platform.claude.com/docs/en/about-claude/pricing"
    },
    {
      "key": "claude-opus-5-5",
      "provider": "anthropic",
      "input": 4,
      "output": 20,
      "cacheRead": 0.2,
      "cacheWrite5m": 5,
      "contextWindow": 1000000,
      "maxOutputTokens": 128000,
      "source": "https://platform.claude.com/docs/en/about-claude/pricing"
    },
    {
      "key": "claude-opus-5",
      "provider": "anthropic",
      "input": 5,
      "output": 25,
      "cacheRead": 0.5,
      "cacheWrite5m": 6.25,
      "contextWindow": 1000000,
      "maxOutputTokens": 128000,
      "source": "https://platform.claude.com/docs/en/about-claude/pricing"
    },
    {
      "key": "claude-opus-4-8",
      "provider": "anthropic",
      "input": 5,
      "output": 25,
      "cacheRead": 0.5,
      "cacheWrite5m": 6.25,
      "contextWindow": 1000000,
      "maxOutputTokens": 128000,
      "source": "https://platform.claude.com/docs/en/about-claude/pricing"
    },
    {
      "key": "computer-use-preview",
      "provider": "openai",
      "input": 3,
      "output": 12,
      "contextWindow": 8192,
      "maxOutputTokens": 1024,
      "source": "https://platform.openai.com/docs/models/computer-use-preview"
    },
    {
      "key": "computer-use-preview-2025-03-11",
      "provider": "openai",
      "input": 3,
      "output": 12,
      "contextWindow": 8192,
      "maxOutputTokens": 1024,
      "source": "https://developers.openai.com/api/docs/models/computer-use-preview"
    },
    {
      "key": "deepseek-chat",
      "provider": "deepseek",
      "input": 0.28,
      "output": 0.42,
      "cacheRead": 0.028,
      "contextWindow": 131072,
      "maxOutputTokens": 8192,
      "source": "https://api-docs.deepseek.com/quick_start/pricing"
    },
    {
      "key": "deepseek-reasoner",
      "provider": "deepseek",
      "input": 0.28,
      "output": 0.42,
      "cacheRead": 0.028,
      "contextWindow": 131072,
      "maxOutputTokens": 65536,
      "source": "https://api-docs.deepseek.com/quick_start/pricing"
    },
    {
      "key": "dashscope/qwen-coder",
      "provider": "dashscope",
      "input": 0.3,
      "output": 1.5,
      "contextWindow": 1000000,
      "maxOutputTokens": 16384,
      "source": "https://www.alibabacloud.com/help/en/model-studio/models"
    },
    {
      "key": "dashscope/qwen-flash",
      "provider": "dashscope",
      "input": 0.05,
      "output": 0.4,
      "cacheRead": 0.01,
      "cacheWrite5m": 0.0625,
      "tiers": [
        {
          "kind": "prompt",
          "id": "prompt:0",
          "from": 0,
          "to": 256000,
          "rates": {
            "input": 0.05,
            "output": 0.4,
            "cacheRead": 0.01,
            "cacheWrite5m": 0.0625
          }
        },
        {
          "kind": "prompt",
          "id": "prompt:256000",
          "from": 256000,
          "rates": {
            "input": 0.25,
            "output": 2,
            "cacheRead": 0.05,
            "cacheWrite5m": 0.3125
          }
        }
      ],
      "contextWindow": 997952,
      "maxOutputTokens": 32768,
      "source": "https://www.alibabacloud.com/help/en/model-studio/model-pricing"
    },
    {
      "key": "dashscope/qwen-flash-2025-07-28",
      "provider": "dashscope",
      "input": 0.05,
      "output": 0.4,
      "tiers": [
        {
          "kind": "prompt",
          "id": "prompt:0",
          "from": 0,
          "to": 256000,
          "rates": {
            "input": 0.05,
            "output": 0.4
          }
        },
        {
          "kind": "prompt",
          "id": "prompt:256000",
          "from": 256000,
          "rates": {
            "input": 0.25,
            "output": 2
          }
        }
      ],
      "contextWindow": 997952,
      "maxOutputTokens": 32768,
      "source": "https://www.alibabacloud.com/help/en/model-studio/models"
    },
    {
      "key": "dashscope/qwen3.7-flash",
      "provider": "dashscope",
      "input": 0.03,
      "output": 0.13,
      "cacheRead": 0.006,
      "cacheWrite5m": 0.0375,
      "tiers": [
        {
          "kind": "prompt",
          "id": "prompt:0",
          "from": 0,
          "to": 32000,
          "rates": {
            "input": 0.03,
            "output": 0.13,
            "cacheRead": 0.006,
            "cacheWrite5m": 0.0375
          }
        },
        {
          "kind": "prompt",
          "id": "prompt:32000",
          "from": 32000,
          "rates": {
            "input": 0.1,
            "output": 0.4,
            "cacheRead": 0.02,
            "cacheWrite5m": 0.125
          }
        }
      ],
      "contextWindow": 991808,
      "maxOutputTokens": 131072,
      "source": "https://www.alibabacloud.com/help/en/model-studio/model-pricing"
    },
    {
      "key": "dashscope/qwen3.7-flash-2026-07-15",
      "provider": "dashscope",
      "input": 0.03,
      "output": 0.13,
      "cacheRead": 0.006,
      "cacheWrite5m": 0.0375,
      "tiers": [
        {
          "kind": "prompt",
          "id": "prompt:0",
          "from": 0,
          "to": 32000,
          "rates": {
            "input": 0.03,
            "output": 0.13,
            "cacheRead": 0.006,
            "cacheWrite5m": 0.0375
          }
        },
        {
          "kind": "prompt",
          "id": "prompt:32000",
          "from": 32000,
          "rates": {
            "input": 0.1,
            "output": 0.4,
            "cacheRead": 0.02,
            "cacheWrite5m": 0.125
          }
        }
      ],
      "contextWindow": 991808,
      "maxOutputTokens": 131072,
      "source": "https://www.alibabacloud.com/help/en/model-studio/model-pricing"
    },
    {
      "key": "dashscope/qwen3.6-flash",
      "provider": "dashscope",
      "input": 0.25,
      "output": 1.5,
      "cacheRead": 0.025,
      "cacheWrite5m": 0.3125,
      "tiers": [
        {
          "kind": "prompt",
          "id": "prompt:0",
          "from": 0,
          "to": 256000,
          "rates": {
            "input": 0.25,
            "output": 1.5,
            "cacheRead": 0.025,
            "cacheWrite5m": 0.3125
          }
        },
        {
          "kind": "prompt",
          "id": "prompt:256000",
          "from": 256000,
          "rates": {
            "input": 1,
            "output": 4,
            "cacheRead": 0.1,
            "cacheWrite5m": 1.25
          }
        }
      ],
      "contextWindow": 991808,
      "maxOutputTokens": 65536,
      "source": "https://www.alibabacloud.com/help/en/model-studio/model-pricing"
    },
    {
      "key": "dashscope/qwen3.6-flash-2026-04-16",
      "provider": "dashscope",
      "input": 0.25,
      "output": 1.5,
      "tiers": [
        {
          "kind": "prompt",
          "id": "prompt:0",
          "from": 0,
          "to": 256000,
          "rates": {
            "input": 0.25,
            "output": 1.5
          }
        },
        {
          "kind": "prompt",
          "id": "prompt:256000",
          "from": 256000,
          "rates": {
            "input": 1,
            "output": 4
          }
        }
      ],
      "contextWindow": 991808,
      "maxOutputTokens": 65536,
      "source": "https://www.alibabacloud.com/help/en/model-studio/model-pricing"
    },
    {
      "key": "dashscope/qwen3.5-flash",
      "provider": "dashscope",
      "input": 0.1,
      "output": 0.4,
      "cacheRead": 0.01,
      "cacheWrite5m": 0.125,
      "contextWindow": 991808,
      "maxOutputTokens": 65536,
      "source": "https://www.alibabacloud.com/help/en/model-studio/model-pricing"
    },
    {
      "key": "dashscope/qwen3.5-flash-2026-02-23",
      "provider": "dashscope",
      "input": 0.1,
      "output": 0.4,
      "contextWindow": 991808,
      "maxOutputTokens": 65536,
      "source": "https://www.alibabacloud.com/help/en/model-studio/model-pricing"
    },
    {
      "key": "dashscope/qwen-max",
      "provider": "dashscope",
      "input": 1.6,
      "output": 6.4,
      "cacheRead": 0.32,
      "contextWindow": 30720,
      "maxOutputTokens": 8192,
      "source": "https://www.alibabacloud.com/help/en/model-studio/model-pricing"
    },
    {
      "key": "dashscope/qwen-plus",
      "provider": "dashscope",
      "input": 0.4,
      "output": 1.2,
      "cacheRead": 0.08,
      "cacheWrite5m": 0.5,
      "tiers": [
        {
          "kind": "prompt",
          "id": "prompt:0",
          "from": 0,
          "to": 256000,
          "rates": {
            "input": 0.4,
            "output": 1.2,
            "cacheRead": 0.08,
            "cacheWrite5m": 0.5
          }
        },
        {
          "kind": "prompt",
          "id": "prompt:256000",
          "from": 256000,
          "rates": {
            "input": 1.2,
            "output": 3.6,
            "cacheRead": 0.24,
            "cacheWrite5m": 1.5
          }
        }
      ],
      "contextWindow": 997952,
      "maxOutputTokens": 32768,
      "source": "https://www.alibabacloud.com/help/en/model-studio/model-pricing"
    },
    {
      "key": "dashscope/qwen-plus-2025-12-01",
      "provider": "dashscope",
      "input": 0.4,
      "output": 1.2,
      "tiers": [
        {
          "kind": "prompt",
          "id": "prompt:0",
          "from": 0,
          "to": 256000,
          "rates": {
            "input": 0.4,
            "output": 1.2
          }
        },
        {
          "kind": "prompt",
          "id": "prompt:256000",
          "from": 256000,
          "rates": {
            "input": 1.2,
            "output": 3.6
          }
        }
      ],
      "contextWindow": 997952,
      "maxOutputTokens": 32768,
      "source": "https://www.alibabacloud.com/help/en/model-studio/model-pricing"
    },
    {
      "key": "dashscope/qwen-plus-2025-01-25",
      "provider": "dashscope",
      "input": 0.4,
      "output": 1.2,
      "contextWindow": 129024,
      "maxOutputTokens": 8192,
      "source": "https://www.alibabacloud.com/help/en/model-studio/models"
    },
    {
      "key": "dashscope/qwen-plus-2025-04-28",
      "provider": "dashscope",
      "input": 0.4,
      "output": 1.2,
      "contextWindow": 129024,
      "maxOutputTokens": 16384,
      "source": "https://www.alibabacloud.com/help/en/model-studio/models"
    },
    {
      "key": "dashscope/qwen-plus-2025-07-14",
      "provider": "dashscope",
      "input": 0.4,
      "output": 1.2,
      "contextWindow": 129024,
      "maxOutputTokens": 16384,
      "source": "https://www.alibabacloud.com/help/en/model-studio/models"
    },
    {
      "key": "dashscope/qwen-plus-2025-07-28",
      "provider": "dashscope",
      "input": 0.4,
      "output": 1.2,
      "tiers": [
        {
          "kind": "prompt",
          "id": "prompt:0",
          "from": 0,
          "to": 256000,
          "rates": {
            "input": 0.4,
            "output": 1.2
          }
        },
        {
          "kind": "prompt",
          "id": "prompt:256000",
          "from": 256000,
          "rates": {
            "input": 1.2,
            "output": 3.6
          }
        }
      ],
      "contextWindow": 997952,
      "maxOutputTokens": 32768,
      "source": "https://www.alibabacloud.com/help/en/model-studio/models"
    },
    {
      "key": "dashscope/qwen-plus-2025-09-11",
      "provider": "dashscope",
      "input": 0.4,
      "output": 1.2,
      "tiers": [
        {
          "kind": "prompt",
          "id": "prompt:0",
          "from": 0,
          "to": 256000,
          "rates": {
            "input": 0.4,
            "output": 1.2
          }
        },
        {
          "kind": "prompt",
          "id": "prompt:256000",
          "from": 256000,
          "rates": {
            "input": 1.2,
            "output": 3.6
          }
        }
      ],
      "contextWindow": 997952,
      "maxOutputTokens": 32768,
      "source": "https://www.alibabacloud.com/help/en/model-studio/models"
    },
    {
      "key": "dashscope/qwen-plus-latest",
      "provider": "dashscope",
      "input": 0.4,
      "output": 1.2,
      "tiers": [
        {
          "kind": "prompt",
          "id": "prompt:0",
          "from": 0,
          "to": 256000,
          "rates": {
            "input": 0.4,
            "output": 1.2
          }
        },
        {
          "kind": "prompt",
          "id": "prompt:256000",
          "from": 256000,
          "rates": {
            "input": 1.2,
            "output": 3.6
          }
        }
      ],
      "contextWindow": 997952,
      "maxOutputTokens": 32768,
      "source": "https://www.alibabacloud.com/help/en/model-studio/models"
    },
    {
      "key": "dashscope/qwen-turbo",
      "provider": "dashscope",
      "input": 0.05,
      "output": 0.2,
      "contextWindow": 129024,
      "maxOutputTokens": 16384,
      "source": "https://www.alibabacloud.com/help/en/model-studio/models"
    },
    {
      "key": "dashscope/qwen-turbo-2024-11-01",
      "provider": "dashscope",
      "input": 0.05,
      "output": 0.2,
      "contextWindow": 1000000,
      "maxOutputTokens": 8192,
      "source": "https://www.alibabacloud.com/help/en/model-studio/models"
    },
    {
      "key": "dashscope/qwen-turbo-2025-04-28",
      "provider": "dashscope",
      "input": 0.05,
      "output": 0.2,
      "contextWindow": 1000000,
      "maxOutputTokens": 16384,
      "source": "https://www.alibabacloud.com/help/en/model-studio/models"
    },
    {
      "key": "dashscope/qwen-turbo-latest",
      "provider": "dashscope",
      "input": 0.05,
      "output": 0.2,
      "contextWindow": 1000000,
      "maxOutputTokens": 16384,
      "source": "https://www.alibabacloud.com/help/en/model-studio/models"
    },
    {
      "key": "dashscope/qwen3-30b-a3b",
      "provider": "dashscope",
      "contextWindow": 129024,
      "maxOutputTokens": 16384,
      "source": "https://www.alibabacloud.com/help/en/model-studio/models"
    },
    {
      "key": "dashscope/qwen3-coder-flash",
      "provider": "dashscope",
      "input": 0.3,
      "output": 1.5,
      "cacheRead": 0.06,
      "cacheWrite5m": 0.375,
      "tiers": [
        {
          "kind": "prompt",
          "id": "prompt:0",
          "from": 0,
          "to": 32000,
          "rates": {
            "input": 0.3,
            "output": 1.5,
            "cacheRead": 0.06,
            "cacheWrite5m": 0.375
          }
        },
        {
          "kind": "prompt",
          "id": "prompt:32000",
          "from": 32000,
          "rates": {
            "input": 0.5,
            "output": 2.5,
            "cacheRead": 0.1,
            "cacheWrite5m": 0.625
          }
        }
      ],
      "contextWindow": 997952,
      "maxOutputTokens": 65536,
      "source": "https://www.alibabacloud.com/help/en/model-studio/model-pricing"
    },
    {
      "key": "dashscope/qwen3-coder-flash-2025-07-28",
      "provider": "dashscope",
      "input": 0.3,
      "output": 1.5,
      "tiers": [
        {
          "kind": "prompt",
          "id": "prompt:0",
          "from": 0,
          "to": 32000,
          "rates": {
            "input": 0.3,
            "output": 1.5
          }
        },
        {
          "kind": "prompt",
          "id": "prompt:32000",
          "from": 32000,
          "rates": {
            "input": 0.5,
            "output": 2.5
          }
        }
      ],
      "contextWindow": 997952,
      "maxOutputTokens": 65536,
      "source": "https://www.alibabacloud.com/help/en/model-studio/models"
    },
    {
      "key": "dashscope/qwen3-coder-plus",
      "provider": "dashscope",
      "input": 1,
      "output": 5,
      "cacheRead": 0.1,
      "tiers": [
        {
          "kind": "prompt",
          "id": "prompt:0",
          "from": 0,
          "to": 32000,
          "rates": {
            "input": 1,
            "output": 5,
            "cacheRead": 0.1
          }
        },
        {
          "kind": "prompt",
          "id": "prompt:32000",
          "from": 32000,
          "rates": {
            "input": 1.8,
            "output": 9,
            "cacheRead": 0.18
          }
        }
      ],
      "contextWindow": 997952,
      "maxOutputTokens": 65536,
      "source": "https://www.alibabacloud.com/help/en/model-studio/models"
    },
    {
      "key": "dashscope/qwen3-coder-plus-2025-07-22",
      "provider": "dashscope",
      "input": 1,
      "output": 5,
      "tiers": [
        {
          "kind": "prompt",
          "id": "prompt:0",
          "from": 0,
          "to": 32000,
          "rates": {
            "input": 1,
            "output": 5
          }
        },
        {
          "kind": "prompt",
          "id": "prompt:32000",
          "from": 32000,
          "rates": {
            "input": 1.8,
            "output": 9
          }
        }
      ],
      "contextWindow": 997952,
      "maxOutputTokens": 65536,
      "source": "https://www.alibabacloud.com/help/en/model-studio/models"
    },
    {
      "key": "dashscope/qwen3-max-preview",
      "provider": "dashscope",
      "input": 1.2,
      "output": 6,
      "tiers": [
        {
          "kind": "prompt",
          "id": "prompt:0",
          "from": 0,
          "to": 32000,
          "rates": {
            "input": 1.2,
            "output": 6
          }
        },
        {
          "kind": "prompt",
          "id": "prompt:32000",
          "from": 32000,
          "rates": {
            "input": 2.4,
            "output": 12
          }
        }
      ],
      "contextWindow": 258048,
      "maxOutputTokens": 65536,
      "source": "https://www.alibabacloud.com/help/en/model-studio/models"
    },
    {
      "key": "dashscope/qwen3-max",
      "provider": "dashscope",
      "input": 1.2,
      "output": 6,
      "tiers": [
        {
          "kind": "prompt",
          "id": "prompt:0",
          "from": 0,
          "to": 32000,
          "rates": {
            "input": 1.2,
            "output": 6
          }
        },
        {
          "kind": "prompt",
          "id": "prompt:32000",
          "from": 32000,
          "rates": {
            "input": 2.4,
            "output": 12
          }
        }
      ],
      "contextWindow": 258048,
      "maxOutputTokens": 65536,
      "source": "https://www.alibabacloud.com/help/en/model-studio/models"
    },
    {
      "key": "dashscope/qwen3-max-2026-01-23",
      "provider": "dashscope",
      "input": 1.2,
      "output": 6,
      "tiers": [
        {
          "kind": "prompt",
          "id": "prompt:0",
          "from": 0,
          "to": 32000,
          "rates": {
            "input": 1.2,
            "output": 6
          }
        },
        {
          "kind": "prompt",
          "id": "prompt:32000",
          "from": 32000,
          "rates": {
            "input": 2.4,
            "output": 12
          }
        }
      ],
      "contextWindow": 258048,
      "maxOutputTokens": 65536,
      "source": "https://www.alibabacloud.com/help/en/model-studio/models"
    },
    {
      "key": "dashscope/qwen3-next-80b-a3b-instruct",
      "provider": "dashscope",
      "input": 0.15,
      "output": 1.2,
      "contextWindow": 262144,
      "maxOutputTokens": 65536,
      "source": "https://www.alibabacloud.com/help/en/model-studio/model-pricing"
    },
    {
      "key": "dashscope/qwen3-next-80b-a3b-thinking",
      "provider": "dashscope",
      "input": 0.15,
      "output": 1.2,
      "contextWindow": 262144,
      "maxOutputTokens": 65536,
      "source": "https://www.alibabacloud.com/help/en/model-studio/model-pricing"
    },
    {
      "key": "dashscope/qwen3-vl-235b-a22b-instruct",
      "provider": "dashscope",
      "input": 0.4,
      "output": 1.6,
      "contextWindow": 131072,
      "maxOutputTokens": 32768,
      "source": "https://www.alibabacloud.com/help/en/model-studio/model-pricing"
    },
    {
      "key": "dashscope/qwen3-vl-235b-a22b-thinking",
      "provider": "dashscope",
      "input": 0.4,
      "output": 4,
      "contextWindow": 131072,
      "maxOutputTokens": 32768,
      "source": "https://www.alibabacloud.com/help/en/model-studio/model-pricing"
    },
    {
      "key": "dashscope/qwen3-vl-32b-instruct",
      "provider": "dashscope",
      "input": 0.16,
      "output": 0.64,
      "contextWindow": 131072,
      "maxOutputTokens": 32768,
      "source": "https://www.alibabacloud.com/help/en/model-studio/model-pricing"
    },
    {
      "key": "dashscope/qwen3-vl-32b-thinking",
      "provider": "dashscope",
      "input": 0.16,
      "output": 2.87,
      "contextWindow": 131072,
      "maxOutputTokens": 32768,
      "source": "https://www.alibabacloud.com/help/en/model-studio/model-pricing"
    },
    {
      "key": "dashscope/qwen3-vl-plus",
      "provider": "dashscope",
      "input": 0.2,
      "output": 1.6,
      "cacheRead": 0.04,
      "cacheWrite5m": 0.25,
      "tiers": [
        {
          "kind": "prompt",
          "id": "prompt:0",
          "from": 0,
          "to": 32000,
          "rates": {
            "input": 0.2,
            "output": 1.6,
            "cacheRead": 0.04,
            "cacheWrite5m": 0.25
          }
        },
        {
          "kind": "prompt",
          "id": "prompt:32000",
          "from": 32000,
          "rates": {
            "input": 0.3,
            "output": 2.4,
            "cacheRead": 0.06,
            "cacheWrite5m": 0.375
          }
        }
      ],
      "contextWindow": 260096,
      "maxOutputTokens": 32768,
      "source": "https://www.alibabacloud.com/help/en/model-studio/model-pricing"
    },
    {
      "key": "dashscope/qwen3.5-plus",
      "provider": "dashscope",
      "input": 0.4,
      "output": 2.4,
      "cacheRead": 0.04,
      "cacheWrite5m": 0.5,
      "tiers": [
        {
          "kind": "prompt",
          "id": "prompt:0",
          "from": 0,
          "to": 256000,
          "rates": {
            "input": 0.4,
            "output": 2.4,
            "cacheRead": 0.04,
            "cacheWrite5m": 0.5
          }
        },
        {
          "kind": "prompt",
          "id": "prompt:256000",
          "from": 256000,
          "rates": {
            "input": 0.5,
            "output": 3,
            "cacheRead": 0.05,
            "cacheWrite5m": 0.625
          }
        }
      ],
      "contextWindow": 991808,
      "maxOutputTokens": 65536,
      "source": "https://www.alibabacloud.com/help/en/model-studio/model-pricing"
    },
    {
      "key": "dashscope/qwen3.5-plus-2026-04-20",
      "provider": "dashscope",
      "input": 0.4,
      "output": 2.4,
      "cacheRead": 0.04,
      "cacheWrite5m": 0.5,
      "tiers": [
        {
          "kind": "prompt",
          "id": "prompt:0",
          "from": 0,
          "to": 256000,
          "rates": {
            "input": 0.4,
            "output": 2.4,
            "cacheRead": 0.04,
            "cacheWrite5m": 0.5
          }
        },
        {
          "kind": "prompt",
          "id": "prompt:256000",
          "from": 256000,
          "rates": {
            "input": 0.5,
            "output": 3,
            "cacheRead": 0.05,
            "cacheWrite5m": 0.625
          }
        }
      ],
      "contextWindow": 991808,
      "maxOutputTokens": 65536,
      "source": "https://www.alibabacloud.com/help/en/model-studio/model-pricing"
    },
    {
      "key": "dashscope/qwen3.5-plus-2026-02-15",
      "provider": "dashscope",
      "input": 0.4,
      "output": 2.4,
      "tiers": [
        {
          "kind": "prompt",
          "id": "prompt:0",
          "from": 0,
          "to": 256000,
          "rates": {
            "input": 0.4,
            "output": 2.4
          }
        },
        {
          "kind": "prompt",
          "id": "prompt:256000",
          "from": 256000,
          "rates": {
            "input": 0.5,
            "output": 3
          }
        }
      ],
      "contextWindow": 991808,
      "maxOutputTokens": 65536,
      "source": "https://www.alibabacloud.com/help/en/model-studio/model-pricing"
    },
    {
      "key": "dashscope/qwen3.7-max",
      "provider": "dashscope",
      "input": 2.5,
      "output": 7.5,
      "cacheRead": 0.5,
      "cacheWrite5m": 3.125,
      "contextWindow": 991808,
      "maxOutputTokens": 65536,
      "source": "https://www.alibabacloud.com/help/en/model-studio/models"
    },
    {
      "key": "dashscope/qwen3.7-max-2026-06-08",
      "provider": "dashscope",
      "input": 2.5,
      "output": 7.5,
      "cacheRead": 0.5,
      "cacheWrite5m": 3.125,
      "contextWindow": 991808,
      "maxOutputTokens": 131072,
      "source": "https://www.alibabacloud.com/help/en/model-studio/model-pricing"
    },
    {
      "key": "dashscope/qwen3.7-max-2026-05-20",
      "provider": "dashscope",
      "input": 2.5,
      "output": 7.5,
      "cacheRead": 0.5,
      "cacheWrite5m": 3.125,
      "contextWindow": 991808,
      "maxOutputTokens": 131072,
      "source": "https://www.alibabacloud.com/help/en/model-studio/model-pricing"
    },
    {
      "key": "dashscope/qwen3.7-plus",
      "provider": "dashscope",
      "input": 0.4,
      "output": 1.6,
      "cacheRead": 0.08,
      "cacheWrite5m": 0.5,
      "tiers": [
        {
          "kind": "prompt",
          "id": "prompt:0",
          "from": 0,
          "to": 256000,
          "rates": {
            "input": 0.4,
            "output": 1.6,
            "cacheRead": 0.08,
            "cacheWrite5m": 0.5
          }
        },
        {
          "kind": "prompt",
          "id": "prompt:256000",
          "from": 256000,
          "rates": {
            "input": 1.2,
            "output": 4.8,
            "cacheRead": 0.24,
            "cacheWrite5m": 1.5
          }
        }
      ],
      "contextWindow": 991808,
      "maxOutputTokens": 131072,
      "source": "https://www.alibabacloud.com/help/en/model-studio/model-pricing"
    },
    {
      "key": "dashscope/qwen3.7-plus-2026-05-26",
      "provider": "dashscope",
      "input": 0.4,
      "output": 1.6,
      "cacheRead": 0.08,
      "cacheWrite5m": 0.5,
      "tiers": [
        {
          "kind": "prompt",
          "id": "prompt:0",
          "from": 0,
          "to": 256000,
          "rates": {
            "input": 0.4,
            "output": 1.6,
            "cacheRead": 0.08,
            "cacheWrite5m": 0.5
          }
        },
        {
          "kind": "prompt",
          "id": "prompt:256000",
          "from": 256000,
          "rates": {
            "input": 1.2,
            "output": 4.8,
            "cacheRead": 0.24,
            "cacheWrite5m": 1.5
          }
        }
      ],
      "contextWindow": 991808,
      "maxOutputTokens": 131072,
      "source": "https://www.alibabacloud.com/help/en/model-studio/model-pricing"
    },
    {
      "key": "dashscope/qwen3.6-plus",
      "provider": "dashscope",
      "input": 0.5,
      "output": 3,
      "cacheRead": 0.05,
      "cacheWrite5m": 0.625,
      "tiers": [
        {
          "kind": "prompt",
          "id": "prompt:0",
          "from": 0,
          "to": 256000,
          "rates": {
            "input": 0.5,
            "output": 3,
            "cacheRead": 0.05,
            "cacheWrite5m": 0.625
          }
        },
        {
          "kind": "prompt",
          "id": "prompt:256000",
          "from": 256000,
          "rates": {
            "input": 2,
            "output": 6,
            "cacheRead": 0.2,
            "cacheWrite5m": 2.5
          }
        }
      ],
      "contextWindow": 991808,
      "maxOutputTokens": 65536,
      "source": "https://www.alibabacloud.com/help/en/model-studio/model-pricing"
    },
    {
      "key": "dashscope/qwen3.6-plus-2026-04-02",
      "provider": "dashscope",
      "input": 0.5,
      "output": 3,
      "tiers": [
        {
          "kind": "prompt",
          "id": "prompt:0",
          "from": 0,
          "to": 256000,
          "rates": {
            "input": 0.5,
            "output": 3
          }
        },
        {
          "kind": "prompt",
          "id": "prompt:256000",
          "from": 256000,
          "rates": {
            "input": 2,
            "output": 6
          }
        }
      ],
      "contextWindow": 991808,
      "maxOutputTokens": 65536,
      "source": "https://www.alibabacloud.com/help/en/model-studio/model-pricing"
    },
    {
      "key": "dashscope/qwen3.8-max",
      "provider": "dashscope",
      "input": 2,
      "output": 6,
      "cacheRead": 0.25,
      "contextWindow": 991808,
      "maxOutputTokens": 131072,
      "source": "https://www.alibabacloud.com/help/en/model-studio/models"
    },
    {
      "key": "dashscope/qwen4-max",
      "provider": "dashscope",
      "input": 1.5,
      "output": 4.5,
      "cacheRead": 0.075,
      "cacheWrite5m": 1.875,
      "contextWindow": 991808,
      "maxOutputTokens": 131072,
      "source": "https://www.alibabacloud.com/help/en/model-studio/model-pricing"
    },
    {
      "key": "dashscope/qwen3.8-flash",
      "provider": "dashscope",
      "input": 0.15,
      "output": 0.47,
      "cacheRead": 0.016,
      "cacheWrite5m": 0.2,
      "contextWindow": 991808,
      "maxOutputTokens": 131072,
      "source": "https://docs.modelstudio.console.alibabacloud.com/en/model-studio/model-pricing"
    },
    {
      "key": "dashscope/qwen3.8-omni-flash",
      "provider": "dashscope",
      "input": 0.15,
      "output": 0.47,
      "cacheRead": 0.016,
      "contextWindow": 991808,
      "maxOutputTokens": 131072,
      "source": "https://docs.modelstudio.console.alibabacloud.com/en/model-studio/model-pricing"
    },
    {
      "key": "dashscope/qwq-plus",
      "provider": "dashscope",
      "input": 0.8,
      "output": 2.4,
      "contextWindow": 98304,
      "maxOutputTokens": 8192,
      "source": "https://www.alibabacloud.com/help/en/model-studio/models"
    },
    {
      "key": "qwencloud/qwen-coder",
      "provider": "qwencloud",
      "input": 0.3,
      "output": 1.5,
      "contextWindow": 1000000,
      "maxOutputTokens": 16384,
      "source": "https://www.qwencloud.com/models"
    },
    {
      "key": "qwencloud/qwen-flash",
      "provider": "qwencloud",
      "input": 0.05,
      "output": 0.4,
      "cacheRead": 0.01,
      "cacheWrite5m": 0.0625,
      "tiers": [
        {
          "kind": "prompt",
          "id": "prompt:0",
          "from": 0,
          "to": 256000,
          "rates": {
            "input": 0.05,
            "output": 0.4,
            "cacheRead": 0.01,
            "cacheWrite5m": 0.0625
          }
        },
        {
          "kind": "prompt",
          "id": "prompt:256000",
          "from": 256000,
          "rates": {
            "input": 0.25,
            "output": 2,
            "cacheRead": 0.05,
            "cacheWrite5m": 0.3125
          }
        }
      ],
      "contextWindow": 997952,
      "maxOutputTokens": 32768,
      "source": "https://www.alibabacloud.com/help/en/model-studio/model-pricing"
    },
    {
      "key": "qwencloud/qwen-flash-2025-07-28",
      "provider": "qwencloud",
      "input": 0.05,
      "output": 0.4,
      "tiers": [
        {
          "kind": "prompt",
          "id": "prompt:0",
          "from": 0,
          "to": 256000,
          "rates": {
            "input": 0.05,
            "output": 0.4
          }
        },
        {
          "kind": "prompt",
          "id": "prompt:256000",
          "from": 256000,
          "rates": {
            "input": 0.25,
            "output": 2
          }
        }
      ],
      "contextWindow": 997952,
      "maxOutputTokens": 32768,
      "source": "https://www.qwencloud.com/models"
    },
    {
      "key": "qwencloud/qwen3.7-flash",
      "provider": "qwencloud",
      "input": 0.03,
      "output": 0.13,
      "cacheRead": 0.006,
      "cacheWrite5m": 0.0375,
      "tiers": [
        {
          "kind": "prompt",
          "id": "prompt:0",
          "from": 0,
          "to": 32000,
          "rates": {
            "input": 0.03,
            "output": 0.13,
            "cacheRead": 0.006,
            "cacheWrite5m": 0.0375
          }
        },
        {
          "kind": "prompt",
          "id": "prompt:32000",
          "from": 32000,
          "rates": {
            "input": 0.1,
            "output": 0.4,
            "cacheRead": 0.02,
            "cacheWrite5m": 0.125
          }
        }
      ],
      "contextWindow": 991808,
      "maxOutputTokens": 131072,
      "source": "https://www.alibabacloud.com/help/en/model-studio/model-pricing"
    },
    {
      "key": "qwencloud/qwen3.7-flash-2026-07-15",
      "provider": "qwencloud",
      "input": 0.03,
      "output": 0.13,
      "cacheRead": 0.006,
      "cacheWrite5m": 0.0375,
      "tiers": [
        {
          "kind": "prompt",
          "id": "prompt:0",
          "from": 0,
          "to": 32000,
          "rates": {
            "input": 0.03,
            "output": 0.13,
            "cacheRead": 0.006,
            "cacheWrite5m": 0.0375
          }
        },
        {
          "kind": "prompt",
          "id": "prompt:32000",
          "from": 32000,
          "rates": {
            "input": 0.1,
            "output": 0.4,
            "cacheRead": 0.02,
            "cacheWrite5m": 0.125
          }
        }
      ],
      "contextWindow": 991808,
      "maxOutputTokens": 131072,
      "source": "https://www.alibabacloud.com/help/en/model-studio/model-pricing"
    },
    {
      "key": "qwencloud/qwen3.6-flash",
      "provider": "qwencloud",
      "input": 0.25,
      "output": 1.5,
      "cacheRead": 0.025,
      "cacheWrite5m": 0.3125,
      "tiers": [
        {
          "kind": "prompt",
          "id": "prompt:0",
          "from": 0,
          "to": 256000,
          "rates": {
            "input": 0.25,
            "output": 1.5,
            "cacheRead": 0.025,
            "cacheWrite5m": 0.3125
          }
        },
        {
          "kind": "prompt",
          "id": "prompt:256000",
          "from": 256000,
          "rates": {
            "input": 1,
            "output": 4,
            "cacheRead": 0.1,
            "cacheWrite5m": 1.25
          }
        }
      ],
      "contextWindow": 991808,
      "maxOutputTokens": 65536,
      "source": "https://www.alibabacloud.com/help/en/model-studio/model-pricing"
    },
    {
      "key": "qwencloud/qwen3.6-flash-2026-04-16",
      "provider": "qwencloud",
      "input": 0.25,
      "output": 1.5,
      "tiers": [
        {
          "kind": "prompt",
          "id": "prompt:0",
          "from": 0,
          "to": 256000,
          "rates": {
            "input": 0.25,
            "output": 1.5
          }
        },
        {
          "kind": "prompt",
          "id": "prompt:256000",
          "from": 256000,
          "rates": {
            "input": 1,
            "output": 4
          }
        }
      ],
      "contextWindow": 991808,
      "maxOutputTokens": 65536,
      "source": "https://www.alibabacloud.com/help/en/model-studio/model-pricing"
    },
    {
      "key": "qwencloud/qwen3.5-flash",
      "provider": "qwencloud",
      "input": 0.1,
      "output": 0.4,
      "cacheRead": 0.01,
      "cacheWrite5m": 0.125,
      "contextWindow": 991808,
      "maxOutputTokens": 65536,
      "source": "https://www.alibabacloud.com/help/en/model-studio/model-pricing"
    },
    {
      "key": "qwencloud/qwen3.5-flash-2026-02-23",
      "provider": "qwencloud",
      "input": 0.1,
      "output": 0.4,
      "contextWindow": 991808,
      "maxOutputTokens": 65536,
      "source": "https://www.alibabacloud.com/help/en/model-studio/model-pricing"
    },
    {
      "key": "qwencloud/qwen-max",
      "provider": "qwencloud",
      "input": 1.6,
      "output": 6.4,
      "cacheRead": 0.32,
      "contextWindow": 30720,
      "maxOutputTokens": 8192,
      "source": "https://www.alibabacloud.com/help/en/model-studio/model-pricing"
    },
    {
      "key": "qwencloud/qwen-plus",
      "provider": "qwencloud",
      "input": 0.4,
      "output": 1.2,
      "cacheRead": 0.08,
      "cacheWrite5m": 0.5,
      "tiers": [
        {
          "kind": "prompt",
          "id": "prompt:0",
          "from": 0,
          "to": 256000,
          "rates": {
            "input": 0.4,
            "output": 1.2,
            "cacheRead": 0.08,
            "cacheWrite5m": 0.5
          }
        },
        {
          "kind": "prompt",
          "id": "prompt:256000",
          "from": 256000,
          "rates": {
            "input": 1.2,
            "output": 3.6,
            "cacheRead": 0.24,
            "cacheWrite5m": 1.5
          }
        }
      ],
      "contextWindow": 997952,
      "maxOutputTokens": 32768,
      "source": "https://www.alibabacloud.com/help/en/model-studio/model-pricing"
    },
    {
      "key": "qwencloud/qwen-plus-2025-12-01",
      "provider": "qwencloud",
      "input": 0.4,
      "output": 1.2,
      "tiers": [
        {
          "kind": "prompt",
          "id": "prompt:0",
          "from": 0,
          "to": 256000,
          "rates": {
            "input": 0.4,
            "output": 1.2
          }
        },
        {
          "kind": "prompt",
          "id": "prompt:256000",
          "from": 256000,
          "rates": {
            "input": 1.2,
            "output": 3.6
          }
        }
      ],
      "contextWindow": 997952,
      "maxOutputTokens": 32768,
      "source": "https://www.alibabacloud.com/help/en/model-studio/model-pricing"
    },
    {
      "key": "qwencloud/qwen-plus-2025-01-25",
      "provider": "qwencloud",
      "input": 0.4,
      "output": 1.2,
      "contextWindow": 129024,
      "maxOutputTokens": 8192,
      "source": "https://www.qwencloud.com/models"
    },
    {
      "key": "qwencloud/qwen-plus-2025-04-28",
      "provider": "qwencloud",
      "input": 0.4,
      "output": 1.2,
      "contextWindow": 129024,
      "maxOutputTokens": 16384,
      "source": "https://www.qwencloud.com/models"
    },
    {
      "key": "qwencloud/qwen-plus-2025-07-14",
      "provider": "qwencloud",
      "input": 0.4,
      "output": 1.2,
      "contextWindow": 129024,
      "maxOutputTokens": 16384,
      "source": "https://www.qwencloud.com/models"
    },
    {
      "key": "qwencloud/qwen-plus-2025-07-28",
      "provider": "qwencloud",
      "input": 0.4,
      "output": 1.2,
      "tiers": [
        {
          "kind": "prompt",
          "id": "prompt:0",
          "from": 0,
          "to": 256000,
          "rates": {
            "input": 0.4,
            "output": 1.2
          }
        },
        {
          "kind": "prompt",
          "id": "prompt:256000",
          "from": 256000,
          "rates": {
            "input": 1.2,
            "output": 3.6
          }
        }
      ],
      "contextWindow": 997952,
      "maxOutputTokens": 32768,
      "source": "https://www.qwencloud.com/models"
    },
    {
      "key": "qwencloud/qwen-plus-2025-09-11",
      "provider": "qwencloud",
      "input": 0.4,
      "output": 1.2,
      "tiers": [
        {
          "kind": "prompt",
          "id": "prompt:0",
          "from": 0,
          "to": 256000,
          "rates": {
            "input": 0.4,
            "output": 1.2
          }
        },
        {
          "kind": "prompt",
          "id": "prompt:256000",
          "from": 256000,
          "rates": {
            "input": 1.2,
            "output": 3.6
          }
        }
      ],
      "contextWindow": 997952,
      "maxOutputTokens": 32768,
      "source": "https://www.qwencloud.com/models"
    },
    {
      "key": "qwencloud/qwen-plus-latest",
      "provider": "qwencloud",
      "input": 0.4,
      "output": 1.2,
      "tiers": [
        {
          "kind": "prompt",
          "id": "prompt:0",
          "from": 0,
          "to": 256000,
          "rates": {
            "input": 0.4,
            "output": 1.2
          }
        },
        {
          "kind": "prompt",
          "id": "prompt:256000",
          "from": 256000,
          "rates": {
            "input": 1.2,
            "output": 3.6
          }
        }
      ],
      "contextWindow": 997952,
      "maxOutputTokens": 32768,
      "source": "https://www.qwencloud.com/models"
    },
    {
      "key": "qwencloud/qwen-turbo",
      "provider": "qwencloud",
      "input": 0.05,
      "output": 0.2,
      "contextWindow": 129024,
      "maxOutputTokens": 16384,
      "source": "https://www.qwencloud.com/models"
    },
    {
      "key": "qwencloud/qwen-turbo-2024-11-01",
      "provider": "qwencloud",
      "input": 0.05,
      "output": 0.2,
      "contextWindow": 1000000,
      "maxOutputTokens": 8192,
      "source": "https://www.qwencloud.com/models"
    },
    {
      "key": "qwencloud/qwen-turbo-2025-04-28",
      "provider": "qwencloud",
      "input": 0.05,
      "output": 0.2,
      "contextWindow": 1000000,
      "maxOutputTokens": 16384,
      "source": "https://www.qwencloud.com/models"
    },
    {
      "key": "qwencloud/qwen-turbo-latest",
      "provider": "qwencloud",
      "input": 0.05,
      "output": 0.2,
      "contextWindow": 1000000,
      "maxOutputTokens": 16384,
      "source": "https://www.qwencloud.com/models"
    },
    {
      "key": "qwencloud/qwen3-30b-a3b",
      "provider": "qwencloud",
      "contextWindow": 129024,
      "maxOutputTokens": 16384,
      "source": "https://www.qwencloud.com/models"
    },
    {
      "key": "qwencloud/qwen3-coder-flash",
      "provider": "qwencloud",
      "input": 0.3,
      "output": 1.5,
      "cacheRead": 0.06,
      "cacheWrite5m": 0.375,
      "tiers": [
        {
          "kind": "prompt",
          "id": "prompt:0",
          "from": 0,
          "to": 32000,
          "rates": {
            "input": 0.3,
            "output": 1.5,
            "cacheRead": 0.06,
            "cacheWrite5m": 0.375
          }
        },
        {
          "kind": "prompt",
          "id": "prompt:32000",
          "from": 32000,
          "rates": {
            "input": 0.5,
            "output": 2.5,
            "cacheRead": 0.1,
            "cacheWrite5m": 0.625
          }
        }
      ],
      "contextWindow": 997952,
      "maxOutputTokens": 65536,
      "source": "https://www.alibabacloud.com/help/en/model-studio/model-pricing"
    },
    {
      "key": "qwencloud/qwen3-coder-flash-2025-07-28",
      "provider": "qwencloud",
      "input": 0.3,
      "output": 1.5,
      "tiers": [
        {
          "kind": "prompt",
          "id": "prompt:0",
          "from": 0,
          "to": 32000,
          "rates": {
            "input": 0.3,
            "output": 1.5
          }
        },
        {
          "kind": "prompt",
          "id": "prompt:32000",
          "from": 32000,
          "rates": {
            "input": 0.5,
            "output": 2.5
          }
        }
      ],
      "contextWindow": 997952,
      "maxOutputTokens": 65536,
      "source": "https://www.qwencloud.com/models"
    },
    {
      "key": "qwencloud/qwen3-coder-plus",
      "provider": "qwencloud",
      "input": 1,
      "output": 5,
      "cacheRead": 0.1,
      "tiers": [
        {
          "kind": "prompt",
          "id": "prompt:0",
          "from": 0,
          "to": 32000,
          "rates": {
            "input": 1,
            "output": 5,
            "cacheRead": 0.1
          }
        },
        {
          "kind": "prompt",
          "id": "prompt:32000",
          "from": 32000,
          "rates": {
            "input": 1.8,
            "output": 9,
            "cacheRead": 0.18
          }
        }
      ],
      "contextWindow": 997952,
      "maxOutputTokens": 65536,
      "source": "https://www.qwencloud.com/models"
    },
    {
      "key": "qwencloud/qwen3-coder-plus-2025-07-22",
      "provider": "qwencloud",
      "input": 1,
      "output": 5,
      "tiers": [
        {
          "kind": "prompt",
          "id": "prompt:0",
          "from": 0,
          "to": 32000,
          "rates": {
            "input": 1,
            "output": 5
          }
        },
        {
          "kind": "prompt",
          "id": "prompt:32000",
          "from": 32000,
          "rates": {
            "input": 1.8,
            "output": 9
          }
        }
      ],
      "contextWindow": 997952,
      "maxOutputTokens": 65536,
      "source": "https://www.qwencloud.com/models"
    },
    {
      "key": "qwencloud/qwen3-max-preview",
      "provider": "qwencloud",
      "input": 1.2,
      "output": 6,
      "tiers": [
        {
          "kind": "prompt",
          "id": "prompt:0",
          "from": 0,
          "to": 32000,
          "rates": {
            "input": 1.2,
            "output": 6
          }
        },
        {
          "kind": "prompt",
          "id": "prompt:32000",
          "from": 32000,
          "rates": {
            "input": 2.4,
            "output": 12
          }
        }
      ],
      "contextWindow": 258048,
      "maxOutputTokens": 65536,
      "source": "https://www.qwencloud.com/models"
    },
    {
      "key": "qwencloud/qwen3-max",
      "provider": "qwencloud",
      "input": 1.2,
      "output": 6,
      "tiers": [
        {
          "kind": "prompt",
          "id": "prompt:0",
          "from": 0,
          "to": 32000,
          "rates": {
            "input": 1.2,
            "output": 6
          }
        },
        {
          "kind": "prompt",
          "id": "prompt:32000",
          "from": 32000,
          "rates": {
            "input": 2.4,
            "output": 12
          }
        }
      ],
      "contextWindow": 258048,
      "maxOutputTokens": 65536,
      "source": "https://www.qwencloud.com/models"
    },
    {
      "key": "qwencloud/qwen3-max-2026-01-23",
      "provider": "qwencloud",
      "input": 1.2,
      "output": 6,
      "tiers": [
        {
          "kind": "prompt",
          "id": "prompt:0",
          "from": 0,
          "to": 32000,
          "rates": {
            "input": 1.2,
            "output": 6
          }
        },
        {
          "kind": "prompt",
          "id": "prompt:32000",
          "from": 32000,
          "rates": {
            "input": 2.4,
            "output": 12
          }
        }
      ],
      "contextWindow": 258048,
      "maxOutputTokens": 65536,
      "source": "https://www.qwencloud.com/models"
    },
    {
      "key": "qwencloud/qwen3-next-80b-a3b-instruct",
      "provider": "qwencloud",
      "input": 0.15,
      "output": 1.2,
      "contextWindow": 262144,
      "maxOutputTokens": 65536,
      "source": "https://www.qwencloud.com/models"
    },
    {
      "key": "qwencloud/qwen3-next-80b-a3b-thinking",
      "provider": "qwencloud",
      "input": 0.15,
      "output": 1.2,
      "contextWindow": 262144,
      "maxOutputTokens": 65536,
      "source": "https://www.qwencloud.com/models"
    },
    {
      "key": "qwencloud/qwen3-vl-235b-a22b-instruct",
      "provider": "qwencloud",
      "input": 0.4,
      "output": 1.6,
      "contextWindow": 131072,
      "maxOutputTokens": 32768,
      "source": "https://www.qwencloud.com/models"
    },
    {
      "key": "qwencloud/qwen3-vl-235b-a22b-thinking",
      "provider": "qwencloud",
      "input": 0.4,
      "output": 4,
      "contextWindow": 131072,
      "maxOutputTokens": 32768,
      "source": "https://www.qwencloud.com/models"
    },
    {
      "key": "qwencloud/qwen3-vl-32b-instruct",
      "provider": "qwencloud",
      "input": 0.16,
      "output": 0.64,
      "contextWindow": 131072,
      "maxOutputTokens": 32768,
      "source": "https://www.qwencloud.com/models"
    },
    {
      "key": "qwencloud/qwen3-vl-32b-thinking",
      "provider": "qwencloud",
      "input": 0.16,
      "output": 2.87,
      "contextWindow": 131072,
      "maxOutputTokens": 32768,
      "source": "https://www.qwencloud.com/models"
    },
    {
      "key": "qwencloud/qwen3-vl-plus",
      "provider": "qwencloud",
      "input": 0.2,
      "output": 1.6,
      "cacheRead": 0.04,
      "cacheWrite5m": 0.25,
      "tiers": [
        {
          "kind": "prompt",
          "id": "prompt:0",
          "from": 0,
          "to": 32000,
          "rates": {
            "input": 0.2,
            "output": 1.6,
            "cacheRead": 0.04,
            "cacheWrite5m": 0.25
          }
        },
        {
          "kind": "prompt",
          "id": "prompt:32000",
          "from": 32000,
          "rates": {
            "input": 0.3,
            "output": 2.4,
            "cacheRead": 0.06,
            "cacheWrite5m": 0.375
          }
        }
      ],
      "contextWindow": 260096,
      "maxOutputTokens": 32768,
      "source": "https://www.alibabacloud.com/help/en/model-studio/model-pricing"
    },
    {
      "key": "qwencloud/qwen3.5-plus",
      "provider": "qwencloud",
      "input": 0.4,
      "output": 2.4,
      "cacheRead": 0.04,
      "cacheWrite5m": 0.5,
      "tiers": [
        {
          "kind": "prompt",
          "id": "prompt:0",
          "from": 0,
          "to": 256000,
          "rates": {
            "input": 0.4,
            "output": 2.4,
            "cacheRead": 0.04,
            "cacheWrite5m": 0.5
          }
        },
        {
          "kind": "prompt",
          "id": "prompt:256000",
          "from": 256000,
          "rates": {
            "input": 0.5,
            "output": 3,
            "cacheRead": 0.05,
            "cacheWrite5m": 0.625
          }
        }
      ],
      "contextWindow": 991808,
      "maxOutputTokens": 65536,
      "source": "https://www.alibabacloud.com/help/en/model-studio/model-pricing"
    },
    {
      "key": "qwencloud/qwen3.5-plus-2026-04-20",
      "provider": "qwencloud",
      "input": 0.4,
      "output": 2.4,
      "cacheRead": 0.04,
      "cacheWrite5m": 0.5,
      "tiers": [
        {
          "kind": "prompt",
          "id": "prompt:0",
          "from": 0,
          "to": 256000,
          "rates": {
            "input": 0.4,
            "output": 2.4,
            "cacheRead": 0.04,
            "cacheWrite5m": 0.5
          }
        },
        {
          "kind": "prompt",
          "id": "prompt:256000",
          "from": 256000,
          "rates": {
            "input": 0.5,
            "output": 3,
            "cacheRead": 0.05,
            "cacheWrite5m": 0.625
          }
        }
      ],
      "contextWindow": 991808,
      "maxOutputTokens": 65536,
      "source": "https://www.alibabacloud.com/help/en/model-studio/model-pricing"
    },
    {
      "key": "qwencloud/qwen3.5-plus-2026-02-15",
      "provider": "qwencloud",
      "input": 0.4,
      "output": 2.4,
      "tiers": [
        {
          "kind": "prompt",
          "id": "prompt:0",
          "from": 0,
          "to": 256000,
          "rates": {
            "input": 0.4,
            "output": 2.4
          }
        },
        {
          "kind": "prompt",
          "id": "prompt:256000",
          "from": 256000,
          "rates": {
            "input": 0.5,
            "output": 3
          }
        }
      ],
      "contextWindow": 991808,
      "maxOutputTokens": 65536,
      "source": "https://www.alibabacloud.com/help/en/model-studio/model-pricing"
    },
    {
      "key": "qwencloud/qwen3.7-max",
      "provider": "qwencloud",
      "input": 2.5,
      "output": 7.5,
      "cacheRead": 0.5,
      "cacheWrite5m": 3.125,
      "contextWindow": 991808,
      "maxOutputTokens": 65536,
      "source": "https://www.qwencloud.com/models"
    },
    {
      "key": "qwencloud/qwen3.7-max-2026-06-08",
      "provider": "qwencloud",
      "input": 2.5,
      "output": 7.5,
      "cacheRead": 0.5,
      "cacheWrite5m": 3.125,
      "contextWindow": 991808,
      "maxOutputTokens": 131072,
      "source": "https://www.alibabacloud.com/help/en/model-studio/model-pricing"
    },
    {
      "key": "qwencloud/qwen3.7-max-2026-05-20",
      "provider": "qwencloud",
      "input": 2.5,
      "output": 7.5,
      "cacheRead": 0.5,
      "cacheWrite5m": 3.125,
      "contextWindow": 991808,
      "maxOutputTokens": 131072,
      "source": "https://www.alibabacloud.com/help/en/model-studio/model-pricing"
    },
    {
      "key": "qwencloud/qwen3.7-plus",
      "provider": "qwencloud",
      "input": 0.4,
      "output": 1.6,
      "cacheRead": 0.08,
      "cacheWrite5m": 0.5,
      "tiers": [
        {
          "kind": "prompt",
          "id": "prompt:0",
          "from": 0,
          "to": 256000,
          "rates": {
            "input": 0.4,
            "output": 1.6,
            "cacheRead": 0.08,
            "cacheWrite5m": 0.5
          }
        },
        {
          "kind": "prompt",
          "id": "prompt:256000",
          "from": 256000,
          "rates": {
            "input": 1.2,
            "output": 4.8,
            "cacheRead": 0.24,
            "cacheWrite5m": 1.5
          }
        }
      ],
      "contextWindow": 991808,
      "maxOutputTokens": 131072,
      "source": "https://www.alibabacloud.com/help/en/model-studio/model-pricing"
    },
    {
      "key": "qwencloud/qwen3.7-plus-2026-05-26",
      "provider": "qwencloud",
      "input": 0.4,
      "output": 1.6,
      "cacheRead": 0.08,
      "cacheWrite5m": 0.5,
      "tiers": [
        {
          "kind": "prompt",
          "id": "prompt:0",
          "from": 0,
          "to": 256000,
          "rates": {
            "input": 0.4,
            "output": 1.6,
            "cacheRead": 0.08,
            "cacheWrite5m": 0.5
          }
        },
        {
          "kind": "prompt",
          "id": "prompt:256000",
          "from": 256000,
          "rates": {
            "input": 1.2,
            "output": 4.8,
            "cacheRead": 0.24,
            "cacheWrite5m": 1.5
          }
        }
      ],
      "contextWindow": 991808,
      "maxOutputTokens": 131072,
      "source": "https://www.alibabacloud.com/help/en/model-studio/model-pricing"
    },
    {
      "key": "qwencloud/qwen3.6-plus",
      "provider": "qwencloud",
      "input": 0.5,
      "output": 3,
      "cacheRead": 0.05,
      "cacheWrite5m": 0.625,
      "tiers": [
        {
          "kind": "prompt",
          "id": "prompt:0",
          "from": 0,
          "to": 256000,
          "rates": {
            "input": 0.5,
            "output": 3,
            "cacheRead": 0.05,
            "cacheWrite5m": 0.625
          }
        },
        {
          "kind": "prompt",
          "id": "prompt:256000",
          "from": 256000,
          "rates": {
            "input": 2,
            "output": 6,
            "cacheRead": 0.2,
            "cacheWrite5m": 2.5
          }
        }
      ],
      "contextWindow": 991808,
      "maxOutputTokens": 65536,
      "source": "https://www.alibabacloud.com/help/en/model-studio/model-pricing"
    },
    {
      "key": "qwencloud/qwen3.6-plus-2026-04-02",
      "provider": "qwencloud",
      "input": 0.5,
      "output": 3,
      "tiers": [
        {
          "kind": "prompt",
          "id": "prompt:0",
          "from": 0,
          "to": 256000,
          "rates": {
            "input": 0.5,
            "output": 3
          }
        },
        {
          "kind": "prompt",
          "id": "prompt:256000",
          "from": 256000,
          "rates": {
            "input": 2,
            "output": 6
          }
        }
      ],
      "contextWindow": 991808,
      "maxOutputTokens": 65536,
      "source": "https://www.alibabacloud.com/help/en/model-studio/model-pricing"
    },
    {
      "key": "qwencloud/qwen3.8-max",
      "provider": "qwencloud",
      "input": 2,
      "output": 6,
      "cacheRead": 0.25,
      "contextWindow": 991808,
      "maxOutputTokens": 131072,
      "source": "https://www.qwencloud.com/models"
    },
    {
      "key": "qwencloud/qwq-plus",
      "provider": "qwencloud",
      "input": 0.8,
      "output": 2.4,
      "contextWindow": 98304,
      "maxOutputTokens": 8192,
      "source": "https://www.qwencloud.com/models"
    },
    {
      "key": "deepseek/deepseek-chat",
      "provider": "deepseek",
      "input": 0.28,
      "output": 0.42,
      "cacheRead": 0.028,
      "cacheWrite5m": 0,
      "contextWindow": 131072,
      "maxOutputTokens": 8192,
      "source": "https://api-docs.deepseek.com/quick_start/pricing"
    },
    {
      "key": "deepseek/deepseek-coder",
      "provider": "deepseek",
      "input": 0.14,
      "output": 0.28,
      "cacheRead": 0.014,
      "contextWindow": 128000,
      "maxOutputTokens": 4096
    },
    {
      "key": "deepseek/deepseek-r1",
      "provider": "deepseek",
      "input": 0.55,
      "output": 2.19,
      "cacheRead": 0.14,
      "contextWindow": 65536,
      "maxOutputTokens": 8192
    },
    {
      "key": "deepseek/deepseek-reasoner",
      "provider": "deepseek",
      "input": 0.28,
      "output": 0.42,
      "cacheRead": 0.028,
      "contextWindow": 131072,
      "maxOutputTokens": 65536,
      "source": "https://api-docs.deepseek.com/quick_start/pricing"
    },
    {
      "key": "deepseek/deepseek-v3",
      "provider": "deepseek",
      "input": 0.27,
      "output": 1.1,
      "cacheRead": 0.07,
      "cacheWrite5m": 0,
      "contextWindow": 65536,
      "maxOutputTokens": 8192
    },
    {
      "key": "deepseek/deepseek-v3.2",
      "provider": "deepseek",
      "input": 0.28,
      "output": 0.4,
      "cacheRead": 0.028,
      "contextWindow": 163840,
      "maxOutputTokens": 163840
    },
    {
      "key": "ft:gpt-3.5-turbo",
      "provider": "openai",
      "input": 3,
      "output": 6,
      "contextWindow": 16385,
      "maxOutputTokens": 4096,
      "source": "https://developers.openai.com/api/docs/pricing"
    },
    {
      "key": "ft:gpt-3.5-turbo-0125",
      "provider": "openai",
      "input": 3,
      "output": 6,
      "contextWindow": 16385,
      "maxOutputTokens": 4096
    },
    {
      "key": "ft:gpt-3.5-turbo-0613",
      "provider": "openai",
      "input": 3,
      "output": 6,
      "contextWindow": 4096,
      "maxOutputTokens": 4096
    },
    {
      "key": "ft:gpt-3.5-turbo-1106",
      "provider": "openai",
      "input": 3,
      "output": 6,
      "contextWindow": 16385,
      "maxOutputTokens": 4096
    },
    {
      "key": "ft:gpt-4-0613",
      "provider": "openai",
      "input": 30,
      "output": 60,
      "contextWindow": 8192,
      "maxOutputTokens": 4096
    },
    {
      "key": "ft:gpt-4o-2024-08-06",
      "provider": "openai",
      "input": 3.75,
      "output": 15,
      "cacheRead": 1.875,
      "contextWindow": 128000,
      "maxOutputTokens": 16384,
      "source": "https://developers.openai.com/api/docs/pricing"
    },
    {
      "key": "ft:gpt-4o-2024-11-20",
      "provider": "openai",
      "input": 3.75,
      "output": 15,
      "cacheWrite5m": 1.875,
      "contextWindow": 128000,
      "maxOutputTokens": 16384
    },
    {
      "key": "ft:gpt-4o-mini-2024-07-18",
      "provider": "openai",
      "input": 0.3,
      "output": 1.2,
      "cacheRead": 0.15,
      "contextWindow": 128000,
      "maxOutputTokens": 16384,
      "source": "https://developers.openai.com/api/docs/pricing"
    },
    {
      "key": "ft:gpt-4.1-2025-04-14",
      "provider": "openai",
      "input": 3,
      "output": 12,
      "cacheRead": 0.75,
      "contextWindow": 1047576,
      "maxOutputTokens": 32768,
      "source": "https://developers.openai.com/api/docs/pricing"
    },
    {
      "key": "ft:gpt-4.1-mini-2025-04-14",
      "provider": "openai",
      "input": 0.8,
      "output": 3.2,
      "cacheRead": 0.2,
      "contextWindow": 1047576,
      "maxOutputTokens": 32768,
      "source": "https://developers.openai.com/api/docs/pricing"
    },
    {
      "key": "ft:gpt-4.1-nano-2025-04-14",
      "provider": "openai",
      "input": 0.2,
      "output": 0.8,
      "cacheRead": 0.05,
      "contextWindow": 1047576,
      "maxOutputTokens": 32768,
      "source": "https://developers.openai.com/api/docs/pricing"
    },
    {
      "key": "ft:o4-mini-2025-04-16",
      "provider": "openai",
      "input": 4,
      "output": 16,
      "cacheRead": 1,
      "contextWindow": 200000,
      "maxOutputTokens": 100000,
      "source": "https://developers.openai.com/api/docs/pricing"
    },
    {
      "key": "gemini/gemini-robotics-er-2-preview",
      "provider": "gemini",
      "input": 1,
      "output": 5,
      "cacheRead": 0.1,
      "contextWindow": 131072,
      "maxOutputTokens": 65536,
      "source": "https://ai.google.dev/gemini-api/docs/pricing"
    },
    {
      "key": "gemini/gemini-3.1-flash-lite-preview",
      "provider": "gemini",
      "input": 0.25,
      "output": 1.5,
      "cacheRead": 0.025,
      "contextWindow": 1048576,
      "maxOutputTokens": 65536,
      "source": "https://ai.google.dev/gemini-api/docs/pricing"
    },
    {
      "key": "gemini/deep-research-preview-04-2026",
      "provider": "gemini",
      "input": 2,
      "output": 12,
      "contextWindow": 1048576,
      "maxOutputTokens": 65536,
      "source": "https://ai.google.dev/gemini-api/docs/pricing"
    },
    {
      "key": "gemini/deep-research-max-preview-04-2026",
      "provider": "gemini",
      "input": 2,
      "output": 12,
      "contextWindow": 1048576,
      "maxOutputTokens": 65536,
      "source": "https://ai.google.dev/gemini-api/docs/pricing"
    },
    {
      "key": "gemini/gemini-2.5-flash",
      "provider": "gemini",
      "input": 0.3,
      "output": 2.5,
      "cacheRead": 0.03,
      "contextWindow": 1048576,
      "maxOutputTokens": 65536,
      "source": "https://ai.google.dev/gemini-api/docs/pricing"
    },
    {
      "key": "gemini/deep-research-pro-preview-12-2025",
      "provider": "gemini",
      "input": 2,
      "output": 12,
      "contextWindow": 1048576,
      "maxOutputTokens": 65536,
      "source": "https://ai.google.dev/gemini-api/docs/models/deep-research-pro-preview-12-2025"
    },
    {
      "key": "gemini/gemini-2.5-flash-lite",
      "provider": "gemini",
      "input": 0.1,
      "output": 0.4,
      "cacheRead": 0.01,
      "contextWindow": 1048576,
      "maxOutputTokens": 65536,
      "source": "https://ai.google.dev/gemini-api/docs/pricing"
    },
    {
      "key": "gemini/gemini-flash-latest",
      "provider": "gemini",
      "input": 0.75,
      "output": 3.75,
      "cacheRead": 0.075,
      "contextWindow": 1048576,
      "maxOutputTokens": 65536,
      "source": "https://ai.google.dev/gemini-api/docs/pricing"
    },
    {
      "key": "gemini/gemini-flash-lite-latest",
      "provider": "gemini",
      "input": 0.3,
      "output": 2.5,
      "cacheRead": 0.03,
      "contextWindow": 1048576,
      "maxOutputTokens": 65536,
      "source": "https://ai.google.dev/gemini-api/docs/pricing"
    },
    {
      "key": "gemini/gemini-2.5-pro",
      "provider": "gemini",
      "input": 1.25,
      "output": 10,
      "cacheRead": 0.125,
      "contextWindow": 1048576,
      "maxOutputTokens": 65536,
      "source": "https://ai.google.dev/gemini-api/docs/pricing"
    },
    {
      "key": "gemini/gemini-2.5-computer-use-preview-10-2025",
      "provider": "gemini",
      "input": 1.25,
      "output": 10,
      "contextWindow": 128000,
      "maxOutputTokens": 64000,
      "source": "https://ai.google.dev/gemini-api/docs/pricing"
    },
    {
      "key": "gemini/gemini-3.1-flash-lite",
      "provider": "gemini",
      "input": 0.25,
      "output": 1.5,
      "cacheRead": 0.025,
      "contextWindow": 1048576,
      "maxOutputTokens": 65536,
      "source": "https://ai.google.dev/gemini-api/docs/pricing"
    },
    {
      "key": "gemini/gemini-3.5-flash-lite",
      "provider": "gemini",
      "input": 0.3,
      "output": 2.5,
      "cacheRead": 0.03,
      "contextWindow": 1048576,
      "maxOutputTokens": 65536,
      "source": "https://ai.google.dev/gemini-api/docs/pricing"
    },
    {
      "key": "gemini/gemini-3-flash-preview",
      "provider": "gemini",
      "input": 0.5,
      "output": 3,
      "cacheRead": 0.05,
      "contextWindow": 1048576,
      "maxOutputTokens": 65536,
      "source": "https://ai.google.dev/gemini-api/docs/deprecations"
    },
    {
      "key": "gemini/gemini-3.5-flash",
      "provider": "gemini",
      "input": 1.5,
      "output": 9,
      "cacheRead": 0.15,
      "contextWindow": 1048576,
      "maxOutputTokens": 65536,
      "source": "https://ai.google.dev/gemini-api/docs/deprecations"
    },
    {
      "key": "gemini/gemini-3.6-flash",
      "provider": "gemini",
      "input": 0.75,
      "output": 3.75,
      "cacheRead": 0.075,
      "contextWindow": 1048576,
      "maxOutputTokens": 65536,
      "source": "https://ai.google.dev/gemini-api/docs/pricing"
    },
    {
      "key": "gemini/gemini-3.7-flash",
      "provider": "gemini",
      "input": 0.75,
      "output": 3.75,
      "cacheRead": 0.075,
      "contextWindow": 1048576,
      "maxOutputTokens": 65536,
      "source": "https://ai.google.dev/gemini-api/docs/deprecations"
    },
    {
      "key": "gemini/gemini-3.8-flash",
      "provider": "gemini",
      "input": 0.75,
      "output": 3.75,
      "cacheRead": 0.075,
      "contextWindow": 1048576,
      "maxOutputTokens": 65536,
      "source": "https://ai.google.dev/gemini-api/docs/pricing"
    },
    {
      "key": "gemini/gemini-omni-flash-preview",
      "provider": "gemini",
      "input": 1.5,
      "output": 9,
      "contextWindow": 131072,
      "maxOutputTokens": 65536,
      "source": "https://ai.google.dev/gemini-api/docs/deprecations"
    },
    {
      "key": "gemini/gemini-3.1-pro-preview",
      "provider": "gemini",
      "input": 2,
      "output": 12,
      "cacheRead": 0.2,
      "contextWindow": 1048576,
      "maxOutputTokens": 65536,
      "source": "https://ai.google.dev/gemini-api/docs/pricing"
    },
    {
      "key": "gemini/gemini-3.1-pro-preview-customtools",
      "provider": "gemini",
      "input": 2,
      "output": 12,
      "cacheRead": 0.2,
      "contextWindow": 1048576,
      "maxOutputTokens": 65536,
      "source": "https://ai.google.dev/gemini-api/docs/pricing"
    },
    {
      "key": "gemini/gemini-2.5-pro-preview-tts",
      "provider": "gemini",
      "input": 1,
      "output": 20,
      "cacheRead": 0.125,
      "contextWindow": 8192,
      "maxOutputTokens": 16384,
      "source": "https://ai.google.dev/gemini-api/docs/pricing"
    },
    {
      "key": "gemini/gemini-exp-1114",
      "provider": "gemini",
      "input": 0,
      "output": 0,
      "contextWindow": 1048576,
      "maxOutputTokens": 8192,
      "source": "https://ai.google.dev/pricing"
    },
    {
      "key": "gemini/gemini-exp-1206",
      "provider": "gemini",
      "input": 0,
      "output": 0,
      "contextWindow": 2097152,
      "maxOutputTokens": 8192,
      "source": "https://ai.google.dev/pricing"
    },
    {
      "key": "gemini/gemini-gemma-2-27b-it",
      "provider": "gemini",
      "input": 0.35,
      "output": 1.05,
      "contextWindow": 8192,
      "maxOutputTokens": 8192,
      "source": "https://cloud.google.com/vertex-ai/generative-ai/docs/learn/models#foundation_models"
    },
    {
      "key": "gemini/gemini-gemma-2-9b-it",
      "provider": "gemini",
      "input": 0.35,
      "output": 1.05,
      "contextWindow": 8192,
      "maxOutputTokens": 8192,
      "source": "https://cloud.google.com/vertex-ai/generative-ai/docs/learn/models#foundation_models"
    },
    {
      "key": "gemini/gemma-3-27b-it",
      "provider": "gemini",
      "input": 0,
      "output": 0,
      "contextWindow": 131072,
      "maxOutputTokens": 8192,
      "source": "https://aistudio.google.com"
    },
    {
      "key": "gemini/gemma-4-26b-a4b-it",
      "provider": "gemini",
      "input": 0,
      "output": 0,
      "contextWindow": 262144,
      "maxOutputTokens": 32768,
      "source": "https://ai.google.dev/gemini-api/docs/pricing"
    },
    {
      "key": "gemini/gemma-4-31b-it",
      "provider": "gemini",
      "input": 0,
      "output": 0,
      "contextWindow": 262144,
      "maxOutputTokens": 32768,
      "source": "https://ai.google.dev/gemini-api/docs/pricing"
    },
    {
      "key": "gemini/learnlm-1.5-pro-experimental",
      "provider": "gemini",
      "input": 0,
      "output": 0,
      "contextWindow": 32767,
      "maxOutputTokens": 8192,
      "source": "https://aistudio.google.com"
    },
    {
      "key": "gemini/lyria-3-clip-preview",
      "provider": "gemini",
      "input": 0,
      "output": 0,
      "contextWindow": 131072,
      "maxOutputTokens": 8192,
      "source": "https://ai.google.dev/gemini-api/docs/pricing"
    },
    {
      "key": "gemini/lyria-3-pro-preview",
      "provider": "gemini",
      "input": 0,
      "output": 0,
      "contextWindow": 131072,
      "maxOutputTokens": 8192,
      "source": "https://ai.google.dev/gemini-api/docs/deprecations"
    },
    {
      "key": "gpt-3.5-turbo",
      "provider": "openai",
      "input": 0.5,
      "output": 1.5,
      "contextWindow": 16385,
      "maxOutputTokens": 4096,
      "source": "https://developers.openai.com/api/docs/pricing"
    },
    {
      "key": "gpt-3.5-turbo-0125",
      "provider": "openai",
      "input": 0.5,
      "output": 1.5,
      "contextWindow": 16385,
      "maxOutputTokens": 4096,
      "source": "https://developers.openai.com/api/docs/pricing"
    },
    {
      "key": "gpt-3.5-turbo-1106",
      "provider": "openai",
      "input": 1,
      "output": 2,
      "contextWindow": 16385,
      "maxOutputTokens": 4096,
      "source": "https://developers.openai.com/api/docs/pricing"
    },
    {
      "key": "gpt-3.5-turbo-16k",
      "provider": "openai",
      "input": 3,
      "output": 4,
      "contextWindow": 16385,
      "maxOutputTokens": 4096,
      "source": "https://developers.openai.com/api/docs/deprecations"
    },
    {
      "key": "gpt-4",
      "provider": "openai",
      "input": 30,
      "output": 60,
      "contextWindow": 8192,
      "maxOutputTokens": 4096
    },
    {
      "key": "gpt-4-0613",
      "provider": "openai",
      "input": 30,
      "output": 60,
      "contextWindow": 8192,
      "maxOutputTokens": 4096,
      "source": "https://developers.openai.com/api/docs/pricing"
    },
    {
      "key": "gpt-4-1106-preview",
      "provider": "openai",
      "input": 10,
      "output": 30,
      "contextWindow": 128000,
      "maxOutputTokens": 4096
    },
    {
      "key": "gpt-4-turbo",
      "provider": "openai",
      "input": 10,
      "output": 30,
      "contextWindow": 128000,
      "maxOutputTokens": 4096
    },
    {
      "key": "gpt-4-turbo-2024-04-09",
      "provider": "openai",
      "input": 10,
      "output": 30,
      "contextWindow": 128000,
      "maxOutputTokens": 4096,
      "source": "https://developers.openai.com/api/docs/pricing"
    },
    {
      "key": "gpt-4.1",
      "provider": "openai",
      "input": 2,
      "output": 8,
      "cacheRead": 0.5,
      "contextWindow": 1047576,
      "maxOutputTokens": 32768,
      "source": "https://developers.openai.com/api/docs/pricing"
    },
    {
      "key": "gpt-4.1-2025-04-14",
      "provider": "openai",
      "input": 2,
      "output": 8,
      "cacheRead": 0.5,
      "contextWindow": 1047576,
      "maxOutputTokens": 32768,
      "source": "https://developers.openai.com/api/docs/pricing"
    },
    {
      "key": "gpt-4.1-mini",
      "provider": "openai",
      "input": 0.4,
      "output": 1.6,
      "cacheRead": 0.1,
      "contextWindow": 1047576,
      "maxOutputTokens": 32768,
      "source": "https://developers.openai.com/api/docs/pricing"
    },
    {
      "key": "gpt-4.1-mini-2025-04-14",
      "provider": "openai",
      "input": 0.4,
      "output": 1.6,
      "cacheRead": 0.1,
      "contextWindow": 1047576,
      "maxOutputTokens": 32768,
      "source": "https://developers.openai.com/api/docs/pricing"
    },
    {
      "key": "gpt-4.1-nano",
      "provider": "openai",
      "input": 0.1,
      "output": 0.4,
      "cacheRead": 0.025,
      "contextWindow": 1047576,
      "maxOutputTokens": 32768,
      "source": "https://developers.openai.com/api/docs/pricing"
    },
    {
      "key": "gpt-4.1-nano-2025-04-14",
      "provider": "openai",
      "input": 0.1,
      "output": 0.4,
      "cacheRead": 0.025,
      "contextWindow": 1047576,
      "maxOutputTokens": 32768,
      "source": "https://developers.openai.com/api/docs/pricing"
    },
    {
      "key": "gpt-4o",
      "provider": "openai",
      "input": 2.5,
      "output": 10,
      "cacheRead": 1.25,
      "contextWindow": 128000,
      "maxOutputTokens": 16384,
      "source": "https://developers.openai.com/api/docs/pricing"
    },
    {
      "key": "gpt-4o-2024-05-13",
      "provider": "openai",
      "input": 5,
      "output": 15,
      "contextWindow": 128000,
      "maxOutputTokens": 4096,
      "source": "https://developers.openai.com/api/docs/pricing"
    },
    {
      "key": "gpt-4o-2024-08-06",
      "provider": "openai",
      "input": 2.5,
      "output": 10,
      "cacheRead": 1.25,
      "contextWindow": 128000,
      "maxOutputTokens": 16384,
      "source": "https://developers.openai.com/api/docs/pricing"
    },
    {
      "key": "gpt-4o-2024-11-20",
      "provider": "openai",
      "input": 2.5,
      "output": 10,
      "cacheRead": 1.25,
      "contextWindow": 128000,
      "maxOutputTokens": 16384,
      "source": "https://developers.openai.com/api/docs/pricing"
    },
    {
      "key": "gpt-4o-audio-preview-2024-12-17",
      "provider": "openai",
      "input": 2.5,
      "output": 10,
      "contextWindow": 128000,
      "maxOutputTokens": 16384
    },
    {
      "key": "gpt-4o-audio-preview-2025-06-03",
      "provider": "openai",
      "input": 2.5,
      "output": 10,
      "contextWindow": 128000,
      "maxOutputTokens": 16384
    },
    {
      "key": "gpt-audio",
      "provider": "openai",
      "input": 2.5,
      "output": 10,
      "contextWindow": 128000,
      "maxOutputTokens": 16384,
      "source": "https://developers.openai.com/api/docs/pricing"
    },
    {
      "key": "gpt-audio-1.5",
      "provider": "openai",
      "input": 2.5,
      "output": 10,
      "contextWindow": 128000,
      "maxOutputTokens": 16384,
      "source": "https://developers.openai.com/api/docs/pricing"
    },
    {
      "key": "gpt-audio-2025-08-28",
      "provider": "openai",
      "input": 2.5,
      "output": 10,
      "contextWindow": 128000,
      "maxOutputTokens": 16384,
      "source": "https://developers.openai.com/api/docs/pricing"
    },
    {
      "key": "gpt-audio-mini",
      "provider": "openai",
      "input": 0.6,
      "output": 2.4,
      "contextWindow": 128000,
      "maxOutputTokens": 16384,
      "source": "https://developers.openai.com/api/docs/pricing"
    },
    {
      "key": "gpt-audio-mini-2025-10-06",
      "provider": "openai",
      "input": 0.6,
      "output": 2.4,
      "contextWindow": 128000,
      "maxOutputTokens": 16384,
      "source": "https://developers.openai.com/api/docs/models/gpt-audio-mini"
    },
    {
      "key": "gpt-audio-mini-2025-12-15",
      "provider": "openai",
      "input": 0.6,
      "output": 2.4,
      "contextWindow": 128000,
      "maxOutputTokens": 16384,
      "source": "https://developers.openai.com/api/docs/pricing"
    },
    {
      "key": "gpt-4o-mini",
      "provider": "openai",
      "input": 0.15,
      "output": 0.6,
      "cacheRead": 0.075,
      "contextWindow": 128000,
      "maxOutputTokens": 16384,
      "source": "https://developers.openai.com/api/docs/pricing"
    },
    {
      "key": "gpt-4o-mini-2024-07-18",
      "provider": "openai",
      "input": 0.15,
      "output": 0.6,
      "cacheRead": 0.075,
      "contextWindow": 128000,
      "maxOutputTokens": 16384,
      "source": "https://developers.openai.com/api/docs/pricing"
    },
    {
      "key": "gpt-4o-mini-audio-preview-2024-12-17",
      "provider": "openai",
      "input": 0.15,
      "output": 0.6,
      "contextWindow": 128000,
      "maxOutputTokens": 16384
    },
    {
      "key": "gpt-4o-mini-search-preview",
      "provider": "openai",
      "input": 0.15,
      "output": 0.6,
      "cacheRead": 0.075,
      "contextWindow": 128000,
      "maxOutputTokens": 16384
    },
    {
      "key": "gpt-4o-mini-search-preview-2025-03-11",
      "provider": "openai",
      "input": 0.15,
      "output": 0.6,
      "cacheRead": 0.075,
      "contextWindow": 128000,
      "maxOutputTokens": 16384,
      "source": "https://developers.openai.com/api/docs/models/gpt-4o-mini-search-preview"
    },
    {
      "key": "gpt-4o-search-preview",
      "provider": "openai",
      "input": 2.5,
      "output": 10,
      "cacheRead": 1.25,
      "contextWindow": 128000,
      "maxOutputTokens": 16384
    },
    {
      "key": "gpt-4o-search-preview-2025-03-11",
      "provider": "openai",
      "input": 2.5,
      "output": 10,
      "cacheRead": 1.25,
      "contextWindow": 128000,
      "maxOutputTokens": 16384,
      "source": "https://developers.openai.com/api/docs/models/gpt-4o-search-preview"
    },
    {
      "key": "gpt-5",
      "provider": "openai",
      "input": 1.25,
      "output": 10,
      "cacheRead": 0.125,
      "contextWindow": 272000,
      "maxOutputTokens": 128000,
      "source": "https://developers.openai.com/api/docs/pricing"
    },
    {
      "key": "gpt-5.1",
      "provider": "openai",
      "input": 1.25,
      "output": 10,
      "cacheRead": 0.125,
      "contextWindow": 272000,
      "maxOutputTokens": 128000,
      "source": "https://developers.openai.com/api/docs/pricing"
    },
    {
      "key": "gpt-5.1-chat-latest",
      "provider": "openai",
      "input": 1.25,
      "output": 10,
      "cacheRead": 0.125,
      "contextWindow": 128000,
      "maxOutputTokens": 16384,
      "source": "https://developers.openai.com/api/docs/models/gpt-5.1-chat-latest"
    },
    {
      "key": "gpt-5.1-2025-11-13",
      "provider": "openai",
      "input": 1.25,
      "output": 10,
      "cacheRead": 0.125,
      "contextWindow": 272000,
      "maxOutputTokens": 128000,
      "source": "https://developers.openai.com/api/docs/pricing"
    },
    {
      "key": "gpt-5.2",
      "provider": "openai",
      "input": 1.75,
      "output": 14,
      "cacheRead": 0.175,
      "contextWindow": 272000,
      "maxOutputTokens": 128000,
      "source": "https://developers.openai.com/api/docs/pricing"
    },
    {
      "key": "gpt-5.2-chat-latest",
      "provider": "openai",
      "input": 1.75,
      "output": 14,
      "cacheRead": 0.175,
      "contextWindow": 128000,
      "maxOutputTokens": 16384,
      "source": "https://developers.openai.com/api/docs/models/gpt-5.2-chat-latest"
    },
    {
      "key": "gpt-5.2-2025-12-11",
      "provider": "openai",
      "input": 1.75,
      "output": 14,
      "cacheRead": 0.175,
      "contextWindow": 272000,
      "maxOutputTokens": 128000,
      "source": "https://developers.openai.com/api/docs/pricing"
    },
    {
      "key": "gpt-6-astra",
      "provider": "openai",
      "input": 10,
      "output": 50,
      "cacheRead": 1,
      "cacheWrite5m": 12.5,
      "contextWindow": 922000,
      "maxOutputTokens": 128000,
      "source": "https://developers.openai.com/api/docs/pricing"
    },
    {
      "key": "gpt-6-sol",
      "provider": "openai",
      "input": 2,
      "output": 10,
      "cacheRead": 0.2,
      "cacheWrite5m": 2.5,
      "contextWindow": 922000,
      "maxOutputTokens": 128000,
      "source": "https://developers.openai.com/api/docs/pricing"
    },
    {
      "key": "gpt-6-luna",
      "provider": "openai",
      "input": 0.1,
      "output": 0.5,
      "cacheRead": 0.01,
      "cacheWrite5m": 0.125,
      "contextWindow": 922000,
      "maxOutputTokens": 128000,
      "source": "https://developers.openai.com/api/docs/pricing"
    },
    {
      "key": "gpt-5.6",
      "provider": "openai",
      "input": 5,
      "output": 30,
      "cacheRead": 0.5,
      "cacheWrite5m": 6.25,
      "contextWindow": 922000,
      "maxOutputTokens": 128000
    },
    {
      "key": "gpt-5.6-sol",
      "provider": "openai",
      "input": 5,
      "output": 30,
      "cacheRead": 0.5,
      "cacheWrite5m": 6.25,
      "contextWindow": 922000,
      "maxOutputTokens": 128000,
      "source": "https://developers.openai.com/api/docs/pricing"
    },
    {
      "key": "gpt-5.6-terra",
      "provider": "openai",
      "input": 2,
      "output": 12,
      "cacheRead": 0.2,
      "cacheWrite5m": 2.5,
      "contextWindow": 922000,
      "maxOutputTokens": 128000,
      "source": "https://developers.openai.com/api/docs/pricing"
    },
    {
      "key": "gpt-5.6-luna",
      "provider": "openai",
      "input": 0.2,
      "output": 1.2,
      "cacheRead": 0.02,
      "cacheWrite5m": 0.25,
      "contextWindow": 922000,
      "maxOutputTokens": 128000,
      "source": "https://developers.openai.com/api/docs/pricing"
    },
    {
      "key": "gpt-5.6-cyber",
      "provider": "openai",
      "input": 12.5,
      "output": 75,
      "cacheRead": 1.25,
      "cacheWrite5m": 15.625,
      "contextWindow": 272000,
      "maxOutputTokens": 128000,
      "source": "https://developers.openai.com/api/docs/pricing"
    },
    {
      "key": "daybreak-red-latest",
      "provider": "openai",
      "input": 12.5,
      "output": 75,
      "cacheRead": 1.25,
      "cacheWrite5m": 15.625,
      "contextWindow": 272000,
      "maxOutputTokens": 128000,
      "source": "https://developers.openai.com/api/docs/models/gpt-daybreak-red-latest"
    },
    {
      "key": "daybreak-blue-latest",
      "provider": "openai",
      "input": 5,
      "output": 30,
      "cacheRead": 0.5,
      "cacheWrite5m": 6.25,
      "contextWindow": 922000,
      "maxOutputTokens": 128000,
      "source": "https://developers.openai.com/api/docs/models/gpt-daybreak-blue-latest"
    },
    {
      "key": "chat-latest",
      "provider": "openai",
      "input": 5,
      "output": 30,
      "cacheRead": 0.5,
      "contextWindow": 272000,
      "maxOutputTokens": 128000,
      "source": "https://developers.openai.com/api/docs/pricing"
    },
    {
      "key": "gpt-5.5",
      "provider": "openai",
      "input": 5,
      "output": 30,
      "cacheRead": 0.5,
      "contextWindow": 1050000,
      "maxOutputTokens": 128000,
      "source": "https://developers.openai.com/api/docs/pricing"
    },
    {
      "key": "gpt-5.5-2026-04-23",
      "provider": "openai",
      "input": 5,
      "output": 30,
      "cacheRead": 0.5,
      "contextWindow": 1050000,
      "maxOutputTokens": 128000,
      "source": "https://developers.openai.com/api/docs/pricing"
    },
    {
      "key": "gpt-5.4",
      "provider": "openai",
      "input": 2.5,
      "output": 15,
      "cacheRead": 0.25,
      "contextWindow": 1050000,
      "maxOutputTokens": 128000,
      "source": "https://developers.openai.com/api/docs/pricing"
    },
    {
      "key": "gpt-5.4-2026-03-05",
      "provider": "openai",
      "input": 2.5,
      "output": 15,
      "cacheRead": 0.25,
      "contextWindow": 1050000,
      "maxOutputTokens": 128000,
      "source": "https://developers.openai.com/api/docs/pricing"
    },
    {
      "key": "gpt-5.4-mini",
      "provider": "openai",
      "input": 0.75,
      "output": 4.5,
      "cacheRead": 0.075,
      "contextWindow": 272000,
      "maxOutputTokens": 128000,
      "source": "https://developers.openai.com/api/docs/pricing"
    },
    {
      "key": "gpt-5.4-mini-2026-03-17",
      "provider": "openai",
      "input": 0.75,
      "output": 4.5,
      "cacheRead": 0.075,
      "contextWindow": 272000,
      "maxOutputTokens": 128000,
      "source": "https://developers.openai.com/api/docs/pricing"
    },
    {
      "key": "gpt-5.4-nano",
      "provider": "openai",
      "input": 0.2,
      "output": 1.25,
      "cacheRead": 0.02,
      "contextWindow": 272000,
      "maxOutputTokens": 128000,
      "source": "https://developers.openai.com/api/docs/pricing"
    },
    {
      "key": "gpt-5.4-nano-2026-03-17",
      "provider": "openai",
      "input": 0.2,
      "output": 1.25,
      "cacheRead": 0.02,
      "contextWindow": 272000,
      "maxOutputTokens": 128000,
      "source": "https://developers.openai.com/api/docs/pricing"
    },
    {
      "key": "gpt-5-2025-08-07",
      "provider": "openai",
      "input": 1.25,
      "output": 10,
      "cacheRead": 0.125,
      "contextWindow": 272000,
      "maxOutputTokens": 128000,
      "source": "https://developers.openai.com/api/docs/pricing"
    },
    {
      "key": "gpt-5-chat",
      "provider": "openai",
      "input": 1.25,
      "output": 10,
      "cacheRead": 0.125,
      "contextWindow": 128000,
      "maxOutputTokens": 16384,
      "source": "https://developers.openai.com/api/docs/deprecations"
    },
    {
      "key": "gpt-5-chat-latest",
      "provider": "openai",
      "input": 1.25,
      "output": 10,
      "cacheRead": 0.125,
      "contextWindow": 128000,
      "maxOutputTokens": 16384,
      "source": "https://developers.openai.com/api/docs/models/gpt-5-chat-latest"
    },
    {
      "key": "gpt-5.3-chat-latest",
      "provider": "openai",
      "input": 1.75,
      "output": 14,
      "cacheRead": 0.175,
      "contextWindow": 128000,
      "maxOutputTokens": 16384,
      "source": "https://developers.openai.com/api/docs/models/gpt-5.3-chat-latest"
    },
    {
      "key": "gpt-5-mini",
      "provider": "openai",
      "input": 0.25,
      "output": 2,
      "cacheRead": 0.025,
      "contextWindow": 272000,
      "maxOutputTokens": 128000,
      "source": "https://developers.openai.com/api/docs/pricing"
    },
    {
      "key": "gpt-5-mini-2025-08-07",
      "provider": "openai",
      "input": 0.25,
      "output": 2,
      "cacheRead": 0.025,
      "contextWindow": 272000,
      "maxOutputTokens": 128000,
      "source": "https://developers.openai.com/api/docs/pricing"
    },
    {
      "key": "gpt-5-nano",
      "provider": "openai",
      "input": 0.05,
      "output": 0.4,
      "cacheRead": 0.005,
      "contextWindow": 272000,
      "maxOutputTokens": 128000,
      "source": "https://developers.openai.com/api/docs/pricing"
    },
    {
      "key": "gpt-5-nano-2025-08-07",
      "provider": "openai",
      "input": 0.05,
      "output": 0.4,
      "cacheRead": 0.005,
      "contextWindow": 272000,
      "maxOutputTokens": 128000,
      "source": "https://developers.openai.com/api/docs/pricing"
    },
    {
      "key": "minimax/MiniMax-M2.1",
      "provider": "minimax",
      "input": 0.3,
      "output": 1.2,
      "cacheRead": 0.03,
      "cacheWrite5m": 0.375,
      "contextWindow": 1000000,
      "maxOutputTokens": 8192
    },
    {
      "key": "minimax/MiniMax-M2.1-lightning",
      "provider": "minimax",
      "input": 0.3,
      "output": 2.4,
      "cacheRead": 0.03,
      "cacheWrite5m": 0.375,
      "contextWindow": 1000000,
      "maxOutputTokens": 8192
    },
    {
      "key": "minimax/MiniMax-M2.5",
      "provider": "minimax",
      "input": 0.3,
      "output": 1.2,
      "cacheRead": 0.03,
      "cacheWrite5m": 0.375,
      "contextWindow": 1000000,
      "maxOutputTokens": 8192
    },
    {
      "key": "minimax/MiniMax-M2.5-lightning",
      "provider": "minimax",
      "input": 0.3,
      "output": 2.4,
      "cacheRead": 0.03,
      "cacheWrite5m": 0.375,
      "contextWindow": 1000000,
      "maxOutputTokens": 8192
    },
    {
      "key": "minimax/MiniMax-M2",
      "provider": "minimax",
      "input": 0.3,
      "output": 1.2,
      "cacheRead": 0.03,
      "cacheWrite5m": 0.375,
      "contextWindow": 200000,
      "maxOutputTokens": 8192
    },
    {
      "key": "minimax/MiniMax-M3",
      "provider": "minimax",
      "input": 0.3,
      "output": 1.2,
      "cacheRead": 0.06,
      "contextWindow": 1000000,
      "maxOutputTokens": 128000
    },
    {
      "key": "minimax/MiniMax-M3.1-Flash",
      "provider": "minimax",
      "input": 0.15,
      "output": 0.6,
      "cacheRead": 0.015,
      "contextWindow": 1000000,
      "source": "https://platform.minimax.io/docs/guides/pricing-paygo"
    },
    {
      "key": "moonshot/kimi-k2.7-code",
      "provider": "moonshot",
      "input": 0.95,
      "output": 4,
      "cacheRead": 0.19,
      "contextWindow": 262144,
      "maxOutputTokens": 262144,
      "source": "https://platform.kimi.ai/docs/pricing/chat-k27-code"
    },
    {
      "key": "moonshot/kimi-k2.5",
      "provider": "moonshot",
      "input": 0.6,
      "output": 3,
      "cacheRead": 0.1,
      "contextWindow": 262144,
      "maxOutputTokens": 262144,
      "source": "https://platform.moonshot.ai/docs/guide/kimi-k2-5-quickstart"
    },
    {
      "key": "moonshot/kimi-k2.6",
      "provider": "moonshot",
      "input": 0.95,
      "output": 4,
      "cacheRead": 0.16,
      "contextWindow": 262144,
      "maxOutputTokens": 262144,
      "source": "https://platform.kimi.ai/docs/pricing/chat-k26"
    },
    {
      "key": "moonshot/kimi-k3.1-pro",
      "provider": "moonshot",
      "input": 2,
      "output": 10,
      "cacheRead": 0.2,
      "cacheWrite5m": 2,
      "contextWindow": 1048576,
      "maxOutputTokens": 1048576,
      "source": "https://platform.kimi.ai/docs/pricing/chat"
    },
    {
      "key": "moonshot/kimi-k3.1-pro-highspeed",
      "provider": "moonshot",
      "input": 4,
      "output": 20,
      "cacheRead": 0.2,
      "cacheWrite5m": 4,
      "contextWindow": 1048576,
      "maxOutputTokens": 1048576,
      "source": "https://platform.kimi.ai/docs/pricing/chat"
    },
    {
      "key": "moonshot/kimi-k3",
      "provider": "moonshot",
      "input": 3,
      "output": 15,
      "cacheRead": 0.3,
      "cacheWrite5m": 3,
      "contextWindow": 1048576,
      "maxOutputTokens": 1048576,
      "source": "https://platform.kimi.ai/docs/pricing/chat-k3"
    },
    {
      "key": "moonshot/moonshot-v1-128k",
      "provider": "moonshot",
      "input": 2,
      "output": 5,
      "contextWindow": 131072,
      "maxOutputTokens": 131072,
      "source": "https://platform.moonshot.ai/docs/pricing"
    },
    {
      "key": "moonshot/moonshot-v1-128k-vision-preview",
      "provider": "moonshot",
      "input": 2,
      "output": 5,
      "contextWindow": 131072,
      "maxOutputTokens": 131072,
      "source": "https://platform.moonshot.ai/docs/pricing"
    },
    {
      "key": "moonshot/moonshot-v1-32k",
      "provider": "moonshot",
      "input": 1,
      "output": 3,
      "contextWindow": 32768,
      "maxOutputTokens": 32768,
      "source": "https://platform.moonshot.ai/docs/pricing"
    },
    {
      "key": "moonshot/moonshot-v1-32k-vision-preview",
      "provider": "moonshot",
      "input": 1,
      "output": 3,
      "contextWindow": 32768,
      "maxOutputTokens": 32768,
      "source": "https://platform.moonshot.ai/docs/pricing"
    },
    {
      "key": "moonshot/moonshot-v1-8k",
      "provider": "moonshot",
      "input": 0.2,
      "output": 2,
      "contextWindow": 8192,
      "maxOutputTokens": 8192,
      "source": "https://platform.moonshot.ai/docs/pricing"
    },
    {
      "key": "moonshot/moonshot-v1-8k-vision-preview",
      "provider": "moonshot",
      "input": 0.2,
      "output": 2,
      "contextWindow": 8192,
      "maxOutputTokens": 8192,
      "source": "https://platform.moonshot.ai/docs/pricing"
    },
    {
      "key": "moonshot/moonshot-v1-auto",
      "provider": "moonshot",
      "input": 2,
      "output": 5,
      "contextWindow": 131072,
      "maxOutputTokens": 131072,
      "source": "https://platform.moonshot.ai/docs/pricing"
    },
    {
      "key": "o1",
      "provider": "openai",
      "input": 15,
      "output": 60,
      "cacheRead": 7.5,
      "contextWindow": 200000,
      "maxOutputTokens": 100000,
      "source": "https://developers.openai.com/api/docs/pricing"
    },
    {
      "key": "o1-2024-12-17",
      "provider": "openai",
      "input": 15,
      "output": 60,
      "cacheRead": 7.5,
      "contextWindow": 200000,
      "maxOutputTokens": 100000,
      "source": "https://developers.openai.com/api/docs/pricing"
    },
    {
      "key": "o3",
      "provider": "openai",
      "input": 2,
      "output": 8,
      "cacheRead": 0.5,
      "contextWindow": 200000,
      "maxOutputTokens": 100000,
      "source": "https://developers.openai.com/api/docs/pricing"
    },
    {
      "key": "o3-2025-04-16",
      "provider": "openai",
      "input": 2,
      "output": 8,
      "cacheRead": 0.5,
      "contextWindow": 200000,
      "maxOutputTokens": 100000,
      "source": "https://developers.openai.com/api/docs/pricing"
    },
    {
      "key": "o3-mini",
      "provider": "openai",
      "input": 1.1,
      "output": 4.4,
      "cacheRead": 0.55,
      "contextWindow": 200000,
      "maxOutputTokens": 100000,
      "source": "https://developers.openai.com/api/docs/pricing"
    },
    {
      "key": "o3-mini-2025-01-31",
      "provider": "openai",
      "input": 1.1,
      "output": 4.4,
      "cacheRead": 0.55,
      "contextWindow": 200000,
      "maxOutputTokens": 100000,
      "source": "https://developers.openai.com/api/docs/pricing"
    },
    {
      "key": "o4-mini",
      "provider": "openai",
      "input": 1.1,
      "output": 4.4,
      "cacheRead": 0.275,
      "contextWindow": 200000,
      "maxOutputTokens": 100000,
      "source": "https://developers.openai.com/api/docs/pricing"
    },
    {
      "key": "o4-mini-2025-04-16",
      "provider": "openai",
      "input": 1.1,
      "output": 4.4,
      "cacheRead": 0.275,
      "contextWindow": 200000,
      "maxOutputTokens": 100000,
      "source": "https://developers.openai.com/api/docs/pricing"
    },
    {
      "key": "zai/glm-5",
      "provider": "zai",
      "input": 1,
      "output": 3.2,
      "cacheRead": 0.2,
      "cacheWrite5m": 0,
      "contextWindow": 200000,
      "maxOutputTokens": 128000,
      "source": "https://docs.z.ai/guides/overview/pricing"
    },
    {
      "key": "zai/glm-5.3",
      "provider": "zai",
      "input": 1.4,
      "output": 4.4,
      "cacheRead": 0.26,
      "cacheWrite5m": 0,
      "contextWindow": 1000000,
      "maxOutputTokens": 128000,
      "source": "https://docs.z.ai/guides/overview/pricing"
    },
    {
      "key": "zai/glm-5.4",
      "provider": "zai",
      "input": 1.4,
      "output": 4.4,
      "cacheRead": 0.26,
      "cacheWrite5m": 0,
      "contextWindow": 1000000,
      "maxOutputTokens": 128000,
      "source": "https://docs.z.ai/guides/overview/pricing"
    },
    {
      "key": "zai/glm-5.3-flash",
      "provider": "zai",
      "input": 0.15,
      "output": 0.5,
      "cacheRead": 0.03,
      "cacheWrite5m": 0,
      "contextWindow": 1048576,
      "maxOutputTokens": 128000,
      "source": "https://docs.z.ai/guides/overview/pricing"
    },
    {
      "key": "zai/glm-5v-turbo",
      "provider": "zai",
      "input": 1.2,
      "output": 4,
      "cacheRead": 0.24,
      "contextWindow": 200000,
      "maxOutputTokens": 128000,
      "source": "https://vercel.com/ai-gateway/models/glm-5v-turbo"
    },
    {
      "key": "zai/glm-5.1",
      "provider": "zai",
      "input": 1.4,
      "output": 4.4,
      "cacheRead": 0.26,
      "cacheWrite5m": 0,
      "contextWindow": 200000,
      "maxOutputTokens": 128000,
      "source": "https://docs.z.ai/guides/overview/pricing"
    },
    {
      "key": "zai/glm-5-code",
      "provider": "zai",
      "input": 1.2,
      "output": 5,
      "cacheRead": 0.3,
      "cacheWrite5m": 0,
      "contextWindow": 200000,
      "maxOutputTokens": 128000,
      "source": "https://docs.z.ai/guides/overview/pricing"
    },
    {
      "key": "zai/glm-4.7",
      "provider": "zai",
      "input": 0.6,
      "output": 2.2,
      "cacheRead": 0.11,
      "cacheWrite5m": 0,
      "contextWindow": 200000,
      "maxOutputTokens": 128000,
      "source": "https://docs.z.ai/guides/overview/pricing"
    },
    {
      "key": "zai/glm-4.7-flash",
      "provider": "zai",
      "input": 0,
      "output": 0,
      "cacheRead": 0,
      "cacheWrite5m": 0,
      "contextWindow": 200000,
      "maxOutputTokens": 128000,
      "source": "https://docs.z.ai/guides/overview/pricing"
    },
    {
      "key": "zai/glm-4.6",
      "provider": "zai",
      "input": 0.6,
      "output": 2.2,
      "cacheRead": 0.11,
      "cacheWrite5m": 0,
      "contextWindow": 200000,
      "maxOutputTokens": 128000,
      "source": "https://docs.z.ai/guides/overview/pricing"
    },
    {
      "key": "zai/glm-4.5",
      "provider": "zai",
      "input": 0.6,
      "output": 2.2,
      "contextWindow": 128000,
      "maxOutputTokens": 32000,
      "source": "https://docs.z.ai/guides/overview/pricing"
    },
    {
      "key": "zai/glm-4.5v",
      "provider": "zai",
      "input": 0.6,
      "output": 1.8,
      "contextWindow": 128000,
      "maxOutputTokens": 32000,
      "source": "https://docs.z.ai/guides/overview/pricing"
    },
    {
      "key": "zai/glm-4.5-x",
      "provider": "zai",
      "input": 2.2,
      "output": 8.9,
      "contextWindow": 128000,
      "maxOutputTokens": 32000,
      "source": "https://docs.z.ai/guides/overview/pricing"
    },
    {
      "key": "zai/glm-4.5-air",
      "provider": "zai",
      "input": 0.2,
      "output": 1.1,
      "contextWindow": 128000,
      "maxOutputTokens": 32000,
      "source": "https://docs.z.ai/guides/overview/pricing"
    },
    {
      "key": "zai/glm-4.5-airx",
      "provider": "zai",
      "input": 1.1,
      "output": 4.5,
      "contextWindow": 128000,
      "maxOutputTokens": 32000,
      "source": "https://docs.z.ai/guides/overview/pricing"
    },
    {
      "key": "zai/glm-4-32b-0414-128k",
      "provider": "zai",
      "input": 0.1,
      "output": 0.1,
      "contextWindow": 128000,
      "maxOutputTokens": 32000,
      "source": "https://docs.z.ai/guides/overview/pricing"
    },
    {
      "key": "zai/glm-4.5-flash",
      "provider": "zai",
      "input": 0,
      "output": 0,
      "contextWindow": 128000,
      "maxOutputTokens": 32000,
      "source": "https://docs.z.ai/guides/overview/pricing"
    },
    {
      "key": "openai/container",
      "provider": "openai"
    },
    {
      "key": "gpt-5-search-api",
      "provider": "openai",
      "input": 1.25,
      "output": 10,
      "cacheRead": 0.125,
      "contextWindow": 272000,
      "maxOutputTokens": 128000,
      "source": "https://developers.openai.com/api/docs/pricing"
    },
    {
      "key": "gpt-5-search-api-2025-10-14",
      "provider": "openai",
      "input": 1.25,
      "output": 10,
      "cacheRead": 0.125,
      "contextWindow": 272000,
      "maxOutputTokens": 128000,
      "source": "https://developers.openai.com/api/docs/pricing"
    },
    {
      "key": "gemini-flash-latest",
      "provider": "gemini",
      "input": 0.75,
      "output": 3.75,
      "cacheRead": 0.075,
      "contextWindow": 1048576,
      "maxOutputTokens": 65536,
      "source": "https://ai.google.dev/gemini-api/docs/pricing"
    },
    {
      "key": "gemini-flash-lite-latest",
      "provider": "gemini",
      "input": 0.3,
      "output": 2.5,
      "cacheRead": 0.03,
      "contextWindow": 1048576,
      "maxOutputTokens": 65536,
      "source": "https://ai.google.dev/gemini-api/docs/pricing"
    },
    {
      "key": "gemini-pro-latest",
      "provider": "gemini",
      "input": 2,
      "output": 12,
      "cacheRead": 0.2,
      "contextWindow": 1048576,
      "maxOutputTokens": 65536,
      "source": "https://ai.google.dev/gemini-api/docs/pricing"
    },
    {
      "key": "gemini/gemini-pro-latest",
      "provider": "gemini",
      "input": 2,
      "output": 12,
      "cacheRead": 0.2,
      "contextWindow": 1048576,
      "maxOutputTokens": 65536,
      "source": "https://ai.google.dev/gemini-api/docs/pricing"
    },
    {
      "key": "gemini-exp-1206",
      "provider": "gemini",
      "input": 0.3,
      "output": 2.5,
      "cacheRead": 0.03,
      "contextWindow": 1048576,
      "maxOutputTokens": 65535,
      "source": "https://ai.google.dev/gemini-api/docs/models#gemini-2.5-flash-preview"
    },
    {
      "key": "deepseek-flash",
      "provider": "deepseek",
      "input": 0.3,
      "output": 1.2,
      "cacheRead": 0.006,
      "cacheWrite5m": 0,
      "contextWindow": 1000000,
      "maxOutputTokens": 393216,
      "source": "https://api-docs.deepseek.com/quick_start/pricing"
    },
    {
      "key": "deepseek-v4-flash",
      "provider": "deepseek",
      "input": 0.3,
      "output": 1.2,
      "cacheRead": 0.006,
      "cacheWrite5m": 0,
      "contextWindow": 1000000,
      "maxOutputTokens": 393216,
      "source": "https://api-docs.deepseek.com/quick_start/pricing"
    },
    {
      "key": "deepseek-v4-flash-vision-exp",
      "provider": "deepseek",
      "input": 0.3,
      "output": 1.2,
      "cacheRead": 0.006,
      "cacheWrite5m": 0,
      "contextWindow": 1000000,
      "maxOutputTokens": 393216,
      "source": "https://api-docs.deepseek.com/quick_start/pricing"
    },
    {
      "key": "deepseek-v4-pro",
      "provider": "deepseek",
      "input": 1.32,
      "output": 3.96,
      "cacheRead": 0.044,
      "cacheWrite5m": 0,
      "contextWindow": 1000000,
      "maxOutputTokens": 393216,
      "source": "https://api-docs.deepseek.com/quick_start/pricing"
    },
    {
      "key": "deepseek/deepseek-flash",
      "provider": "deepseek",
      "input": 0.3,
      "output": 1.2,
      "cacheRead": 0.006,
      "cacheWrite5m": 0,
      "contextWindow": 1000000,
      "maxOutputTokens": 393216,
      "source": "https://api-docs.deepseek.com/quick_start/pricing"
    },
    {
      "key": "deepseek/deepseek-v4-flash",
      "provider": "deepseek",
      "input": 0.3,
      "output": 1.2,
      "cacheRead": 0.006,
      "cacheWrite5m": 0,
      "contextWindow": 1000000,
      "maxOutputTokens": 393216,
      "source": "https://api-docs.deepseek.com/quick_start/pricing"
    },
    {
      "key": "deepseek/deepseek-v4-flash-vision-exp",
      "provider": "deepseek",
      "input": 0.3,
      "output": 1.2,
      "cacheRead": 0.006,
      "cacheWrite5m": 0,
      "contextWindow": 1000000,
      "maxOutputTokens": 393216,
      "source": "https://api-docs.deepseek.com/quick_start/pricing"
    },
    {
      "key": "deepseek/deepseek-v4-pro",
      "provider": "deepseek",
      "input": 1.32,
      "output": 3.96,
      "cacheRead": 0.044,
      "cacheWrite5m": 0,
      "contextWindow": 1000000,
      "maxOutputTokens": 393216,
      "source": "https://api-docs.deepseek.com/quick_start/pricing"
    },
    {
      "key": "claude-mythos-5",
      "provider": "anthropic",
      "input": 10,
      "output": 50,
      "cacheRead": 1,
      "cacheWrite5m": 12.5,
      "contextWindow": 1000000,
      "maxOutputTokens": 128000,
      "source": "https://platform.claude.com/docs/en/about-claude/pricing"
    },
    {
      "key": "claude-mythos-5-1",
      "provider": "anthropic",
      "input": 10,
      "output": 50,
      "cacheRead": 0.25,
      "cacheWrite5m": 12.5,
      "contextWindow": 1000000,
      "maxOutputTokens": 128000,
      "source": "https://platform.claude.com/docs/en/about-claude/pricing"
    },
    {
      "key": "claude-mythos-5-2",
      "provider": "anthropic",
      "input": 8,
      "output": 40,
      "cacheRead": 0.2,
      "cacheWrite5m": 10,
      "contextWindow": 1000000,
      "maxOutputTokens": 128000,
      "source": "https://platform.claude.com/docs/en/about-claude/pricing"
    },
    {
      "key": "claude-mythos-preview",
      "provider": "anthropic",
      "input": 10,
      "output": 50,
      "cacheRead": 1,
      "cacheWrite5m": 12.5,
      "contextWindow": 1000000,
      "maxOutputTokens": 128000,
      "source": "https://platform.claude.com/docs/en/about-claude/models/overview"
    },
    {
      "key": "gemini/gemini-robotics-er-2-streaming-preview",
      "provider": "gemini",
      "input": 1,
      "output": 5,
      "contextWindow": 131072,
      "maxOutputTokens": 65536,
      "source": "https://ai.google.dev/gemini-api/docs/pricing"
    },
    {
      "key": "gemini/gemini-omni-1.1-flash",
      "provider": "gemini",
      "input": 1.5,
      "output": 9,
      "contextWindow": 131072,
      "maxOutputTokens": 65536,
      "source": "https://ai.google.dev/gemini-api/docs/models/gemini-omni-flash"
    },
    {
      "key": "zai/glm-5.2",
      "provider": "zai",
      "input": 1.4,
      "output": 4.4,
      "cacheRead": 0.26,
      "cacheWrite5m": 0,
      "contextWindow": 1000000,
      "maxOutputTokens": 128000,
      "source": "https://docs.z.ai/guides/overview/pricing"
    },
    {
      "key": "gemini/lyria-3.5-clip-preview",
      "provider": "gemini",
      "input": 0,
      "output": 0,
      "contextWindow": 131072,
      "maxOutputTokens": 8192,
      "source": "https://ai.google.dev/gemini-api/docs/pricing"
    },
    {
      "key": "gemini/lyria-3.5-pro-preview",
      "provider": "gemini",
      "input": 0,
      "output": 0,
      "contextWindow": 131072,
      "maxOutputTokens": 8192,
      "source": "https://ai.google.dev/gemini-api/docs/pricing"
    },
    {
      "key": "gemini/lyria-3.5",
      "provider": "gemini",
      "input": 0,
      "output": 0,
      "contextWindow": 131072,
      "maxOutputTokens": 65536,
      "source": "https://ai.google.dev/gemini-api/docs/pricing"
    },
    {
      "key": "gemini/lyria-realtime-exp",
      "provider": "gemini",
      "input": 0,
      "output": 0,
      "contextWindow": 1048576,
      "maxOutputTokens": 65536,
      "source": "https://ai.google.dev/gemini-api/docs/models/lyria-realtime-exp"
    },
    {
      "key": "gpt-5.5-cyber",
      "provider": "openai",
      "input": 12.5,
      "output": 75,
      "cacheRead": 1.25,
      "source": "https://developers.openai.com/api/docs/pricing"
    },
    {
      "key": "gpt-5.5-cyber-preview",
      "provider": "openai",
      "input": 12.5,
      "output": 75,
      "cacheRead": 1.25,
      "source": "https://developers.openai.com/api/docs/pricing"
    },
    {
      "key": "gpt-rosalind-research",
      "provider": "openai",
      "input": 5,
      "output": 25,
      "cacheRead": 0.5,
      "source": "https://developers.openai.com/api/docs/pricing"
    },
    {
      "key": "gpt-6.1-sol",
      "provider": "openai",
      "input": 2,
      "output": 10,
      "cacheRead": 0.1,
      "cacheWrite5m": 2.5,
      "contextWindow": 922000,
      "maxOutputTokens": 128000,
      "source": "https://developers.openai.com/api/docs/pricing"
    },
    {
      "key": "claude-haiku-5-5",
      "provider": "anthropic",
      "input": 0.1,
      "output": 0.5,
      "cacheRead": 0.01,
      "cacheWrite5m": 0.125,
      "contextWindow": 1000000,
      "maxOutputTokens": 128000,
      "source": "https://platform.claude.com/docs/en/models/haiku-5-5/overview"
    },
    {
      "key": "gpt-rosalind-discovery",
      "provider": "openai",
      "input": 5,
      "output": 25,
      "cacheRead": 0.5,
      "source": "https://developers.openai.com/api/docs/pricing"
    },
    {
      "key": "gemini/gemini-4-argon",
      "provider": "gemini",
      "input": 4,
      "output": 20,
      "cacheRead": 0.2,
      "contextWindow": 1048576,
      "maxOutputTokens": 1048576,
      "source": "https://ai.google.dev/gemini-api/docs/pricing"
    },
    {
      "key": "gpt-6.1-terra",
      "provider": "openai",
      "input": 1,
      "output": 5,
      "cacheRead": 0.05,
      "cacheWrite5m": 1.25,
      "contextWindow": 922000,
      "maxOutputTokens": 128000,
      "source": "https://developers.openai.com/api/docs/pricing"
    },
    {
      "key": "gpt-6-rosalind",
      "provider": "openai",
      "input": 10,
      "output": 50,
      "cacheRead": 1,
      "cacheWrite5m": 12.5,
      "contextWindow": 922000,
      "maxOutputTokens": 128000,
      "source": "https://developers.openai.com/api/docs/pricing"
    },
    {
      "key": "gpt-6-cyber",
      "provider": "openai",
      "input": 20,
      "output": 100,
      "cacheRead": 2,
      "cacheWrite5m": 25,
      "contextWindow": 922000,
      "maxOutputTokens": 128000,
      "source": "https://developers.openai.com/api/docs/pricing"
    },
    {
      "key": "gpt-6-astra-law",
      "provider": "openai",
      "input": 10,
      "output": 50,
      "cacheRead": 1,
      "contextWindow": 922000,
      "maxOutputTokens": 128000,
      "source": "https://developers.openai.com/api/docs/pricing"
    },
    {
      "key": "gemini/gemini-omni-1.2-flash",
      "provider": "gemini",
      "input": 1.5,
      "output": 9,
      "contextWindow": 131072,
      "maxOutputTokens": 65536,
      "source": "https://ai.google.dev/gemini-api/docs/pricing"
    },
    {
      "key": "claude-fable-5-2",
      "provider": "anthropic",
      "input": 8,
      "output": 40,
      "cacheRead": 0.2,
      "cacheWrite5m": 10,
      "contextWindow": 1000000,
      "maxOutputTokens": 128000,
      "source": "https://platform.claude.com/docs/en/about-claude/pricing"
    },
    {
      "key": "gemini/gemini-4-carbon",
      "provider": "gemini",
      "input": 4,
      "output": 20,
      "cacheRead": 0.2,
      "contextWindow": 1048576,
      "maxOutputTokens": 1048576,
      "source": "https://aistudio.google.com/docs/pricing#gemini-4-carbon"
    },
    {
      "key": "gemini/gemini-4-hydrogen",
      "provider": "gemini",
      "input": 1.5,
      "output": 7.5,
      "cacheRead": 0.075,
      "contextWindow": 1048576,
      "maxOutputTokens": 1048576,
      "source": "https://aistudio.google.com/docs/pricing#gemini-4-hydrogen"
    },
    {
      "key": "gpt-6.3-astra",
      "provider": "openai",
      "input": 8,
      "output": 40,
      "cacheRead": 0.4,
      "cacheWrite5m": 10,
      "contextWindow": 922000,
      "maxOutputTokens": 128000,
      "source": "https://developers.openai.com/api/docs/pricing"
    },
    {
      "key": "gpt-6.2-astra",
      "provider": "openai",
      "input": 8,
      "output": 40,
      "cacheRead": 0.4,
      "cacheWrite5m": 10,
      "contextWindow": 922000,
      "maxOutputTokens": 128000,
      "source": "https://developers.openai.com/api/docs/pricing"
    },
    {
      "key": "gpt-6.2-sol",
      "provider": "openai",
      "input": 2,
      "output": 10,
      "cacheRead": 0.1,
      "cacheWrite5m": 2.5,
      "contextWindow": 922000,
      "maxOutputTokens": 128000,
      "source": "https://developers.openai.com/api/docs/pricing"
    },
    {
      "key": "gpt-6.2-astra-law",
      "provider": "openai",
      "input": 8,
      "output": 40,
      "cacheRead": 0.4,
      "cacheWrite5m": 10,
      "contextWindow": 922000,
      "maxOutputTokens": 128000,
      "source": "https://developers.openai.com/api/docs/pricing"
    },
    {
      "key": "gemini/gemini-4-neon",
      "provider": "gemini",
      "input": 3,
      "output": 15,
      "cacheRead": 0.15,
      "contextWindow": 1048576,
      "maxOutputTokens": 1048576,
      "source": "https://aistudio.google.com/docs/pricing#gemini-4-neon"
    },
    {
      "key": "gemini/genie-4",
      "provider": "gemini",
      "input": 1.5,
      "output": 9,
      "contextWindow": 1048576,
      "maxOutputTokens": 65536,
      "source": "https://ai.google.dev/gemini-api/docs/pricing"
    }
  ]
};
