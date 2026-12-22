import type { OpenAiPresetDefinition } from './config.ts'

/** 由 scripts 生成：Sigma model_presets.py + dsh pi-ai 目录，勿手改。 */
export const OPENAI_PRESETS: readonly OpenAiPresetDefinition[] = [
  {
    "id": "kimi-code",
    "name": "Kimi Code",
    "description": "Sigma 内置模型目录（Kimi Code）",
    "baseUrl": "https://api.kimi.com/coding",
    "apiKeyEnv": "KIMI_CODE_API_KEY",
    "models": [
      {
        "id": "k3.1-pro",
        "name": "Kimi K3.1 Pro",
        "contextWindow": 1048576,
        "maxOutputTokens": 1048576,
        "inputModalities": [
          "text",
          "image"
        ],
        "reasoningEfforts": [
          "low",
          "high",
          "max"
        ],
        "reasoningParams": {
          "low": {
            "reasoning_effort": "low"
          },
          "high": {
            "reasoning_effort": "high"
          },
          "max": {
            "reasoning_effort": "max"
          }
        },
        "reasoningHistoryField": "reasoning_content",
        "maxTokensField": "max_completion_tokens"
      },
      {
        "id": "k3.1-pro-highspeed",
        "name": "Kimi K3.1 Pro Highspeed",
        "contextWindow": 1048576,
        "maxOutputTokens": 1048576,
        "inputModalities": [
          "text",
          "image"
        ],
        "reasoningEfforts": [
          "low",
          "high",
          "max"
        ],
        "reasoningParams": {
          "low": {
            "reasoning_effort": "low"
          },
          "high": {
            "reasoning_effort": "high"
          },
          "max": {
            "reasoning_effort": "max"
          }
        },
        "reasoningHistoryField": "reasoning_content",
        "maxTokensField": "max_completion_tokens"
      },
      {
        "id": "k3.2-flash",
        "name": "Kimi K3.2 Flash",
        "contextWindow": 1048576,
        "maxOutputTokens": 1048576,
        "inputModalities": [
          "text",
          "image"
        ],
        "reasoningEfforts": [
          "low",
          "high",
          "max"
        ],
        "reasoningParams": {
          "low": {
            "reasoning_effort": "low"
          },
          "high": {
            "reasoning_effort": "high"
          },
          "max": {
            "reasoning_effort": "max"
          }
        },
        "reasoningHistoryField": "reasoning_content",
        "maxTokensField": "max_completion_tokens"
      },
      {
        "id": "kimi-k3.1-pro",
        "name": "Kimi K3.1 Pro (旧 ID)",
        "contextWindow": 1048576,
        "maxOutputTokens": 1048576,
        "inputModalities": [
          "text",
          "image"
        ],
        "reasoningEfforts": [
          "low",
          "high",
          "max"
        ],
        "reasoningParams": {
          "low": {
            "reasoning_effort": "low"
          },
          "high": {
            "reasoning_effort": "high"
          },
          "max": {
            "reasoning_effort": "max"
          }
        },
        "reasoningHistoryField": "reasoning_content",
        "maxTokensField": "max_completion_tokens"
      },
      {
        "id": "k3",
        "name": "Kimi K3",
        "contextWindow": 1048576,
        "maxOutputTokens": 1048576,
        "inputModalities": [
          "text",
          "image"
        ],
        "reasoningEfforts": [
          "off",
          "low",
          "high",
          "max"
        ],
        "reasoningParams": {
          "off": {
            "thinking": {
              "type": "disabled"
            }
          },
          "low": {
            "reasoning_effort": "low"
          },
          "high": {
            "reasoning_effort": "high"
          },
          "max": {
            "reasoning_effort": "max"
          }
        },
        "reasoningHistoryField": "reasoning_content",
        "maxTokensField": "max_completion_tokens"
      },
      {
        "id": "k3-256k",
        "name": "Kimi K3 (256K)",
        "contextWindow": 262144,
        "maxOutputTokens": 1048576,
        "inputModalities": [
          "text",
          "image"
        ],
        "reasoningEfforts": [
          "off",
          "low",
          "high",
          "max"
        ],
        "reasoningParams": {
          "off": {
            "thinking": {
              "type": "disabled"
            }
          },
          "low": {
            "reasoning_effort": "low"
          },
          "high": {
            "reasoning_effort": "high"
          },
          "max": {
            "reasoning_effort": "max"
          }
        },
        "reasoningHistoryField": "reasoning_content",
        "maxTokensField": "max_completion_tokens"
      },
      {
        "id": "kimi-for-coding",
        "name": "Kimi K2.8 Preview",
        "contextWindow": 1048576,
        "maxOutputTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ],
        "reasoningEfforts": [
          "off",
          "low",
          "high",
          "max"
        ],
        "reasoningParams": {
          "off": {
            "thinking": {
              "type": "disabled"
            }
          },
          "low": {
            "reasoning_effort": "low"
          },
          "high": {
            "reasoning_effort": "high"
          },
          "max": {
            "reasoning_effort": "max"
          }
        },
        "reasoningHistoryField": "reasoning_content"
      },
      {
        "id": "kimi-for-coding-highspeed",
        "name": "Kimi K2.7 Code Highspeed",
        "contextWindow": 262144,
        "maxOutputTokens": 32768,
        "inputModalities": [
          "text",
          "image"
        ],
        "reasoningEfforts": [
          "off"
        ],
        "reasoningParams": {
          "off": {
            "thinking": {
              "type": "disabled"
            }
          }
        },
        "reasoningHistoryField": "reasoning_content"
      },
      {
        "id": "kimi-k2.7-code",
        "name": "Kimi K2.7 Code (开放平台 ID)",
        "contextWindow": 262144,
        "maxOutputTokens": 32768,
        "inputModalities": [
          "text",
          "image"
        ],
        "reasoningEfforts": [
          "off"
        ],
        "reasoningParams": {
          "off": {
            "thinking": {
              "type": "disabled"
            }
          }
        },
        "reasoningHistoryField": "reasoning_content"
      },
      {
        "id": "kimi-k2.6",
        "name": "Kimi K2.6",
        "contextWindow": 262144,
        "maxOutputTokens": 32768,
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
              "type": "enabled"
            }
          }
        },
        "reasoningHistoryField": "reasoning_content"
      }
    ]
  },
  {
    "id": "deepseek",
    "name": "DeepSeek",
    "description": "Sigma 内置模型目录（DeepSeek）",
    "baseUrl": "https://api.deepseek.com",
    "apiKeyEnv": "DEEPSEEK_API_KEY",
    "models": [
      {
        "id": "deepseek-flash",
        "name": "DeepSeek V4.1 Flash",
        "contextWindow": 1000000,
        "maxOutputTokens": 393216,
        "inputModalities": [
          "text",
          "image"
        ],
        "reasoningEfforts": [
          "off",
          "low",
          "high",
          "max"
        ],
        "reasoningParams": {
          "off": {
            "reasoning_effort": "none"
          },
          "low": {
            "reasoning_effort": "low"
          },
          "high": {
            "reasoning_effort": "high"
          },
          "max": {
            "reasoning_effort": "max"
          }
        }
      },
      {
        "id": "deepseek-v4-pro",
        "name": "DeepSeek V4 Pro",
        "contextWindow": 1000000,
        "maxOutputTokens": 393216,
        "inputModalities": [
          "text"
        ],
        "reasoningEfforts": [
          "off",
          "low",
          "high",
          "max"
        ],
        "reasoningParams": {
          "off": {
            "reasoning_effort": "none"
          },
          "low": {
            "reasoning_effort": "low"
          },
          "high": {
            "reasoning_effort": "high"
          },
          "max": {
            "reasoning_effort": "max"
          }
        }
      },
      {
        "id": "deepseek-chat",
        "name": "DeepSeek Chat (旧 ID)",
        "contextWindow": 1000000,
        "maxOutputTokens": 393216,
        "inputModalities": [
          "text"
        ],
        "reasoningEfforts": [
          "off",
          "low",
          "high",
          "max"
        ],
        "reasoningParams": {
          "off": {
            "reasoning_effort": "none"
          },
          "low": {
            "reasoning_effort": "low"
          },
          "high": {
            "reasoning_effort": "high"
          },
          "max": {
            "reasoning_effort": "max"
          }
        }
      },
      {
        "id": "deepseek-reasoner",
        "name": "DeepSeek Reasoner (旧 ID)",
        "contextWindow": 1000000,
        "maxOutputTokens": 393216,
        "inputModalities": [
          "text"
        ],
        "reasoningEfforts": [
          "off",
          "low",
          "high",
          "max"
        ],
        "reasoningParams": {
          "off": {
            "reasoning_effort": "none"
          },
          "low": {
            "reasoning_effort": "low"
          },
          "high": {
            "reasoning_effort": "high"
          },
          "max": {
            "reasoning_effort": "max"
          }
        }
      }
    ]
  },
  {
    "id": "ark",
    "name": "火山方舟",
    "description": "Sigma 内置模型目录（火山方舟）",
    "baseUrl": "https://ark.cn-beijing.volces.com/api/v3",
    "apiKeyEnv": "ARK_API_KEY",
    "models": [
      {
        "id": "doubao-seed-2-1-pro-260628",
        "name": "豆包 Seed 2.1 Pro",
        "contextWindow": 256000,
        "maxOutputTokens": 32768,
        "inputModalities": [
          "text",
          "image"
        ],
        "reasoningEfforts": [
          "off",
          "on",
          "auto"
        ],
        "reasoningParams": {
          "off": {
            "thinking": {
              "type": "disabled"
            }
          },
          "on": {
            "thinking": {
              "type": "enabled"
            }
          },
          "auto": {
            "thinking": {
              "type": "auto"
            }
          }
        }
      },
      {
        "id": "doubao-seed-2-1-pro",
        "name": "豆包 Seed 2.1 Pro (别名)",
        "contextWindow": 256000,
        "maxOutputTokens": 32768,
        "inputModalities": [
          "text",
          "image"
        ],
        "reasoningEfforts": [
          "off",
          "on",
          "auto"
        ],
        "reasoningParams": {
          "off": {
            "thinking": {
              "type": "disabled"
            }
          },
          "on": {
            "thinking": {
              "type": "enabled"
            }
          },
          "auto": {
            "thinking": {
              "type": "auto"
            }
          }
        }
      }
    ]
  },
  {
    "id": "openai",
    "name": "OpenAI",
    "description": "dsh 内置目录（pi-ai）",
    "baseUrl": "https://api.openai.com/v1",
    "apiKeyEnv": "OPENAI_API_KEY",
    "models": [
      {
        "id": "gpt-6-luna",
        "name": "GPT-6 Luna",
        "contextWindow": 272000,
        "maxOutputTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ],
        "reasoningEfforts": [
          "off",
          "low",
          "medium",
          "high",
          "xhigh",
          "max"
        ],
        "reasoningParams": {
          "off": {
            "reasoning_effort": "none"
          },
          "low": {
            "reasoning_effort": "low"
          },
          "medium": {
            "reasoning_effort": "medium"
          },
          "high": {
            "reasoning_effort": "high"
          },
          "xhigh": {
            "reasoning_effort": "xhigh"
          },
          "max": {
            "reasoning_effort": "max"
          }
        }
      },
      {
        "id": "gpt-6-sol",
        "name": "GPT-6 Sol",
        "contextWindow": 272000,
        "maxOutputTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ],
        "reasoningEfforts": [
          "off",
          "low",
          "medium",
          "high",
          "xhigh",
          "max"
        ],
        "reasoningParams": {
          "off": {
            "reasoning_effort": "none"
          },
          "low": {
            "reasoning_effort": "low"
          },
          "medium": {
            "reasoning_effort": "medium"
          },
          "high": {
            "reasoning_effort": "high"
          },
          "xhigh": {
            "reasoning_effort": "xhigh"
          },
          "max": {
            "reasoning_effort": "max"
          }
        }
      },
      {
        "id": "gpt-6.1-sol",
        "name": "GPT-6.1 Sol",
        "contextWindow": 272000,
        "maxOutputTokens": 128000,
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
            "reasoning_effort": "low"
          },
          "medium": {
            "reasoning_effort": "medium"
          },
          "high": {
            "reasoning_effort": "high"
          },
          "xhigh": {
            "reasoning_effort": "xhigh"
          },
          "max": {
            "reasoning_effort": "max"
          }
        }
      },
      {
        "id": "gpt-daybreak-blue-latest",
        "name": "Daybreak Blue",
        "contextWindow": 1050000,
        "maxOutputTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ],
        "reasoningEfforts": [
          "off",
          "low",
          "medium",
          "high",
          "xhigh",
          "max"
        ],
        "reasoningParams": {
          "off": {
            "reasoning_effort": "none"
          },
          "low": {
            "reasoning_effort": "low"
          },
          "medium": {
            "reasoning_effort": "medium"
          },
          "high": {
            "reasoning_effort": "high"
          },
          "xhigh": {
            "reasoning_effort": "xhigh"
          },
          "max": {
            "reasoning_effort": "max"
          }
        }
      },
      {
        "id": "gpt-daybreak-red-latest",
        "name": "Daybreak Red",
        "contextWindow": 400000,
        "maxOutputTokens": 128000,
        "inputModalities": [
          "text",
          "image"
        ],
        "reasoningEfforts": [
          "off",
          "low",
          "medium",
          "high",
          "xhigh",
          "max"
        ],
        "reasoningParams": {
          "off": {
            "reasoning_effort": "none"
          },
          "low": {
            "reasoning_effort": "low"
          },
          "medium": {
            "reasoning_effort": "medium"
          },
          "high": {
            "reasoning_effort": "high"
          },
          "xhigh": {
            "reasoning_effort": "xhigh"
          },
          "max": {
            "reasoning_effort": "max"
          }
        }
      },
      {
        "id": "gpt-realtime-2.1",
        "name": "GPT-Realtime-2.1",
        "contextWindow": 128000,
        "maxOutputTokens": 32000,
        "inputModalities": [
          "text",
          "image"
        ],
        "reasoningEfforts": [
          "minimal",
          "low",
          "medium",
          "high",
          "xhigh"
        ],
        "reasoningParams": {
          "minimal": {
            "reasoning_effort": "minimal"
          },
          "low": {
            "reasoning_effort": "low"
          },
          "medium": {
            "reasoning_effort": "medium"
          },
          "high": {
            "reasoning_effort": "high"
          },
          "xhigh": {
            "reasoning_effort": "xhigh"
          }
        }
      },
      {
        "id": "o1",
        "name": "o1",
        "contextWindow": 200000,
        "maxOutputTokens": 100000,
        "inputModalities": [
          "text",
          "image"
        ],
        "reasoningEfforts": [
          "low",
          "medium",
          "high"
        ],
        "reasoningParams": {
          "low": {
            "reasoning_effort": "low"
          },
          "medium": {
            "reasoning_effort": "medium"
          },
          "high": {
            "reasoning_effort": "high"
          }
        }
      },
      {
        "id": "o1-pro",
        "name": "o1-pro",
        "contextWindow": 200000,
        "maxOutputTokens": 100000,
        "inputModalities": [
          "text",
          "image"
        ],
        "reasoningEfforts": [
          "low",
          "medium",
          "high"
        ],
        "reasoningParams": {
          "low": {
            "reasoning_effort": "low"
          },
          "medium": {
            "reasoning_effort": "medium"
          },
          "high": {
            "reasoning_effort": "high"
          }
        }
      },
      {
        "id": "o3",
        "name": "o3",
        "contextWindow": 200000,
        "maxOutputTokens": 100000,
        "inputModalities": [
          "text",
          "image"
        ],
        "reasoningEfforts": [
          "low",
          "medium",
          "high"
        ],
        "reasoningParams": {
          "low": {
            "reasoning_effort": "low"
          },
          "medium": {
            "reasoning_effort": "medium"
          },
          "high": {
            "reasoning_effort": "high"
          }
        }
      },
      {
        "id": "o3-mini",
        "name": "o3-mini",
        "contextWindow": 200000,
        "maxOutputTokens": 100000,
        "inputModalities": [
          "text"
        ],
        "reasoningEfforts": [
          "low",
          "medium",
          "high"
        ],
        "reasoningParams": {
          "low": {
            "reasoning_effort": "low"
          },
          "medium": {
            "reasoning_effort": "medium"
          },
          "high": {
            "reasoning_effort": "high"
          }
        }
      },
      {
        "id": "o3-pro",
        "name": "o3-pro",
        "contextWindow": 200000,
        "maxOutputTokens": 100000,
        "inputModalities": [
          "text",
          "image"
        ],
        "reasoningEfforts": [
          "low",
          "medium",
          "high"
        ],
        "reasoningParams": {
          "low": {
            "reasoning_effort": "low"
          },
          "medium": {
            "reasoning_effort": "medium"
          },
          "high": {
            "reasoning_effort": "high"
          }
        }
      },
      {
        "id": "o4-mini",
        "name": "o4-mini",
        "contextWindow": 200000,
        "maxOutputTokens": 100000,
        "inputModalities": [
          "text",
          "image"
        ],
        "reasoningEfforts": [
          "low",
          "medium",
          "high"
        ],
        "reasoningParams": {
          "low": {
            "reasoning_effort": "low"
          },
          "medium": {
            "reasoning_effort": "medium"
          },
          "high": {
            "reasoning_effort": "high"
          }
        }
      }
    ]
  },
  {
    "id": "zai",
    "name": "智谱 GLM",
    "description": "dsh 内置目录（pi-ai）",
    "baseUrl": "https://api.z.ai/api/coding/paas/v4",
    "apiKeyEnv": "ZAI_API_KEY",
    "models": [
      {
        "id": "glm-4.7",
        "name": "GLM-4.7",
        "contextWindow": 204800,
        "maxOutputTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "glm-5-turbo",
        "name": "GLM-5-Turbo",
        "contextWindow": 200000,
        "maxOutputTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "glm-5.2",
        "name": "GLM-5.2",
        "contextWindow": 1000000,
        "maxOutputTokens": 131072,
        "inputModalities": [
          "text"
        ],
        "reasoningEfforts": [
          "off",
          "high",
          "max"
        ],
        "reasoningParams": {
          "off": {
            "reasoning_effort": "none"
          },
          "high": {
            "reasoning_effort": "high"
          },
          "max": {
            "reasoning_effort": "max"
          }
        }
      },
      {
        "id": "glm-5.2-highspeed",
        "name": "GLM-5.2 Highspeed",
        "contextWindow": 1000000,
        "maxOutputTokens": 131072,
        "inputModalities": [
          "text"
        ],
        "reasoningEfforts": [
          "off",
          "high",
          "max"
        ],
        "reasoningParams": {
          "off": {
            "reasoning_effort": "none"
          },
          "high": {
            "reasoning_effort": "high"
          },
          "max": {
            "reasoning_effort": "max"
          }
        }
      },
      {
        "id": "glm-5.3",
        "name": "GLM-5.3",
        "contextWindow": 1000000,
        "maxOutputTokens": 131072,
        "inputModalities": [
          "text"
        ],
        "reasoningEfforts": [
          "low",
          "high",
          "max"
        ],
        "reasoningParams": {
          "low": {
            "reasoning_effort": "low"
          },
          "high": {
            "reasoning_effort": "high"
          },
          "max": {
            "reasoning_effort": "max"
          }
        }
      },
      {
        "id": "glm-5.3-flash",
        "name": "GLM-5.3-Flash",
        "contextWindow": 1000000,
        "maxOutputTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ],
        "reasoningEfforts": [
          "low",
          "high",
          "max"
        ],
        "reasoningParams": {
          "low": {
            "reasoning_effort": "low"
          },
          "high": {
            "reasoning_effort": "high"
          },
          "max": {
            "reasoning_effort": "max"
          }
        }
      },
      {
        "id": "glm-5.3-highspeed",
        "name": "GLM-5.3 Highspeed",
        "contextWindow": 1000000,
        "maxOutputTokens": 131072,
        "inputModalities": [
          "text"
        ],
        "reasoningEfforts": [
          "low",
          "high",
          "max"
        ],
        "reasoningParams": {
          "low": {
            "reasoning_effort": "low"
          },
          "high": {
            "reasoning_effort": "high"
          },
          "max": {
            "reasoning_effort": "max"
          }
        }
      }
    ]
  },
  {
    "id": "xiaomi",
    "name": "小米 MiMo",
    "description": "dsh 内置目录（pi-ai）",
    "baseUrl": "https://api.xiaomimimo.com/v1",
    "apiKeyEnv": "XIAOMI_API_KEY",
    "models": [
      {
        "id": "mimo-v2.5",
        "name": "MiMo-V2.5",
        "contextWindow": 1048576,
        "maxOutputTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ],
        "reasoningEfforts": [
          "off",
          "high"
        ],
        "reasoningParams": {
          "off": {
            "reasoning_effort": "off"
          },
          "high": {
            "reasoning_effort": "high"
          }
        }
      },
      {
        "id": "mimo-v2.5-pro",
        "name": "MiMo-V2.5-Pro",
        "contextWindow": 1048576,
        "maxOutputTokens": 131072,
        "inputModalities": [
          "text"
        ],
        "reasoningEfforts": [
          "off",
          "high"
        ],
        "reasoningParams": {
          "off": {
            "reasoning_effort": "off"
          },
          "high": {
            "reasoning_effort": "high"
          }
        }
      },
      {
        "id": "mimo-v2.5-pro-ultraspeed",
        "name": "MiMo-V2.5-Pro-UltraSpeed",
        "contextWindow": 1048576,
        "maxOutputTokens": 131072,
        "inputModalities": [
          "text"
        ],
        "reasoningEfforts": [
          "off",
          "high"
        ],
        "reasoningParams": {
          "off": {
            "reasoning_effort": "off"
          },
          "high": {
            "reasoning_effort": "high"
          }
        }
      },
      {
        "id": "mimo-v2.6-flash",
        "name": "MiMo-V2.6-Flash",
        "contextWindow": 1048576,
        "maxOutputTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ],
        "reasoningEfforts": [
          "off",
          "high"
        ],
        "reasoningParams": {
          "off": {
            "reasoning_effort": "off"
          },
          "high": {
            "reasoning_effort": "high"
          }
        }
      },
      {
        "id": "mimo-v2.6-pro",
        "name": "MiMo-V2.6-Pro",
        "contextWindow": 1048576,
        "maxOutputTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ],
        "reasoningEfforts": [
          "off",
          "high"
        ],
        "reasoningParams": {
          "off": {
            "reasoning_effort": "off"
          },
          "high": {
            "reasoning_effort": "high"
          }
        }
      },
      {
        "id": "mimo-v2.6-pro-ultraspeed",
        "name": "MiMo-V2.6-Pro-UltraSpeed",
        "contextWindow": 1048576,
        "maxOutputTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ],
        "reasoningEfforts": [
          "off",
          "high"
        ],
        "reasoningParams": {
          "off": {
            "reasoning_effort": "off"
          },
          "high": {
            "reasoning_effort": "high"
          }
        }
      }
    ]
  },
  {
    "id": "qwen-token-plan-cn",
    "name": "通义千问",
    "description": "dsh 内置目录（pi-ai）",
    "baseUrl": "https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1",
    "apiKeyEnv": "API_KEY",
    "models": [
      {
        "id": "kimi-k2.7-code",
        "name": "Kimi K2.7 Code",
        "contextWindow": 262144,
        "maxOutputTokens": 262144,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "MiniMax-M2.5",
        "name": "MiniMax-M2.5",
        "contextWindow": 196608,
        "maxOutputTokens": 32768,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "qwen3.6-flash",
        "name": "Qwen3.6 Flash",
        "contextWindow": 1000000,
        "maxOutputTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "qwen3.6-plus",
        "name": "Qwen3.6 Plus",
        "contextWindow": 1000000,
        "maxOutputTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "qwen3.7-max",
        "name": "Qwen3.7 Max",
        "contextWindow": 1000000,
        "maxOutputTokens": 131072,
        "inputModalities": [
          "text"
        ]
      },
      {
        "id": "qwen3.7-plus",
        "name": "Qwen3.7 Plus",
        "contextWindow": 1000000,
        "maxOutputTokens": 65536,
        "inputModalities": [
          "text",
          "image"
        ]
      },
      {
        "id": "qwen3.8-flash",
        "name": "Qwen3.8 Flash",
        "contextWindow": 1000000,
        "maxOutputTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ],
        "reasoningEfforts": [
          "low",
          "medium",
          "xhigh"
        ],
        "reasoningParams": {
          "low": {
            "reasoning_effort": "low"
          },
          "medium": {
            "reasoning_effort": "medium"
          },
          "xhigh": {
            "reasoning_effort": "xhigh"
          }
        }
      },
      {
        "id": "qwen3.8-max",
        "name": "Qwen3.8 Max",
        "contextWindow": 1000000,
        "maxOutputTokens": 131072,
        "inputModalities": [
          "text",
          "image"
        ],
        "reasoningEfforts": [
          "low",
          "medium",
          "xhigh"
        ],
        "reasoningParams": {
          "low": {
            "reasoning_effort": "low"
          },
          "medium": {
            "reasoning_effort": "medium"
          },
          "xhigh": {
            "reasoning_effort": "xhigh"
          }
        }
      }
    ]
  }
]
