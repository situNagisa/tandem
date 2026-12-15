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
    "updatedAt": "2026-12-15",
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
        "model": "claude-haiku-4-5",
        "input": 1,
        "output": 5,
        "cacheRead": 0.1,
        "cacheWrite5m": 1.25,
        "cacheWrite1h": 2,
        "maxOutputTokens": 64000,
        "contextWindow": 200000
      },
      {
        "model": "claude-haiku-5-5",
        "tiers": [
          {
            "kind": "prompt",
            "id": "prompt:0",
            "from": 0,
            "to": 100000,
            "rates": {
              "input": 0.1,
              "output": 0.5,
              "cacheRead": 0.01,
              "cacheWrite5m": 0.125,
              "cacheWrite1h": 0.2
            }
          },
          {
            "kind": "prompt",
            "id": "prompt:100000",
            "from": 100000,
            "rates": {
              "input": 0.5,
              "output": 2.5,
              "cacheRead": 0.05,
              "cacheWrite5m": 0.625,
              "cacheWrite1h": 1
            }
          }
        ],
        "maxOutputTokens": 128000,
        "contextWindow": 1000000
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
        "link": "/api/docs/models/(?!(?:compare|gpt-(?:image|realtime|audio|live|transcribe)|gpt-4o-(?:audio|realtime)|gpt-4o-mini-(?:audio|realtime|transcribe|tts)|gpt-4o-transcribe|tts-|whisper-|text-embedding-|text-moderation|omni-moderation|chatgpt-image))([a-z0-9.-]+)\\.md",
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
    "updatedAt": "2026-12-15",
    "models": [
      {
        "model": "gpt-6.3-astra",
        "input": 8,
        "output": 40,
        "cacheRead": 0.4,
        "maxOutputTokens": 128000,
        "contextWindow": 1050000
      },
      {
        "model": "gpt-6.2-sol",
        "input": 2,
        "output": 10,
        "cacheRead": 0.1,
        "maxOutputTokens": 128000,
        "contextWindow": 1050000
      },
      {
        "model": "gpt-6.1-terra",
        "input": 1,
        "output": 5,
        "cacheRead": 0.05,
        "maxOutputTokens": 128000,
        "contextWindow": 1050000
      },
      {
        "model": "gpt-6-luna",
        "input": 0.1,
        "output": 0.5,
        "cacheRead": 0.01,
        "maxOutputTokens": 128000,
        "contextWindow": 1050000
      },
      {
        "model": "gpt-6-cyber",
        "input": 20,
        "output": 100,
        "cacheRead": 2,
        "maxOutputTokens": 128000,
        "contextWindow": 1050000
      },
      {
        "model": "gpt-5.6-cyber",
        "input": 12.5,
        "output": 75,
        "cacheRead": 1.25,
        "maxOutputTokens": 128000,
        "contextWindow": 400000
      },
      {
        "model": "gpt-6.2-astra",
        "input": 8,
        "output": 40,
        "cacheRead": 0.4,
        "maxOutputTokens": 128000,
        "contextWindow": 1050000
      },
      {
        "model": "gpt-6-astra",
        "input": 10,
        "output": 50,
        "cacheRead": 1,
        "maxOutputTokens": 128000,
        "contextWindow": 1050000
      },
      {
        "model": "gpt-6.1-sol",
        "input": 2,
        "output": 10,
        "cacheRead": 0.1,
        "maxOutputTokens": 128000,
        "contextWindow": 1050000
      },
      {
        "model": "gpt-6-sol",
        "input": 2,
        "output": 10,
        "cacheRead": 0.2,
        "maxOutputTokens": 128000,
        "contextWindow": 1050000
      },
      {
        "model": "gpt-5.6-sol",
        "input": 5,
        "output": 30,
        "cacheRead": 0.5,
        "maxOutputTokens": 128000,
        "contextWindow": 1050000
      },
      {
        "model": "gpt-5.6-terra",
        "input": 2,
        "output": 12,
        "cacheRead": 0.2,
        "maxOutputTokens": 128000,
        "contextWindow": 1050000
      },
      {
        "model": "gpt-5.6-luna",
        "input": 0.2,
        "output": 1.2,
        "cacheRead": 0.02,
        "maxOutputTokens": 128000,
        "contextWindow": 1050000
      },
      {
        "model": "gpt-5.5",
        "input": 5,
        "output": 30,
        "cacheRead": 0.5,
        "maxOutputTokens": 128000,
        "contextWindow": 1050000
      },
      {
        "model": "gpt-5.5-pro",
        "input": 30,
        "output": 180,
        "maxOutputTokens": 128000,
        "contextWindow": 1050000
      },
      {
        "model": "gpt-5.4",
        "input": 2.5,
        "output": 15,
        "cacheRead": 0.25,
        "maxOutputTokens": 128000,
        "contextWindow": 1050000
      },
      {
        "model": "gpt-5.4-pro",
        "input": 30,
        "output": 180,
        "maxOutputTokens": 128000,
        "contextWindow": 1050000
      },
      {
        "model": "gpt-5.4-mini",
        "input": 0.75,
        "output": 4.5,
        "cacheRead": 0.075,
        "maxOutputTokens": 128000,
        "contextWindow": 400000
      },
      {
        "model": "gpt-5.2",
        "input": 1.75,
        "output": 14,
        "cacheRead": 0.175,
        "maxOutputTokens": 128000,
        "contextWindow": 400000
      },
      {
        "model": "gpt-5.2-pro",
        "input": 21,
        "output": 168,
        "maxOutputTokens": 128000,
        "contextWindow": 400000
      },
      {
        "model": "chat-latest",
        "input": 5,
        "output": 30,
        "cacheRead": 0.5,
        "maxOutputTokens": 128000,
        "contextWindow": 400000
      },
      {
        "model": "gpt-5.4-nano",
        "input": 0.2,
        "output": 1.25,
        "cacheRead": 0.02,
        "maxOutputTokens": 128000,
        "contextWindow": 400000
      },
      {
        "model": "gpt-5.3-codex",
        "input": 1.75,
        "output": 14,
        "cacheRead": 0.175,
        "maxOutputTokens": 128000,
        "contextWindow": 400000
      },
      {
        "model": "gpt-5.1",
        "input": 1.25,
        "output": 10,
        "cacheRead": 0.125,
        "maxOutputTokens": 128000,
        "contextWindow": 400000
      },
      {
        "model": "gpt-5",
        "input": 1.25,
        "output": 10,
        "cacheRead": 0.125,
        "maxOutputTokens": 128000,
        "contextWindow": 400000
      },
      {
        "model": "gpt-5-mini",
        "input": 0.25,
        "output": 2,
        "cacheRead": 0.025,
        "maxOutputTokens": 128000,
        "contextWindow": 400000
      },
      {
        "model": "gpt-5-nano",
        "input": 0.05,
        "output": 0.4,
        "cacheRead": 0.005,
        "maxOutputTokens": 128000,
        "contextWindow": 400000
      },
      {
        "model": "gpt-5-pro",
        "input": 15,
        "output": 120,
        "maxOutputTokens": 272000,
        "contextWindow": 400000
      },
      {
        "model": "o3-pro",
        "input": 20,
        "output": 80,
        "maxOutputTokens": 100000,
        "contextWindow": 200000
      },
      {
        "model": "o3",
        "input": 2,
        "output": 8,
        "cacheRead": 0.5,
        "maxOutputTokens": 100000,
        "contextWindow": 200000
      },
      {
        "model": "gpt-4.1",
        "input": 2,
        "output": 8,
        "cacheRead": 0.5,
        "maxOutputTokens": 32768,
        "contextWindow": 1047576
      },
      {
        "model": "gpt-4.1-mini",
        "input": 0.4,
        "output": 1.6,
        "cacheRead": 0.1,
        "maxOutputTokens": 32768,
        "contextWindow": 1047576
      },
      {
        "model": "gpt-4o-mini",
        "input": 0.15,
        "output": 0.6,
        "cacheRead": 0.075,
        "maxOutputTokens": 16384,
        "contextWindow": 128000
      },
      {
        "model": "gpt-5.3-chat-latest",
        "input": 1.75,
        "output": 14,
        "cacheRead": 0.175,
        "maxOutputTokens": 16384,
        "contextWindow": 128000
      },
      {
        "model": "gpt-5.2-chat-latest",
        "input": 1.75,
        "output": 14,
        "cacheRead": 0.175,
        "maxOutputTokens": 16384,
        "contextWindow": 128000
      },
      {
        "model": "gpt-5.2-codex",
        "input": 1.75,
        "output": 14,
        "cacheRead": 0.175,
        "maxOutputTokens": 128000,
        "contextWindow": 400000
      },
      {
        "model": "o3-deep-research",
        "input": 10,
        "output": 40,
        "cacheRead": 2.5,
        "maxOutputTokens": 100000,
        "contextWindow": 200000
      },
      {
        "model": "o4-mini-deep-research",
        "input": 2,
        "output": 8,
        "cacheRead": 0.5,
        "maxOutputTokens": 100000,
        "contextWindow": 200000
      },
      {
        "model": "gpt-4.1-nano",
        "input": 0.1,
        "output": 0.4,
        "cacheRead": 0.025,
        "maxOutputTokens": 32768,
        "contextWindow": 1047576
      },
      {
        "model": "o4-mini",
        "input": 1.1,
        "output": 4.4,
        "cacheRead": 0.275,
        "maxOutputTokens": 100000,
        "contextWindow": 200000
      },
      {
        "model": "o1-pro",
        "input": 150,
        "output": 600,
        "maxOutputTokens": 100000,
        "contextWindow": 200000
      },
      {
        "model": "computer-use-preview",
        "input": 3,
        "output": 12,
        "maxOutputTokens": 1024,
        "contextWindow": 8192
      },
      {
        "model": "gpt-4o-mini-search-preview",
        "input": 0.15,
        "output": 0.6,
        "maxOutputTokens": 16384,
        "contextWindow": 128000
      },
      {
        "model": "gpt-4o-search-preview",
        "input": 2.5,
        "output": 10,
        "maxOutputTokens": 16384,
        "contextWindow": 128000
      },
      {
        "model": "gpt-4.5-preview",
        "input": 75,
        "output": 150,
        "cacheRead": 37.5,
        "maxOutputTokens": 16384,
        "contextWindow": 128000
      },
      {
        "model": "o3-mini",
        "input": 1.1,
        "output": 4.4,
        "cacheRead": 0.55,
        "maxOutputTokens": 100000,
        "contextWindow": 200000
      },
      {
        "model": "o1",
        "input": 15,
        "output": 60,
        "cacheRead": 7.5,
        "maxOutputTokens": 100000,
        "contextWindow": 200000
      },
      {
        "model": "o1-mini",
        "input": 1.1,
        "output": 4.4,
        "cacheRead": 0.55,
        "maxOutputTokens": 65536,
        "contextWindow": 128000
      },
      {
        "model": "o1-preview",
        "input": 15,
        "output": 60,
        "cacheRead": 7.5,
        "maxOutputTokens": 32768,
        "contextWindow": 128000
      },
      {
        "model": "gpt-4o",
        "input": 2.5,
        "output": 10,
        "cacheRead": 1.25,
        "maxOutputTokens": 16384,
        "contextWindow": 128000
      },
      {
        "model": "gpt-4-turbo",
        "input": 10,
        "output": 30,
        "maxOutputTokens": 4096,
        "contextWindow": 128000
      },
      {
        "model": "babbage-002",
        "input": 0.4,
        "output": 0.4,
        "maxOutputTokens": 16384
      },
      {
        "model": "chatgpt-4o-latest",
        "input": 5,
        "output": 15,
        "maxOutputTokens": 16384,
        "contextWindow": 128000
      },
      {
        "model": "gpt-5.1-codex",
        "input": 1.25,
        "output": 10,
        "cacheRead": 0.125,
        "maxOutputTokens": 128000,
        "contextWindow": 400000
      },
      {
        "model": "gpt-5.1-codex-max",
        "input": 1.25,
        "output": 10,
        "cacheRead": 0.125,
        "maxOutputTokens": 128000,
        "contextWindow": 400000
      },
      {
        "model": "gpt-5.1-codex-mini",
        "input": 0.25,
        "output": 2,
        "cacheRead": 0.025,
        "maxOutputTokens": 128000,
        "contextWindow": 400000
      },
      {
        "model": "gpt-5-codex",
        "input": 1.25,
        "output": 10,
        "cacheRead": 0.125,
        "maxOutputTokens": 128000,
        "contextWindow": 400000
      },
      {
        "model": "codex-mini-latest",
        "input": 1.5,
        "output": 6,
        "cacheRead": 0.375,
        "maxOutputTokens": 100000,
        "contextWindow": 200000
      },
      {
        "model": "davinci-002",
        "input": 2,
        "output": 2,
        "maxOutputTokens": 16384
      },
      {
        "model": "gpt-3.5-turbo",
        "input": 0.5,
        "output": 1.5,
        "maxOutputTokens": 4096,
        "contextWindow": 16385
      },
      {
        "model": "gpt-4",
        "input": 30,
        "output": 60,
        "maxOutputTokens": 8192,
        "contextWindow": 8192
      },
      {
        "model": "gpt-4-turbo-preview",
        "input": 10,
        "output": 30,
        "maxOutputTokens": 4096,
        "contextWindow": 128000
      },
      {
        "model": "gpt-5.1-chat-latest",
        "input": 1.25,
        "output": 10,
        "cacheRead": 0.125,
        "maxOutputTokens": 16384,
        "contextWindow": 128000
      },
      {
        "model": "gpt-5-chat-latest",
        "input": 1.25,
        "output": 10,
        "cacheRead": 0.125,
        "maxOutputTokens": 16384,
        "contextWindow": 128000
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
    "updatedAt": "2026-12-15",
    "models": [
      {
        "model": "gemini-4-neon",
        "input": 3,
        "output": 15,
        "cacheRead": 0.15,
        "maxOutputTokens": 65536,
        "contextWindow": 1048576
      },
      {
        "model": "gemini-4-hydrogen",
        "input": 1.5,
        "output": 7.5,
        "cacheRead": 0.075,
        "maxOutputTokens": 65536,
        "contextWindow": 1048576
      },
      {
        "model": "gemini-4-carbon",
        "input": 4,
        "output": 20,
        "cacheRead": 0.2,
        "maxOutputTokens": 65536,
        "contextWindow": 1048576
      },
      {
        "model": "gemini-4-argon",
        "input": 4,
        "output": 20,
        "cacheRead": 0.2,
        "maxOutputTokens": 65536,
        "contextWindow": 1048576
      },
      {
        "model": "gemini-3.1-pro-preview",
        "input": 2,
        "output": 12,
        "cacheRead": 0.2,
        "maxOutputTokens": 65536,
        "contextWindow": 1048576
      },
      {
        "model": "gemini-3.8-flash",
        "input": 0.75,
        "output": 3.75,
        "cacheRead": 0.075,
        "maxOutputTokens": 65536,
        "contextWindow": 1048576
      },
      {
        "model": "gemini-3.6-flash",
        "input": 0.75,
        "output": 3.75,
        "cacheRead": 0.075,
        "maxOutputTokens": 65536,
        "contextWindow": 1048576
      },
      {
        "model": "gemini-3.5-flash-lite",
        "input": 0.3,
        "output": 2.5,
        "cacheRead": 0.03,
        "maxOutputTokens": 65536,
        "contextWindow": 1048576
      },
      {
        "model": "gemini-3-flash-preview",
        "input": 0.5,
        "output": 3,
        "cacheRead": 0.05,
        "maxOutputTokens": 65536,
        "contextWindow": 1048576
      },
      {
        "model": "gemini-3.1-flash-lite",
        "input": 0.25,
        "output": 1.5,
        "cacheRead": 0.025,
        "maxOutputTokens": 65536,
        "contextWindow": 1048576
      },
      {
        "model": "gemini-2.5-flash-lite",
        "input": 0.1,
        "output": 0.4,
        "cacheRead": 0.01,
        "maxOutputTokens": 65536,
        "contextWindow": 1048576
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
        "nth": 1,
        "timeTiers": {
          "sentence": "Peak hours are [\\d:]+ - [\\d:]+ and [\\d:]+ - [\\d:]+ (UTC), Monday through Friday",
          "tiers": [
            {
              "id": "time:peak",
              "label": "高峰",
              "variant": "PEAK",
              "windows": "(\\d{2}:\\d{2}) - (\\d{2}:\\d{2})",
              "weekdays": "Monday through Friday"
            },
            {
              "id": "time:offpeak",
              "label": "低谷",
              "variant": "OFF-PEAK",
              "otherwise": true
            }
          ]
        }
      },
      {
        "url": "https://api-docs.deepseek.com/guides/thinking_mode.md",
        "type": "efforts",
        "items": [
          {
            "protocol": "openai",
            "models": [
              "deepseek-*"
            ],
            "field": "reasoning_effort\": \"",
            "levels": "reasoning_effort\": \"([a-z/]+)\"",
            "default": "default effort being `([a-z]+)`"
          },
          {
            "protocol": "anthropic",
            "models": [
              "deepseek-*"
            ],
            "field": "output_config\": [{]\"effort\":",
            "levels": "output_config\": [{]\"effort\": \"([a-z/]+)\"",
            "default": "default effort being `([a-z]+)`"
          }
        ]
      }
    ],
    "updatedAt": "2026-12-15",
    "models": [
      {
        "model": "deepseek-flash",
        "tiers": [
          {
            "kind": "time",
            "id": "time:peak",
            "label": "高峰",
            "timezone": "UTC",
            "windows": [
              {
                "start": "01:00",
                "end": "04:00"
              },
              {
                "start": "06:00",
                "end": "10:00"
              }
            ],
            "weekdays": [
              1,
              2,
              3,
              4,
              5
            ],
            "rates": {
              "input": 0.3,
              "output": 1.2,
              "cacheRead": 0.006
            }
          },
          {
            "kind": "time",
            "id": "time:offpeak",
            "label": "低谷",
            "timezone": "UTC",
            "otherwise": true,
            "rates": {
              "input": 0.15,
              "output": 0.6,
              "cacheRead": 0.003
            }
          }
        ],
        "maxOutputTokens": 384000,
        "contextWindow": 1000000,
        "efforts": {
          "openai": {
            "levels": [
              "low",
              "high",
              "max"
            ],
            "defaultEffort": "high"
          },
          "anthropic": {
            "levels": [
              "low",
              "high",
              "max"
            ],
            "defaultEffort": "high"
          }
        }
      },
      {
        "model": "deepseek-v4-pro",
        "tiers": [
          {
            "kind": "time",
            "id": "time:peak",
            "label": "高峰",
            "timezone": "UTC",
            "windows": [
              {
                "start": "01:00",
                "end": "04:00"
              },
              {
                "start": "06:00",
                "end": "10:00"
              }
            ],
            "weekdays": [
              1,
              2,
              3,
              4,
              5
            ],
            "rates": {
              "input": 1.32,
              "output": 3.96,
              "cacheRead": 0.044
            }
          },
          {
            "kind": "time",
            "id": "time:offpeak",
            "label": "低谷",
            "timezone": "UTC",
            "otherwise": true,
            "rates": {
              "input": 0.66,
              "output": 1.98,
              "cacheRead": 0.022
            }
          }
        ],
        "maxOutputTokens": 384000,
        "contextWindow": 1000000,
        "efforts": {
          "openai": {
            "levels": [
              "low",
              "high",
              "max"
            ],
            "defaultEffort": "high"
          },
          "anthropic": {
            "levels": [
              "low",
              "high",
              "max"
            ],
            "defaultEffort": "high"
          }
        }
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
    "updatedAt": "2026-12-15",
    "models": [
      {
        "model": "glm-5.4",
        "input": 1.4,
        "output": 4.4,
        "cacheRead": 0.26,
        "maxOutputTokens": 128000,
        "contextWindow": 1000000
      },
      {
        "model": "glm-5.3",
        "input": 1.4,
        "output": 4.4,
        "cacheRead": 0.26,
        "maxOutputTokens": 128000,
        "contextWindow": 1000000
      },
      {
        "model": "glm-5.3-flash",
        "input": 0.15,
        "output": 0.5,
        "cacheRead": 0.03,
        "maxOutputTokens": 128000,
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
        "maxOutputTokens": 128000,
        "contextWindow": 1000000
      },
      {
        "model": "glm-5.1",
        "input": 1.4,
        "output": 4.4,
        "cacheRead": 0.26,
        "maxOutputTokens": 128000,
        "contextWindow": 200000
      },
      {
        "model": "glm-5",
        "input": 1,
        "output": 3.2,
        "cacheRead": 0.2,
        "maxOutputTokens": 128000,
        "contextWindow": 200000
      },
      {
        "model": "glm-4.7",
        "input": 0.6,
        "output": 2.2,
        "cacheRead": 0.11,
        "maxOutputTokens": 128000,
        "contextWindow": 200000
      },
      {
        "model": "glm-4.6",
        "input": 0.6,
        "output": 2.2,
        "cacheRead": 0.11,
        "maxOutputTokens": 128000,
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
        "model": "glm-4-32b-0414-128k",
        "input": 0.1,
        "output": 0.1
      },
      {
        "model": "glm-4.7-flash",
        "input": 0,
        "output": 0,
        "cacheRead": 0
      },
      {
        "model": "glm-4.5-flash",
        "input": 0,
        "output": 0,
        "cacheRead": 0
      },
      {
        "model": "glm-4.6v",
        "input": 0.3,
        "output": 0.9,
        "cacheRead": 0.05
      },
      {
        "model": "glm-ocr",
        "input": 0.03,
        "output": 0.03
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
      },
      {
        "model": "glm-4.6v-flash",
        "input": 0,
        "output": 0,
        "cacheRead": 0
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
    "updatedAt": "2026-12-15",
    "models": [
      {
        "model": "kimi-k3.1-pro",
        "input": 2,
        "output": 10,
        "cacheRead": 0.2,
        "cacheWrite5m": 2,
        "cacheWrite1h": 4,
        "maxOutputTokens": 1048576,
        "contextWindow": 1048576
      },
      {
        "model": "kimi-k3.1-pro-highspeed",
        "input": 4,
        "output": 20,
        "cacheRead": 0.2,
        "cacheWrite5m": 4,
        "cacheWrite1h": 8,
        "maxOutputTokens": 1048576,
        "contextWindow": 1048576
      },
      {
        "model": "kimi-k3",
        "input": 3,
        "output": 15,
        "cacheRead": 0.3,
        "cacheWrite5m": 3,
        "cacheWrite1h": 6,
        "maxOutputTokens": 1048576,
        "contextWindow": 1048576
      },
      {
        "model": "kimi-k2.7-code",
        "input": 0.95,
        "output": 4,
        "cacheRead": 0.19,
        "contextWindow": 262144
      },
      {
        "model": "kimi-k2.7-code-highspeed",
        "input": 1.9,
        "output": 8,
        "cacheRead": 0.38,
        "contextWindow": 262144
      },
      {
        "model": "kimi-k2.6",
        "input": 0.95,
        "output": 4,
        "cacheRead": 0.16,
        "contextWindow": 262144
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
    "updatedAt": "2026-12-15",
    "models": [
      {
        "model": "qwen3.7-max",
        "input": 1.65,
        "output": 4.951,
        "cacheRead": 0.33,
        "maxOutputTokens": 131072,
        "contextWindow": 1000000
      },
      {
        "model": "qwen-max",
        "input": 0.345,
        "output": 1.377,
        "cacheRead": 0.072,
        "maxOutputTokens": 8192,
        "contextWindow": 32768
      },
      {
        "model": "qwen3.7-plus",
        "tiers": [
          {
            "kind": "prompt",
            "id": "prompt:0",
            "from": 0,
            "to": 256000,
            "rates": {
              "input": 0.276,
              "output": 1.101,
              "cacheRead": 0.056
            }
          },
          {
            "kind": "prompt",
            "id": "prompt:256000",
            "from": 256000,
            "rates": {
              "input": 0.826,
              "output": 3.301,
              "cacheRead": 0.166
            }
          }
        ],
        "maxOutputTokens": 131072,
        "contextWindow": 1000000
      },
      {
        "model": "qwen3.6-plus",
        "tiers": [
          {
            "kind": "prompt",
            "id": "prompt:0",
            "from": 0,
            "to": 256000,
            "rates": {
              "input": 0.276,
              "output": 1.651
            }
          },
          {
            "kind": "prompt",
            "id": "prompt:256000",
            "from": 256000,
            "rates": {
              "input": 1.101,
              "output": 6.602
            }
          }
        ],
        "maxOutputTokens": 65536,
        "contextWindow": 1000000
      },
      {
        "model": "qwen3.5-plus",
        "tiers": [
          {
            "kind": "prompt",
            "id": "prompt:0",
            "from": 0,
            "to": 128000,
            "rates": {
              "input": 0.115,
              "output": 0.688
            }
          },
          {
            "kind": "prompt",
            "id": "prompt:128000",
            "from": 128000,
            "to": 256000,
            "rates": {
              "input": 0.287,
              "output": 1.72
            }
          },
          {
            "kind": "prompt",
            "id": "prompt:256000",
            "from": 256000,
            "rates": {
              "input": 0.573,
              "output": 3.44
            }
          }
        ],
        "maxOutputTokens": 65536,
        "contextWindow": 1000000
      },
      {
        "model": "qwen-plus",
        "tiers": [
          {
            "kind": "prompt",
            "id": "prompt:0",
            "from": 0,
            "to": 128000,
            "rates": {
              "input": 0.115,
              "output": 0.287,
              "cacheRead": 0.023
            }
          },
          {
            "kind": "prompt",
            "id": "prompt:128000",
            "from": 128000,
            "to": 256000,
            "rates": {
              "input": 0.345,
              "output": 2.868,
              "cacheRead": 0.069
            }
          },
          {
            "kind": "prompt",
            "id": "prompt:256000",
            "from": 256000,
            "rates": {
              "input": 0.689,
              "output": 6.881,
              "cacheRead": 0.138
            }
          }
        ],
        "maxOutputTokens": 32768,
        "contextWindow": 1000000
      },
      {
        "model": "qwen3.8-flash",
        "input": 0.113,
        "output": 0.382,
        "cacheRead": 0.014,
        "maxOutputTokens": 131072,
        "contextWindow": 1000000
      },
      {
        "model": "qwen3.7-flash",
        "tiers": [
          {
            "kind": "prompt",
            "id": "prompt:0",
            "from": 0,
            "to": 32000,
            "rates": {
              "input": 0.028,
              "output": 0.11,
              "cacheRead": 0.006
            }
          },
          {
            "kind": "prompt",
            "id": "prompt:32000",
            "from": 32000,
            "to": 256000,
            "rates": {
              "input": 0.083,
              "output": 0.33,
              "cacheRead": 0.017
            }
          },
          {
            "kind": "prompt",
            "id": "prompt:256000",
            "from": 256000,
            "rates": {
              "input": 0.165,
              "output": 0.66,
              "cacheRead": 0.033
            }
          }
        ],
        "maxOutputTokens": 131072,
        "contextWindow": 1000000
      },
      {
        "model": "qwen3.6-flash",
        "tiers": [
          {
            "kind": "prompt",
            "id": "prompt:0",
            "from": 0,
            "to": 256000,
            "rates": {
              "input": 0.165,
              "output": 0.99
            }
          },
          {
            "kind": "prompt",
            "id": "prompt:256000",
            "from": 256000,
            "rates": {
              "input": 0.66,
              "output": 3.961
            }
          }
        ],
        "maxOutputTokens": 65536,
        "contextWindow": 1000000
      },
      {
        "model": "qwen3.5-flash",
        "tiers": [
          {
            "kind": "prompt",
            "id": "prompt:0",
            "from": 0,
            "to": 128000,
            "rates": {
              "input": 0.029,
              "output": 0.287
            }
          },
          {
            "kind": "prompt",
            "id": "prompt:128000",
            "from": 128000,
            "to": 256000,
            "rates": {
              "input": 0.115,
              "output": 1.147
            }
          },
          {
            "kind": "prompt",
            "id": "prompt:256000",
            "from": 256000,
            "rates": {
              "input": 0.172,
              "output": 1.72
            }
          }
        ],
        "maxOutputTokens": 65536,
        "contextWindow": 1000000
      },
      {
        "model": "qwen-flash",
        "tiers": [
          {
            "kind": "prompt",
            "id": "prompt:0",
            "from": 0,
            "to": 128000,
            "rates": {
              "input": 0.022,
              "output": 0.216,
              "cacheRead": 0.005
            }
          },
          {
            "kind": "prompt",
            "id": "prompt:128000",
            "from": 128000,
            "to": 256000,
            "rates": {
              "input": 0.087,
              "output": 0.861,
              "cacheRead": 0.018
            }
          },
          {
            "kind": "prompt",
            "id": "prompt:256000",
            "from": 256000,
            "rates": {
              "input": 0.173,
              "output": 1.721,
              "cacheRead": 0.035
            }
          }
        ],
        "maxOutputTokens": 32768,
        "contextWindow": 1000000
      },
      {
        "model": "qwen-plus-character",
        "input": 0.115,
        "output": 0.287,
        "cacheRead": 0.023,
        "maxOutputTokens": 32768,
        "contextWindow": 32768
      },
      {
        "model": "qwen3-coder-flash",
        "tiers": [
          {
            "kind": "prompt",
            "id": "prompt:0",
            "from": 0,
            "to": 32000,
            "rates": {
              "input": 0.144,
              "output": 0.574,
              "cacheRead": 0.029
            }
          },
          {
            "kind": "prompt",
            "id": "prompt:32000",
            "from": 32000,
            "to": 128000,
            "rates": {
              "input": 0.216,
              "output": 0.861,
              "cacheRead": 0.044
            }
          },
          {
            "kind": "prompt",
            "id": "prompt:128000",
            "from": 128000,
            "to": 256000,
            "rates": {
              "input": 0.359,
              "output": 1.434,
              "cacheRead": 0.072
            }
          },
          {
            "kind": "prompt",
            "id": "prompt:256000",
            "from": 256000,
            "rates": {
              "input": 0.717,
              "output": 3.584,
              "cacheRead": 0.144
            }
          }
        ],
        "maxOutputTokens": 65536,
        "contextWindow": 1000000
      },
      {
        "model": "qwen-doc-turbo",
        "input": 0.087,
        "output": 0.144,
        "maxOutputTokens": 8192,
        "contextWindow": 262144
      },
      {
        "model": "qwen-deep-research",
        "input": 7.742,
        "output": 23.367,
        "maxOutputTokens": 32768,
        "contextWindow": 1000000
      },
      {
        "model": "qwen4-max",
        "input": 1.413,
        "output": 4.24,
        "maxOutputTokens": 131072,
        "contextWindow": 1000000
      },
      {
        "model": "qwen3.8-max",
        "input": 1.65,
        "output": 4.951
      },
      {
        "model": "qwen-flash-character",
        "input": 0.034,
        "output": 0.203
      },
      {
        "model": "qwen-mt-plus",
        "input": 0.259,
        "output": 0.775
      },
      {
        "model": "qwen-mt-flash",
        "input": 0.101,
        "output": 0.28
      },
      {
        "model": "qwen-mt-lite",
        "input": 0.086,
        "output": 0.229
      },
      {
        "model": "qwen3.8-2.4t-a95b",
        "input": 1.65,
        "output": 4.951
      },
      {
        "model": "qwen3.8-27b",
        "input": 0.424,
        "output": 1.696
      },
      {
        "model": "qwen3.6-27b",
        "input": 0.412564,
        "output": 2.475384
      },
      {
        "model": "qwen3.6-35b-a3b",
        "input": 0.248,
        "output": 1.485
      },
      {
        "model": "qwen3.5-122b-a10b",
        "tiers": [
          {
            "kind": "prompt",
            "id": "prompt:0",
            "from": 0,
            "to": 128000,
            "rates": {
              "input": 0.115,
              "output": 0.917
            }
          },
          {
            "kind": "prompt",
            "id": "prompt:128000",
            "from": 128000,
            "rates": {
              "input": 0.287,
              "output": 2.294
            }
          }
        ]
      },
      {
        "model": "qwen3.5-27b",
        "tiers": [
          {
            "kind": "prompt",
            "id": "prompt:0",
            "from": 0,
            "to": 128000,
            "rates": {
              "input": 0.086,
              "output": 0.688
            }
          },
          {
            "kind": "prompt",
            "id": "prompt:128000",
            "from": 128000,
            "rates": {
              "input": 0.258,
              "output": 2.064
            }
          }
        ]
      },
      {
        "model": "qwen3.5-35b-a3b",
        "tiers": [
          {
            "kind": "prompt",
            "id": "prompt:0",
            "from": 0,
            "to": 128000,
            "rates": {
              "input": 0.057,
              "output": 0.459
            }
          },
          {
            "kind": "prompt",
            "id": "prompt:128000",
            "from": 128000,
            "rates": {
              "input": 0.229,
              "output": 1.835
            }
          }
        ]
      },
      {
        "model": "qwen3.5-397b-a17b",
        "tiers": [
          {
            "kind": "prompt",
            "id": "prompt:0",
            "from": 0,
            "to": 128000,
            "rates": {
              "input": 0.172,
              "output": 1.032
            }
          },
          {
            "kind": "prompt",
            "id": "prompt:128000",
            "from": 128000,
            "rates": {
              "input": 0.43,
              "output": 2.58
            }
          }
        ]
      }
    ]
  },
  {
    "id": "minimax",
    "label": "MiniMax",
    "source": "https://platform.minimax.io/docs/guides/pricing-paygo",
    "rules": [
      {
        "url": "https://platform.minimax.io/docs/guides/pricing-paygo",
        "type": "html-table",
        "table": "table",
        "nth": 1,
        "columns": {
          "model": 0,
          "input": 1,
          "output": 2,
          "cacheRead": 3
        }
      },
      {
        "url": "https://platform.minimax.io/docs/guides/pricing-paygo",
        "type": "html-table",
        "table": "table",
        "nth": 3,
        "columns": {
          "model": 0,
          "input": 1,
          "output": 2,
          "cacheRead": 3
        }
      },
      {
        "url": "https://platform.minimax.io/docs/api-reference/text-anthropic-api",
        "type": "html-table",
        "table": "table",
        "nth": 1,
        "columns": {
          "model": 0,
          "contextWindow": 1
        }
      },
      {
        "url": "https://platform.minimax.io/docs/api-reference/text-anthropic-api.md",
        "type": "efforts",
        "items": [
          {
            "protocol": "anthropic",
            "models": [
              "minimax-m4",
              "minimax-m4-highspeed",
              "minimax-m3.1-flash"
            ],
            "field": "output_config\\.effort",
            "levels": "through `output_config.effort`, from ((?:`[a-z]+`[\\s,]*(?:through|to)?[\\s,]*)+)",
            "default": "all default to `([a-z]+)` when omitted"
          }
        ]
      },
      {
        "url": "https://platform.minimax.io/docs/api-reference/text-openai-api.md",
        "type": "efforts",
        "items": [
          {
            "protocol": "openai",
            "models": [
              "minimax-m4",
              "minimax-m4-highspeed",
              "minimax-m3.1-flash"
            ],
            "field": "reasoning_effort",
            "levels": "with `reasoning_effort`, from ((?:`[a-z]+`[\\s,]*(?:through|to)?[\\s,]*)+)",
            "default": "all default to `([a-z]+)` when omitted"
          }
        ]
      }
    ],
    "updatedAt": "2026-12-15",
    "models": [
      {
        "model": "minimax-m4",
        "input": 0.8,
        "output": 3.1,
        "cacheRead": 0.05,
        "contextWindow": 1000000,
        "efforts": {
          "anthropic": {
            "levels": [
              "low",
              "medium",
              "high",
              "xhigh",
              "max"
            ],
            "defaultEffort": "max"
          },
          "openai": {
            "levels": [
              "low",
              "medium",
              "high",
              "xhigh",
              "max"
            ],
            "defaultEffort": "max"
          }
        }
      },
      {
        "model": "minimax-m4-highspeed",
        "input": 1.6,
        "output": 6.2,
        "cacheRead": 0.1,
        "contextWindow": 1000000,
        "efforts": {
          "anthropic": {
            "levels": [
              "low",
              "medium",
              "high",
              "xhigh",
              "max"
            ],
            "defaultEffort": "max"
          },
          "openai": {
            "levels": [
              "low",
              "medium",
              "high",
              "xhigh",
              "max"
            ],
            "defaultEffort": "max"
          }
        }
      },
      {
        "model": "minimax-m3.1-flash",
        "input": 0.15,
        "output": 0.6,
        "cacheRead": 0.015,
        "contextWindow": 1000000,
        "efforts": {
          "anthropic": {
            "levels": [
              "low",
              "medium",
              "high",
              "xhigh",
              "max"
            ],
            "defaultEffort": "max"
          },
          "openai": {
            "levels": [
              "low",
              "medium",
              "high",
              "xhigh",
              "max"
            ],
            "defaultEffort": "max"
          }
        }
      },
      {
        "model": "minimax-m3",
        "tiers": [
          {
            "kind": "prompt",
            "id": "prompt:0",
            "from": 0,
            "to": 512000,
            "rates": {
              "input": 0.3,
              "output": 1.2,
              "cacheRead": 0.06
            }
          },
          {
            "kind": "prompt",
            "id": "prompt:512000",
            "from": 512000,
            "rates": {
              "input": 0.6,
              "output": 2.4,
              "cacheRead": 0.12
            }
          }
        ],
        "contextWindow": 1000000
      }
    ]
  }
];
