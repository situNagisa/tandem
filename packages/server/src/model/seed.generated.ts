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
        "until": "## Using the Models API",
        "type": "markdown-table",
        "header": "Capabilities: Context window",
        "columns": {
          "model": 0,
          "contextWindow": 1,
          "maxOutputTokens": 2
        }
      }
    ],
    "updatedAt": "2026-11-28",
    "models": [
      {
        "model": "claude-fable-5-2",
        "input": 8,
        "output": 40,
        "cacheRead": 0.2,
        "cacheWrite5m": 10,
        "cacheWrite1h": 16,
        "maxOutputTokens": 128000,
        "contextWindow": 1000000
      },
      {
        "model": "claude-mythos-5-2",
        "input": 8,
        "output": 40,
        "cacheRead": 0.2,
        "cacheWrite5m": 10,
        "cacheWrite1h": 16,
        "maxOutputTokens": 128000,
        "contextWindow": 1000000
      },
      {
        "model": "claude-fable-5-1",
        "input": 10,
        "output": 50,
        "cacheRead": 0.25,
        "cacheWrite5m": 12.5,
        "cacheWrite1h": 20,
        "maxOutputTokens": 128000,
        "contextWindow": 1000000
      },
      {
        "model": "claude-mythos-5-1",
        "input": 10,
        "output": 50,
        "cacheRead": 0.25,
        "cacheWrite5m": 12.5,
        "cacheWrite1h": 20,
        "maxOutputTokens": 128000,
        "contextWindow": 1000000
      },
      {
        "model": "claude-fable-5",
        "input": 10,
        "output": 50,
        "cacheRead": 1,
        "cacheWrite5m": 12.5,
        "cacheWrite1h": 20,
        "maxOutputTokens": 128000,
        "contextWindow": 1000000
      },
      {
        "model": "claude-mythos-5",
        "input": 10,
        "output": 50,
        "cacheRead": 1,
        "cacheWrite5m": 12.5,
        "cacheWrite1h": 20,
        "maxOutputTokens": 128000,
        "contextWindow": 1000000
      },
      {
        "model": "claude-opus-5-5",
        "input": 4,
        "output": 20,
        "cacheRead": 0.2,
        "cacheWrite5m": 5,
        "cacheWrite1h": 8,
        "maxOutputTokens": 128000,
        "contextWindow": 1000000
      },
      {
        "model": "claude-opus-5",
        "input": 5,
        "output": 25,
        "cacheRead": 0.5,
        "cacheWrite5m": 6.25,
        "cacheWrite1h": 10,
        "maxOutputTokens": 128000,
        "contextWindow": 1000000
      },
      {
        "model": "claude-opus-4-8",
        "input": 5,
        "output": 25,
        "cacheRead": 0.5,
        "cacheWrite5m": 6.25,
        "cacheWrite1h": 10,
        "maxOutputTokens": 128000,
        "contextWindow": 1000000
      },
      {
        "model": "claude-opus-4-7",
        "input": 5,
        "output": 25,
        "cacheRead": 0.5,
        "cacheWrite5m": 6.25,
        "cacheWrite1h": 10,
        "maxOutputTokens": 128000,
        "contextWindow": 1000000
      },
      {
        "model": "claude-opus-4-6",
        "input": 5,
        "output": 25,
        "cacheRead": 0.5,
        "cacheWrite5m": 6.25,
        "cacheWrite1h": 10,
        "maxOutputTokens": 128000,
        "contextWindow": 1000000
      },
      {
        "model": "claude-opus-4-5",
        "input": 5,
        "output": 25,
        "cacheRead": 0.5,
        "cacheWrite5m": 6.25,
        "cacheWrite1h": 10,
        "maxOutputTokens": 64000,
        "contextWindow": 200000
      },
      {
        "model": "claude-opus-4-1",
        "input": 15,
        "output": 75,
        "cacheRead": 1.5,
        "cacheWrite5m": 18.75,
        "cacheWrite1h": 30,
        "maxOutputTokens": 32000,
        "contextWindow": 200000
      },
      {
        "model": "claude-opus-4",
        "input": 15,
        "output": 75,
        "cacheRead": 1.5,
        "cacheWrite5m": 18.75,
        "cacheWrite1h": 30,
        "maxOutputTokens": 32000,
        "contextWindow": 200000
      },
      {
        "model": "claude-sonnet-5-5",
        "input": 2,
        "output": 10,
        "cacheRead": 0.1,
        "cacheWrite5m": 2.5,
        "cacheWrite1h": 4,
        "maxOutputTokens": 128000,
        "contextWindow": 1000000
      },
      {
        "model": "claude-sonnet-5",
        "input": 2,
        "output": 10,
        "cacheRead": 0.2,
        "cacheWrite5m": 2.5,
        "cacheWrite1h": 4,
        "maxOutputTokens": 128000,
        "contextWindow": 1000000
      },
      {
        "model": "claude-sonnet-4-6",
        "input": 3,
        "output": 15,
        "cacheRead": 0.3,
        "cacheWrite5m": 3.75,
        "cacheWrite1h": 6,
        "maxOutputTokens": 128000,
        "contextWindow": 1000000
      },
      {
        "model": "claude-sonnet-4-5",
        "input": 3,
        "output": 15,
        "cacheRead": 0.3,
        "cacheWrite5m": 3.75,
        "cacheWrite1h": 6,
        "maxOutputTokens": 64000,
        "contextWindow": 200000
      },
      {
        "model": "claude-sonnet-4",
        "input": 3,
        "output": 15,
        "cacheRead": 0.3,
        "cacheWrite5m": 3.75,
        "cacheWrite1h": 6,
        "maxOutputTokens": 64000,
        "contextWindow": 200000
      },
      {
        "model": "claude-haiku-5-5",
        "input": 0.1,
        "output": 0.5,
        "cacheRead": 0.01,
        "cacheWrite5m": 0.125,
        "cacheWrite1h": 0.2,
        "maxOutputTokens": 128000,
        "contextWindow": 1000000,
        "longPrompt": {
          "threshold": 100000,
          "rates": {
            "input": 0.5,
            "output": 2.5,
            "cacheRead": 0.05,
            "cacheWrite5m": 0.625,
            "cacheWrite1h": 1
          }
        }
      },
      {
        "model": "claude-haiku-4-5",
        "input": 1,
        "output": 5,
        "cacheRead": 0.1,
        "cacheWrite5m": 1.25,
        "cacheWrite1h": 2,
        "maxOutputTokens": 64000,
        "contextWindow": 200000
      }
    ]
  },
  {
    "id": "openai",
    "label": "OpenAI",
    "source": "https://developers.openai.com/api/docs/pricing",
    "rules": [
      {
        "url": "https://developers.openai.com/api/docs/models/all.md",
        "type": "pages",
        "link": "/api/docs/models/(?!(?:gpt-(?:image|realtime|audio|live|transcribe)|gpt-4o-(?:audio|realtime)|gpt-4o-mini-(?:audio|realtime|transcribe|tts)|gpt-4o-transcribe|tts-|whisper-|text-embedding-|text-moderation|omni-moderation|chatgpt-image))([a-z0-9.-]+)\\.md",
        "model": "link",
        "fields": {
          "input": "Input",
          "output": "Output",
          "cacheRead": "Cached input",
          "contextWindow": "context window",
          "maxOutputTokens": "max output tokens"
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
    "source": "https://aistudio.google.com/docs/pricing",
    "rules": [
      {
        "url": "https://aistudio.google.com/llms.txt",
        "type": "pages",
        "link": "https://aistudio\\.google\\.com/docs/models/(gemini-4-(?:neon|hydrogen|carbon|argon))\\.md",
        "model": "link",
        "fields": {
          "contextWindow": "Context window",
          "maxOutputTokens": "Max output"
        }
      },
      {
        "url": "https://aistudio.google.com/llms.txt",
        "type": "pages",
        "link": "https://aistudio\\.google\\.com/docs/models/(gemini-(?:2|3)(?:\\.\\d+)?-(?:pro|flash)(?:-lite)?(?:-preview)?(?:-\\d{2}-\\d{4})?)\\.md",
        "model": "link",
        "fields": {
          "contextWindow": "Input token limit",
          "maxOutputTokens": "Output token limit"
        }
      },
      {
        "url": "https://aistudio.google.com/docs/pricing",
        "type": "pages",
        "sections": true,
        "link": "(gemini-4-(?:neon|hydrogen|carbon|argon)|gemini-(?:2|3)(?:\\.\\d+)?-(?:pro|flash)(?:-lite)?(?:-preview)?(?:-\\d{2}-\\d{4})?)",
        "model": "link",
        "fields": {
          "input": "Input price",
          "output": "Output price",
          "cacheRead": "Context caching price"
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
          "maxOutputTokens": "MAX OUTPUT",
          "contextWindow": "CONTEXT LENGTH"
        },
        "variant": "PEAK",
        "nth": 1
      }
    ],
    "updatedAt": "2026-11-28",
    "models": [
      {
        "model": "deepseek-flash",
        "input": 0.3,
        "output": 1.2,
        "cacheRead": 0.006,
        "maxOutputTokens": 384000,
        "contextWindow": 1000000
      },
      {
        "model": "deepseek-v4-pro",
        "input": 1.32,
        "output": 3.96,
        "cacheRead": 0.044,
        "maxOutputTokens": 384000,
        "contextWindow": 1000000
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
        },
        "nth": 1
      },
      {
        "url": "https://docs.z.ai/guides/overview/pricing",
        "type": "html-table",
        "table": "table",
        "columns": {
          "model": 0,
          "input": 1,
          "cacheRead": 2,
          "output": 4
        },
        "nth": 2
      },
      {
        "url": "https://docs.z.ai/guides/overview/pricing",
        "type": "html-table",
        "table": "table",
        "columns": {
          "model": 0,
          "input": 1,
          "cacheRead": 2,
          "output": 4
        },
        "nth": 6
      },
      {
        "url": "https://docs.z.ai/guides/overview/pricing",
        "type": "html-table",
        "table": "table",
        "columns": {
          "model": 0,
          "input": 1,
          "cacheRead": 2,
          "output": 4
        },
        "nth": 7
      },
      {
        "url": "https://docs.z.ai/guides/overview/overview",
        "type": "html-table",
        "table": "table",
        "columns": {
          "model": 0,
          "contextWindow": 3
        },
        "nth": 1
      },
      {
        "url": "https://docs.z.ai/guides/overview/overview",
        "type": "html-table",
        "table": "table",
        "columns": {
          "model": 0,
          "contextWindow": 3
        },
        "nth": 2
      },
      {
        "url": "https://docs.z.ai/guides/overview/overview.md",
        "type": "pages",
        "link": "https://docs\\.z\\.ai/guides/(?:llm|vlm)/(glm-(?:5\\.4|5\\.3-flash|5\\.2|5\\.1|5|4\\.7|4\\.6))(?=[.\\s)#])",
        "model": "link",
        "fields": {
          "contextWindow": "Context Length",
          "maxOutputTokens": "Maximum Output Tokens"
        }
      },
      {
        "url": "https://docs.z.ai/guides/llm/glm-5.3.md",
        "type": "text",
        "items": [
          {
            "field": "contextWindow",
            "pattern": "(1M)-token context window",
            "models": "glm-5.3"
          },
          {
            "field": "maxOutputTokens",
            "pattern": "maximum output length of ([\\d.,]+\\s*[KM]?) tokens",
            "models": "glm-5.3"
          }
        ]
      }
    ],
    "updatedAt": "2026-11-28",
    "models": [
      {
        "model": "glm-5.3",
        "input": 1.4,
        "output": 4.4,
        "cacheRead": 0.26,
        "contextWindow": 1000000
      },
      {
        "model": "glm-5.3-flash",
        "input": 0.15,
        "output": 0.5,
        "cacheRead": 0.03,
        "contextWindow": 1000000
      },
      {
        "model": "glm-5.3-flashx",
        "input": 0.37,
        "output": 1.25,
        "cacheRead": 0.075,
        "contextWindow": 1000000
      },
      {
        "model": "glm-5.3-flashx-legal",
        "input": 0.37,
        "output": 1.25,
        "cacheRead": 0.075,
        "contextWindow": 1000000
      },
      {
        "model": "glm-5.2",
        "input": 1.4,
        "output": 4.4,
        "cacheRead": 0.26,
        "contextWindow": 1000000
      },
      {
        "model": "glm-5.1",
        "input": 1.4,
        "output": 4.4,
        "cacheRead": 0.26,
        "contextWindow": 200000
      },
      {
        "model": "glm-5",
        "input": 1,
        "output": 3.2,
        "cacheRead": 0.2,
        "contextWindow": 200000
      },
      {
        "model": "glm-4.7",
        "input": 0.6,
        "output": 2.2,
        "cacheRead": 0.11,
        "contextWindow": 200000
      },
      {
        "model": "glm-4.6",
        "input": 0.6,
        "output": 2.2,
        "cacheRead": 0.11,
        "contextWindow": 200000
      },
      {
        "model": "glm-4.7-flashx",
        "input": 0.07,
        "output": 0.4,
        "cacheRead": 0.01
      },
      {
        "model": "glm-4.5",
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
        "model": "glm-4.5-air",
        "input": 0.2,
        "output": 1.1,
        "cacheRead": 0.03
      },
      {
        "model": "glm-4.5-airx",
        "input": 1.1,
        "output": 4.5,
        "cacheRead": 0.22
      },
      {
        "model": "glm-4.6v",
        "input": 0.3,
        "output": 0.9,
        "cacheRead": 0.05
      },
      {
        "model": "glm-4.6v-flashx",
        "input": 0.04,
        "output": 0.4,
        "cacheRead": 0.004
      },
      {
        "model": "glm-4.5v",
        "input": 0.6,
        "output": 1.8,
        "cacheRead": 0.11
      }
    ]
  },
  {
    "id": "kimi",
    "label": "Kimi（Moonshot）",
    "source": "https://platform.kimi.ai/docs/pricing/chat",
    "rules": [
      {
        "url": "https://platform.kimi.ai/docs/pricing/chat",
        "type": "script-table",
        "columns": {
          "model": 0,
          "input": 1,
          "output": 2,
          "cacheRead": 3,
          "cacheWrite": 4,
          "cacheWrite1h": 5
        }
      },
      {
        "url": "https://platform.kimi.ai/docs/pricing/chat.md",
        "type": "text",
        "items": [
          {
            "field": "contextWindow",
            "pattern": "All K3 series models support a ([\\d,]+)-token context window",
            "models": "kimi-k3*"
          },
          {
            "field": "contextWindow",
            "pattern": "All K2 series models support a ([\\d,]+)-token context window",
            "models": "kimi-k2*"
          }
        ]
      },
      {
        "url": "https://platform.kimi.ai/docs/api/chat.md",
        "type": "text",
        "items": [
          {
            "field": "maxOutputTokens",
            "pattern": "for Kimi K3-series models\\s+\\([^)]*\\)\\s+it defaults to\\s+\\d+\\s+and can be set up to\\s+(\\d+)",
            "models": "kimi-k3*"
          }
        ]
      }
    ],
    "updatedAt": "2026-11-28",
    "models": [
      {
        "model": "kimi-k3.1-pro",
        "input": 2,
        "output": 10,
        "cacheRead": 0.2,
        "cacheWrite5m": 2,
        "cacheWrite1h": 4
      },
      {
        "model": "kimi-k3.1-pro-highspeed",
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
        "model": "kimi-k2.7-code",
        "input": 0.95,
        "output": 4,
        "cacheRead": 0.19
      },
      {
        "model": "kimi-k2.7-code-highspeed",
        "input": 1.9,
        "output": 8,
        "cacheRead": 0.38
      },
      {
        "model": "kimi-k2.6",
        "input": 0.95,
        "output": 4,
        "cacheRead": 0.16
      }
    ]
  },
  {
    "id": "qwen",
    "label": "Qwen（阿里云）",
    "source": "https://www.alibabacloud.com/help/en/model-studio/models",
    "rules": [
      {
        "url": "https://www.alibabacloud.com/help/en/model-studio/llms.txt",
        "type": "pages",
        "link": "(?:qwen3\\-8\\-max|qwen3\\-7\\-max|qwen\\-max|qwen3\\-7\\-plus|qwen3\\-6\\-plus|qwen3\\-5\\-plus|qwen\\-plus|qwen3\\-8\\-flash|qwen3\\-7\\-flash|qwen3\\-6\\-flash|qwen3\\-5\\-flash|qwen\\-flash|qwen\\-plus\\-character|qwen\\-plus\\-character\\-ja|qwen\\-flash\\-character|qwen\\-long|qwen3\\-coder\\-flash|qwen\\-mt\\-plus|qwen\\-mt\\-flash|qwen\\-mt\\-lite|qwen\\-doc\\-turbo|model\\-qwen\\-deep\\-research|qwen3\\-8\\-2\\-4t\\-a95b|qwen3\\-8\\-27b|qwen3\\-6\\-27b|qwen3\\-6\\-35b\\-a3b|qwen3\\-5\\-122b\\-a10b|qwen3\\-5\\-27b|qwen3\\-5\\-35b\\-a3b|qwen3\\-5\\-397b\\-a17b)\\.md",
        "model": "title",
        "fields": {
          "contextWindow": "Context Window",
          "maxOutputTokens": "Max Output Length"
        }
      },
      {
        "url": "https://www.alibabacloud.com/help/en/model-studio/llms.txt",
        "type": "pages",
        "link": "qwen4-max\\.md",
        "model": "title",
        "fields": {
          "contextWindow": "Context Length",
          "maxOutputTokens": "Maximum Output"
        }
      },
      {
        "url": "https://www.alibabacloud.com/help/en/model-studio/llms.txt",
        "type": "pages",
        "link": "(?:qwen3\\-8\\-max|qwen3\\-7\\-max|qwen\\-max|qwen3\\-7\\-plus|qwen3\\-6\\-plus|qwen3\\-5\\-plus|qwen\\-plus|qwen3\\-8\\-flash|qwen3\\-7\\-flash|qwen3\\-6\\-flash|qwen3\\-5\\-flash|qwen\\-flash|qwen\\-plus\\-character|qwen\\-plus\\-character\\-ja|qwen\\-flash\\-character|qwen\\-long|qwen3\\-coder\\-flash|qwen\\-mt\\-plus|qwen\\-mt\\-flash|qwen\\-mt\\-lite|qwen\\-doc\\-turbo|model\\-qwen\\-deep\\-research|qwen3\\-8\\-2\\-4t\\-a95b|qwen3\\-8\\-27b|qwen3\\-6\\-27b|qwen3\\-6\\-35b\\-a3b|qwen3\\-5\\-122b\\-a10b|qwen3\\-5\\-27b|qwen3\\-5\\-35b\\-a3b|qwen3\\-5\\-397b\\-a17b)\\.md",
        "model": "title",
        "after": "China (Beijing)",
        "fields": {
          "input": "Input",
          "output": "Output",
          "cacheRead": "Input(Implicit Cache)"
        }
      },
      {
        "url": "https://www.alibabacloud.com/help/en/model-studio/qwen4-max.md",
        "type": "html-table",
        "table": "table",
        "nth": 10,
        "columns": {
          "model": 0,
          "input": 3,
          "output": 4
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
