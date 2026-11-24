import type { AnthropicPresetDefinition } from './config.ts'

/** 由 scripts 生成：Sigma model_presets.py + dsh pi-ai 目录，勿手改。 */
export const ANTHROPIC_PRESETS: readonly AnthropicPresetDefinition[] = [
  {
    "id": "minimax",
    "name": "MiniMax",
    "description": "Sigma 内置模型目录（MiniMax）",
    "baseUrl": "https://api.minimax.cn/anthropic",
    "apiKeyEnv": "MINIMAX_API_KEY",
    "models": [
      {
        "id": "MiniMax-M3",
        "name": "MiniMax M3",
        "contextWindow": 1000000,
        "maxOutputTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ],
        "reasoningEfforts": [
          "off",
          "on"
        ],
        "reasoningParams": {
          "off": {
            "thinking": {
              "type": "disabled"
            }
          },
          "on": {
            "thinking": {
              "type": "adaptive"
            }
          }
        }
      },
      {
        "id": "minimax-m3",
        "name": "MiniMax M3 (小写)",
        "contextWindow": 1000000,
        "maxOutputTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ],
        "reasoningEfforts": [
          "off",
          "on"
        ],
        "reasoningParams": {
          "off": {
            "thinking": {
              "type": "disabled"
            }
          },
          "on": {
            "thinking": {
              "type": "adaptive"
            }
          }
        }
      },
      {
        "id": "MiniMax-M3.1",
        "name": "MiniMax M3.1",
        "contextWindow": 1000000,
        "maxOutputTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ],
        "reasoningEfforts": [
          "low",
          "medium",
          "high",
          "xhigh",
          "max"
        ],
        "reasoningParams": {
          "low": {
            "output_config": {
              "effort": "low"
            }
          },
          "medium": {
            "output_config": {
              "effort": "medium"
            }
          },
          "high": {
            "output_config": {
              "effort": "high"
            }
          },
          "xhigh": {
            "output_config": {
              "effort": "xhigh"
            }
          },
          "max": {
            "output_config": {
              "effort": "max"
            }
          }
        }
      },
      {
        "id": "MiniMax-M3.1-Flash",
        "name": "MiniMax M3.1 Flash",
        "contextWindow": 1000000,
        "maxOutputTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ],
        "reasoningEfforts": [
          "low",
          "medium",
          "high",
          "xhigh",
          "max"
        ],
        "reasoningParams": {
          "low": {
            "output_config": {
              "effort": "low"
            }
          },
          "medium": {
            "output_config": {
              "effort": "medium"
            }
          },
          "high": {
            "output_config": {
              "effort": "high"
            }
          },
          "xhigh": {
            "output_config": {
              "effort": "xhigh"
            }
          },
          "max": {
            "output_config": {
              "effort": "max"
            }
          }
        }
      }
    ]
  },
  {
    "id": "anthropic",
    "name": "Anthropic",
    "description": "Sigma 内置模型目录（Anthropic）",
    "baseUrl": "https://api.anthropic.com",
    "apiKeyEnv": "ANTHROPIC_API_KEY",
    "models": [
      {
        "id": "claude-opus-5-5",
        "name": "Claude Opus 5.5",
        "contextWindow": 200000,
        "maxOutputTokens": 64000,
        "inputModalities": [
          "text",
          "image"
        ],
        "reasoningEfforts": [
          "low",
          "on"
        ],
        "reasoningParams": {
          "on": {
            "thinking": {
              "type": "enabled",
              "budget_tokens": 16000
            }
          },
          "low": {
            "thinking": {
              "type": "enabled",
              "budget_tokens": 2048
            }
          }
        }
      },
      {
        "id": "claude-sonnet-5-5",
        "name": "Claude Sonnet 5.5",
        "contextWindow": 200000,
        "maxOutputTokens": 64000,
        "inputModalities": [
          "text",
          "image"
        ],
        "reasoningEfforts": [
          "low",
          "on"
        ],
        "reasoningParams": {
          "on": {
            "thinking": {
              "type": "enabled",
              "budget_tokens": 16000
            }
          },
          "low": {
            "thinking": {
              "type": "enabled",
              "budget_tokens": 2048
            }
          }
        }
      },
      {
        "id": "claude-opus-4-6",
        "name": "Claude Opus 4.6",
        "contextWindow": 200000,
        "maxOutputTokens": 32000,
        "inputModalities": [
          "text",
          "image"
        ],
        "reasoningEfforts": [
          "low",
          "on"
        ],
        "reasoningParams": {
          "on": {
            "thinking": {
              "type": "enabled",
              "budget_tokens": 16000
            }
          },
          "low": {
            "thinking": {
              "type": "enabled",
              "budget_tokens": 2048
            }
          }
        }
      },
      {
        "id": "claude-fable-5",
        "name": "Claude Fable 5",
        "contextWindow": 200000,
        "maxOutputTokens": 32000,
        "inputModalities": [
          "text",
          "image"
        ],
        "reasoningEfforts": [
          "low",
          "on"
        ],
        "reasoningParams": {
          "on": {
            "thinking": {
              "type": "enabled",
              "budget_tokens": 16000
            }
          },
          "low": {
            "thinking": {
              "type": "enabled",
              "budget_tokens": 2048
            }
          }
        }
      }
    ]
  }
]
