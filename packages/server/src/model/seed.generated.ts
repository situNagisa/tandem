// 内置厂商数据：官方模型表的内置快照，由 scripts/model-table-snapshot.mjs 抓取官方页面生成。
// 每个厂商记录来源、解析规则与抓取日期（updatedAt）；页面没有给出最大输出的型号没有 maxOutputTokens。
import type { ModelPriceVendor } from '@tandem/protocol';

/** 首次启动写入价格表的内容：来源与抓取日期见各厂商的 source / updatedAt。 */
export const DEFAULT_VENDORS: ModelPriceVendor[] = [
  {
    "id": "anthropic",
    "label": "Anthropic",
    "source": "https://platform.claude.com/docs/en/about-claude/pricing",
    "rules": [
      {
        "url": "https://platform.claude.com/llms-full.txt",
        "until": "All other models use the standard 0.1x multiplier",
        "type": "markdown-table",
        "header": "5m cache writes",
        "columns": {
          "model": 0,
          "input": 1,
          "cacheWrite": 2,
          "cacheWrite1h": 3,
          "cacheRead": 4,
          "output": 5
        }
      },
      {
        "url": "https://platform.claude.com/llms-full.txt",
        "until": "All other models use the standard 0.1x multiplier",
        "type": "markdown-table",
        "header": "Max output tokens",
        "columns": {
          "model": 0,
          "maxOutputTokens": 1
        }
      }
    ],
    "updatedAt": "2026-11-27",
    "models": [
      {
        "model": "claude-2",
        "input": 8,
        "output": 24
      },
      {
        "model": "claude-3-opus",
        "input": 15,
        "output": 75,
        "cacheWrite5m": 18.75,
        "cacheWrite1h": 30,
        "cacheRead": 1.5
      },
      {
        "model": "claude-3-sonnet",
        "input": 3,
        "output": 15,
        "cacheWrite5m": 3.75,
        "cacheWrite1h": 6,
        "cacheRead": 0.3
      },
      {
        "model": "claude-3-5-sonnet",
        "input": 3,
        "output": 15,
        "cacheWrite5m": 3.75,
        "cacheWrite1h": 6,
        "cacheRead": 0.3
      },
      {
        "model": "claude-3.5-sonnet",
        "input": 3,
        "output": 15,
        "cacheWrite5m": 3.75,
        "cacheWrite1h": 6,
        "cacheRead": 0.3
      },
      {
        "model": "claude-3-7-sonnet",
        "input": 3,
        "output": 15,
        "cacheWrite5m": 3.75,
        "cacheWrite1h": 6,
        "cacheRead": 0.3
      },
      {
        "model": "claude-3.7-sonnet",
        "input": 3,
        "output": 15,
        "cacheWrite5m": 3.75,
        "cacheWrite1h": 6,
        "cacheRead": 0.3
      },
      {
        "model": "claude-3-5-haiku",
        "input": 0.8,
        "output": 4,
        "cacheWrite5m": 1,
        "cacheWrite1h": 1.6,
        "cacheRead": 0.08
      },
      {
        "model": "claude-3.5-haiku",
        "input": 0.8,
        "output": 4,
        "cacheWrite5m": 1,
        "cacheWrite1h": 1.6,
        "cacheRead": 0.08
      },
      {
        "model": "claude-3-haiku",
        "input": 0.25,
        "output": 1.25,
        "cacheWrite5m": 0.3,
        "cacheRead": 0.03
      },
      {
        "model": "claude-opus-4-1",
        "input": 15,
        "output": 75,
        "cacheWrite5m": 18.75,
        "cacheWrite1h": 30,
        "cacheRead": 1.5
      },
      {
        "model": "claude-opus-4",
        "input": 15,
        "output": 75,
        "cacheWrite5m": 18.75,
        "cacheWrite1h": 30,
        "cacheRead": 1.5
      },
      {
        "model": "claude-opus-4-5",
        "input": 5,
        "output": 25,
        "cacheWrite5m": 6.25,
        "cacheWrite1h": 10,
        "cacheRead": 0.5,
        "maxOutputTokens": 64000
      },
      {
        "model": "claude-opus-4-6",
        "input": 5,
        "output": 25,
        "cacheWrite5m": 6.25,
        "cacheWrite1h": 10,
        "cacheRead": 0.5,
        "maxOutputTokens": 128000
      },
      {
        "model": "claude-opus-4-7",
        "input": 5,
        "output": 25,
        "cacheWrite5m": 6.25,
        "cacheWrite1h": 10,
        "cacheRead": 0.5,
        "maxOutputTokens": 128000
      },
      {
        "model": "claude-opus-4-8",
        "input": 5,
        "output": 25,
        "cacheWrite5m": 6.25,
        "cacheWrite1h": 10,
        "cacheRead": 0.5,
        "maxOutputTokens": 128000
      },
      {
        "model": "claude-opus-5-5",
        "input": 4,
        "output": 20,
        "cacheWrite5m": 5,
        "cacheWrite1h": 8,
        "cacheRead": 0.2,
        "maxOutputTokens": 128000
      },
      {
        "model": "claude-opus-5",
        "input": 5,
        "output": 25,
        "cacheWrite5m": 6.25,
        "cacheWrite1h": 10,
        "cacheRead": 0.5,
        "maxOutputTokens": 128000
      },
      {
        "model": "claude-sonnet-4",
        "input": 3,
        "output": 15,
        "cacheWrite5m": 3.75,
        "cacheWrite1h": 6,
        "cacheRead": 0.3
      },
      {
        "model": "claude-sonnet-4-5",
        "input": 3,
        "output": 15,
        "cacheWrite5m": 3.75,
        "cacheWrite1h": 6,
        "cacheRead": 0.3,
        "maxOutputTokens": 64000
      },
      {
        "model": "claude-sonnet-4-6",
        "input": 3,
        "output": 15,
        "cacheWrite5m": 3.75,
        "cacheWrite1h": 6,
        "cacheRead": 0.3,
        "maxOutputTokens": 128000
      },
      {
        "model": "claude-sonnet-5-5",
        "input": 2,
        "output": 10,
        "cacheWrite5m": 2.5,
        "cacheWrite1h": 4,
        "cacheRead": 0.1,
        "maxOutputTokens": 128000
      },
      {
        "model": "claude-sonnet-5",
        "input": 2,
        "output": 10,
        "cacheWrite5m": 2.5,
        "cacheWrite1h": 4,
        "cacheRead": 0.2,
        "maxOutputTokens": 128000
      },
      {
        "model": "claude-haiku-4-5",
        "input": 1,
        "output": 5,
        "cacheWrite5m": 1.25,
        "cacheWrite1h": 2,
        "cacheRead": 0.1,
        "maxOutputTokens": 64000
      },
      {
        "model": "claude-haiku-5-5",
        "input": 0.1,
        "output": 0.5,
        "cacheWrite5m": 0.125,
        "cacheWrite1h": 0.2,
        "cacheRead": 0.01,
        "longPrompt": {
          "threshold": 100000,
          "rates": {
            "input": 0.5,
            "output": 2.5,
            "cacheRead": 0.05,
            "cacheWrite5m": 0.625,
            "cacheWrite1h": 1
          }
        },
        "maxOutputTokens": 128000
      },
      {
        "model": "claude-fable-5-2",
        "input": 8,
        "output": 40,
        "cacheWrite5m": 10,
        "cacheWrite1h": 16,
        "cacheRead": 0.2,
        "maxOutputTokens": 128000
      },
      {
        "model": "claude-fable-5-1",
        "input": 10,
        "output": 50,
        "cacheWrite5m": 12.5,
        "cacheWrite1h": 20,
        "cacheRead": 0.25,
        "maxOutputTokens": 128000
      },
      {
        "model": "claude-fable-5",
        "input": 10,
        "output": 50,
        "cacheWrite5m": 12.5,
        "cacheWrite1h": 20,
        "cacheRead": 1,
        "maxOutputTokens": 128000
      },
      {
        "model": "claude-mythos-5-2",
        "input": 8,
        "output": 40,
        "cacheWrite5m": 10,
        "cacheWrite1h": 16,
        "cacheRead": 0.2,
        "maxOutputTokens": 128000
      },
      {
        "model": "claude-mythos-5-1",
        "input": 10,
        "output": 50,
        "cacheWrite5m": 12.5,
        "cacheWrite1h": 20,
        "cacheRead": 0.25,
        "maxOutputTokens": 128000
      },
      {
        "model": "claude-mythos-5",
        "input": 10,
        "output": 50,
        "cacheWrite5m": 12.5,
        "cacheWrite1h": 20,
        "cacheRead": 1,
        "maxOutputTokens": 128000
      },
      {
        "model": "claude-opus-4-1-and-bedrock)",
        "input": 15,
        "output": 75,
        "cacheRead": 1.5,
        "cacheWrite5m": 18.75,
        "cacheWrite1h": 30
      },
      {
        "model": "claude-opus-4-)",
        "input": 15,
        "output": 75,
        "cacheRead": 1.5,
        "cacheWrite5m": 18.75,
        "cacheWrite1h": 30
      },
      {
        "model": "claude-sonnet-4-and-bedrock)",
        "input": 3,
        "output": 15,
        "cacheRead": 0.3,
        "cacheWrite5m": 3.75,
        "cacheWrite1h": 6
      }
    ]
  },
  {
    "id": "openai",
    "label": "OpenAI",
    "source": "https://developers.openai.com/api/docs/pricing",
    "rules": [
      {
        "url": "https://developers.openai.com/api/docs/pricing",
        "type": "html-table",
        "table": "table",
        "columns": {
          "model": 0,
          "input": 1,
          "cacheRead": 2,
          "output": 3
        }
      }
    ],
    "updatedAt": "2026-11-17",
    "models": [
      {
        "model": "gpt-6.1-sol",
        "input": 2,
        "output": 10,
        "cacheRead": 0.1
      },
      {
        "model": "gpt-6.1-terra",
        "input": 1,
        "output": 5,
        "cacheRead": 0.05
      },
      {
        "model": "gpt-6-astra-law",
        "input": 10,
        "output": 50,
        "cacheRead": 1
      },
      {
        "model": "gpt-6-astra",
        "input": 10,
        "output": 50,
        "cacheRead": 1
      },
      {
        "model": "gpt-6-cyber",
        "input": 20,
        "output": 100,
        "cacheRead": 2
      },
      {
        "model": "gpt-6-rosalind",
        "input": 15,
        "output": 75,
        "cacheRead": 1.5
      },
      {
        "model": "gpt-6-luna",
        "input": 0.1,
        "output": 0.5,
        "cacheRead": 0.01
      },
      {
        "model": "chat-latest",
        "input": 5,
        "output": 30,
        "cacheRead": 0.5
      },
      {
        "model": "gpt-5.1-codex",
        "input": 1.25,
        "output": 10
      },
      {
        "model": "gpt-5-pro",
        "input": 15,
        "output": 120
      },
      {
        "model": "gpt-5-codex",
        "input": 1.25,
        "output": 10
      },
      {
        "model": "gpt-5-mini",
        "input": 0.25,
        "output": 2
      },
      {
        "model": "gpt-5-nano",
        "input": 0.05,
        "output": 0.4
      },
      {
        "model": "gpt-4.1-mini",
        "input": 0.4,
        "output": 1.6
      },
      {
        "model": "gpt-4.1-nano",
        "input": 0.1,
        "output": 0.4
      },
      {
        "model": "gpt-4.1",
        "input": 2,
        "output": 8
      },
      {
        "model": "gpt-4o-mini",
        "input": 0.15,
        "output": 0.6
      },
      {
        "model": "gpt-4o",
        "input": 2.5,
        "output": 10
      },
      {
        "model": "gpt-4-turbo",
        "input": 10,
        "output": 30
      },
      {
        "model": "gpt-4",
        "input": 30,
        "output": 60
      },
      {
        "model": "gpt-3.5-turbo",
        "input": 0.5,
        "output": 1.5
      },
      {
        "model": "o1-pro",
        "input": 150,
        "output": 600
      },
      {
        "model": "o1-mini",
        "input": 1.1,
        "output": 4.4
      },
      {
        "model": "o1-preview",
        "input": 15,
        "output": 60
      },
      {
        "model": "o1",
        "input": 15,
        "output": 60
      },
      {
        "model": "o3-pro",
        "input": 20,
        "output": 80
      },
      {
        "model": "o3-mini",
        "input": 1.1,
        "output": 4.4
      },
      {
        "model": "o3",
        "input": 2,
        "output": 8
      },
      {
        "model": "o4-mini",
        "input": 1.1,
        "output": 4.4
      }
    ]
  },
  {
    "id": "gemini",
    "label": "Google Gemini",
    "source": "https://ai.google.dev/gemini-api/docs/pricing",
    "rules": [
      {
        "url": "https://ai.google.dev/gemini-api/docs/pricing",
        "type": "html-table",
        "table": "table",
        "columns": {
          "model": 0,
          "input": 1,
          "output": 2
        }
      }
    ],
    "updatedAt": "2026-11-17",
    "models": [
      {
        "model": "gemini-3.1-pro",
        "input": 2,
        "output": 12,
        "longPrompt": {
          "threshold": 200000,
          "rates": {
            "input": 4,
            "output": 18
          }
        }
      },
      {
        "model": "gemini-3-flash",
        "input": 0.5,
        "output": 3
      },
      {
        "model": "gemini-2.5-pro",
        "input": 1.25,
        "output": 10,
        "longPrompt": {
          "threshold": 200000,
          "rates": {
            "input": 2.5,
            "output": 15
          }
        }
      },
      {
        "model": "gemini-2.5-flash-lite",
        "input": 0.1,
        "output": 0.4
      },
      {
        "model": "gemini-2.5-flash",
        "input": 0.3,
        "output": 2.5
      },
      {
        "model": "gemini-2.0-flash-lite",
        "input": 0.075,
        "output": 0.3
      },
      {
        "model": "gemini-2.0-flash",
        "input": 0.1,
        "output": 0.4
      },
      {
        "model": "gemini-1.5-pro",
        "input": 1.25,
        "output": 5
      },
      {
        "model": "gemini-1.5-flash",
        "input": 0.075,
        "output": 0.3
      }
    ]
  },
  {
    "id": "deepseek",
    "label": "DeepSeek",
    "source": "https://api-docs.deepseek.com/quick_start/pricing",
    "rules": [
      {
        "url": "https://api-docs.deepseek.com/quick_start/pricing",
        "type": "html-table",
        "table": "table",
        "transpose": true,
        "modelRow": "MODEL",
        "rows": {
          "input": "INPUT TOKENS (CACHE MISS)",
          "cacheRead": "INPUT TOKENS (CACHE HIT)",
          "output": "OUTPUT TOKENS",
          "maxOutputTokens": "MAX OUTPUT"
        },
        "variant": "PEAK"
      }
    ],
    "updatedAt": "2026-11-27",
    "models": [
      {
        "model": "deepseek-v4-pro",
        "input": 1.32,
        "output": 3.96,
        "cacheRead": 0.044,
        "maxOutputTokens": 384000
      },
      {
        "model": "deepseek-flash",
        "input": 0.3,
        "output": 1.2,
        "cacheRead": 0.006,
        "maxOutputTokens": 384000
      },
      {
        "model": "deepseek-v4-flash",
        "input": 0.3,
        "output": 1.2,
        "cacheRead": 0.006
      },
      {
        "model": "deepseek-reasoner",
        "input": 0.55,
        "output": 2.19
      },
      {
        "model": "deepseek-r1",
        "input": 0.55,
        "output": 2.19
      },
      {
        "model": "deepseek-chat",
        "input": 0.27,
        "output": 1.1
      },
      {
        "model": "deepseek-coder",
        "input": 0.27,
        "output": 1.1
      },
      {
        "model": "deepseek-v3",
        "input": 0.27,
        "output": 1.1
      }
    ]
  },
  {
    "id": "glm",
    "label": "Z.AI GLM",
    "source": "https://docs.z.ai/guides/overview/pricing",
    "rules": [
      {
        "url": "https://docs.z.ai/guides/overview/pricing",
        "type": "html-table",
        "table": "table",
        "columns": {
          "model": 0,
          "input": 1,
          "cacheRead": 2,
          "output": 4
        }
      }
    ],
    "updatedAt": "2026-11-27",
    "models": [
      {
        "model": "glm-5.3-flashx-legal",
        "input": 0.37,
        "output": 1.25,
        "cacheRead": 0.075
      },
      {
        "model": "glm-5.3-flashx",
        "input": 0.37,
        "output": 1.25,
        "cacheRead": 0.075
      },
      {
        "model": "glm-5.3-flash",
        "input": 0.15,
        "output": 0.5,
        "cacheRead": 0.03
      },
      {
        "model": "glm-5.3",
        "input": 1.4,
        "output": 4.4,
        "cacheRead": 0.26
      },
      {
        "model": "glm-5.2",
        "input": 1.4,
        "output": 4.4,
        "cacheRead": 0.26
      },
      {
        "model": "glm-5.1",
        "input": 1.4,
        "output": 4.4,
        "cacheRead": 0.26
      },
      {
        "model": "glm-5",
        "input": 1,
        "output": 3.2,
        "cacheRead": 0.2
      },
      {
        "model": "glm-4.7-flashx",
        "input": 0.07,
        "output": 0.4,
        "cacheRead": 0.01
      },
      {
        "model": "glm-4.7",
        "input": 0.6,
        "output": 2.2,
        "cacheRead": 0.11
      },
      {
        "model": "glm-4.6v-flashx",
        "input": 0.04,
        "output": 0.4,
        "cacheRead": 0.004
      },
      {
        "model": "glm-4.6v",
        "input": 0.3,
        "output": 0.9,
        "cacheRead": 0.05
      },
      {
        "model": "glm-4.6",
        "input": 0.6,
        "output": 2.2,
        "cacheRead": 0.11
      },
      {
        "model": "glm-4.5-x",
        "input": 2.2,
        "output": 8.9,
        "cacheRead": 0.45
      },
      {
        "model": "glm-4.5-airx",
        "input": 1.1,
        "output": 4.5,
        "cacheRead": 0.22
      },
      {
        "model": "glm-4.5-air",
        "input": 0.2,
        "output": 1.1,
        "cacheRead": 0.03
      },
      {
        "model": "glm-4.5v",
        "input": 0.6,
        "output": 1.8,
        "cacheRead": 0.11
      },
      {
        "model": "glm-4.5",
        "input": 0.6,
        "output": 2.2,
        "cacheRead": 0.11
      },
      {
        "model": "glm-4-32b-0414-128k",
        "input": 0.1,
        "output": 0.1
      },
      {
        "model": "glm-ocr",
        "input": 0.03,
        "output": 0.03
      },
      {
        "model": "glm-4-plus",
        "input": 0.7,
        "output": 0.7
      },
      {
        "model": "glm-4",
        "input": 0.6,
        "output": 0.6
      },
      {
        "model": "glm-5-3",
        "input": 1.4,
        "output": 4.4,
        "cacheRead": 0.26
      },
      {
        "model": "glm-5-3-flash",
        "input": 0.15,
        "output": 0.5,
        "cacheRead": 0.03
      },
      {
        "model": "glm-5-3-flashx",
        "input": 0.37,
        "output": 1.25,
        "cacheRead": 0.075
      }
    ]
  },
  {
    "id": "kimi",
    "label": "Kimi（Moonshot）",
    "source": "https://platform.moonshot.ai/docs/pricing/chat",
    "rules": [
      {
        "url": "https://platform.moonshot.ai/docs/pricing/chat",
        "type": "script-table",
        "columns": {
          "model": 0,
          "input": 1,
          "output": 2,
          "cacheRead": 3,
          "cacheWrite": 4,
          "cacheWrite1h": 5
        }
      }
    ],
    "updatedAt": "2026-11-27",
    "models": [
      {
        "model": "kimi-k2",
        "input": 0.6,
        "output": 2.5
      },
      {
        "model": "kimi-latest",
        "input": 2,
        "output": 8
      },
      {
        "model": "moonshot-v1-128k",
        "input": 1.68,
        "output": 1.68
      },
      {
        "model": "moonshot-v1-32k",
        "input": 0.84,
        "output": 0.84
      },
      {
        "model": "moonshot-v1-8k",
        "input": 0.17,
        "output": 0.17
      },
      {
        "model": "kimi-k3-1-pro",
        "input": 2,
        "output": 10,
        "cacheRead": 0.2,
        "cacheWrite5m": 2,
        "cacheWrite1h": 4
      },
      {
        "model": "kimi-k3-1-pro-highspeed",
        "input": 4,
        "output": 20,
        "cacheRead": 0.2,
        "cacheWrite5m": 4,
        "cacheWrite1h": 8
      },
      {
        "model": "kimi-k3",
        "input": 3,
        "output": 15,
        "cacheRead": 0.3,
        "cacheWrite5m": 3,
        "cacheWrite1h": 6
      },
      {
        "model": "kimi-k2-7-code",
        "input": 0.95,
        "output": 4,
        "cacheRead": 0.19
      },
      {
        "model": "kimi-k2-7-code-highspeed",
        "input": 1.9,
        "output": 8,
        "cacheRead": 0.38
      },
      {
        "model": "kimi-k2-6",
        "input": 0.95,
        "output": 4,
        "cacheRead": 0.16
      }
    ]
  },
  {
    "id": "qwen",
    "label": "Qwen（阿里云）",
    "source": "https://help.aliyun.com/zh/model-studio/models",
    "rules": [
      {
        "url": "https://help.aliyun.com/zh/model-studio/models",
        "type": "html-table",
        "table": "table",
        "columns": {
          "model": 0,
          "input": 1,
          "output": 2
        }
      }
    ],
    "updatedAt": "2026-11-17",
    "models": [
      {
        "model": "qwen3-max",
        "input": 1.2,
        "output": 6
      },
      {
        "model": "qwen3-coder",
        "input": 0.3,
        "output": 1.2
      },
      {
        "model": "qwen-max",
        "input": 1.6,
        "output": 6.4
      },
      {
        "model": "qwen-plus",
        "input": 0.4,
        "output": 1.2
      },
      {
        "model": "qwen-turbo",
        "input": 0.05,
        "output": 0.2
      },
      {
        "model": "qwen-long",
        "input": 0.07,
        "output": 0.28
      }
    ]
  }
];
