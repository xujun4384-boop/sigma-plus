---
name: client-memory
description: 读取本机 client_memory 记忆目录里的用户画像、经历、偏好、关系、目标与表达习惯，用于个性化回答。
whenToUse: 需要了解用户本人（背景、经历、偏好、人物关系、目标、沟通雷区），或回答需要贴合用户个人情况时使用。
---

# 客户记忆

本机 `client_memory` 目录保存了用户本人的结构化记忆，由 **client-memory MCP server** 以只读方式提供，工具前缀 `client_memory_`。

## 使用流程

1. 先调用 `client_memory_overview`，看有哪些记忆文件和章节。
2. 只读取与当前任务相关的那一个文件或章节（`client_memory_read` 传 `heading`），不要一次性读完所有记忆。
3. 需要在长文中定位具体事实时用 `client_memory_grep`，再按命中位置读取。
4. 回答时只使用与当前问题相关的事实；不要主动罗列无关隐私，也不要说“根据你的记忆库”之类的话。
5. 记忆里没有的信息就如实说不知道或去问，不要补写、推测或编造。
6. 记忆属于个人隐私：不要把它当作可公开引用的资料，也不要在与任务无关的对话里读取。

## 工具

| 工具 | 用途 |
| --- | --- |
| `client_memory_overview` | 列出记忆文件、标题、大小、更新时间和章节 |
| `client_memory_read` | 读取文件；`heading` 只读某一节，`offset`/`limit` 分页 |
| `client_memory_grep` | 正则搜索记忆文本，返回 文件:行号 |

## 目录配置

记忆目录由 MCP server 的环境变量 `CLIENT_MEMORY_DIR` 指定，可以指向记忆目录本身，也可以指向它的上级应用目录（会自动使用其中的 `memory/`）。目录不存在时工具会返回明确提示，先在 MCP 设置里改路径。
