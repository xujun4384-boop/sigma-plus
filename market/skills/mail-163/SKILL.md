---
name: mail-163
description: 163 邮箱收发：SMTP 发信，IMAP 读取、搜索、下载附件、标记、删除与文件夹管理。
whenToUse: 用户要查看/搜索/发送 163 邮箱，或处理 163 邮件附件、已读状态、文件夹时使用。
---

# 163 邮箱

通过 **mail-163 MCP server** 操作 163 邮箱。工具名 `mail_163`，配置检查用 `mail_163_status`。

## 配置

1. 网页版 163 邮箱 → 设置 → POP3/SMTP/IMAP → 开启 SMTP 和 IMAP 服务
2. 获取「客户端授权码」（不是登录密码）
3. 在 MCP 设置 → 163 邮箱 → 配置：
   - 163 地址
   - 客户端授权码
   - 默认 `smtp.163.com:465`、`imap.163.com:993`

163 登录后要求 IMAP ID 命令，server 已自动处理，不需要额外配置。

## 操作

| action | 说明 |
| --- | --- |
| `send` | 发信，支持 `to/cc/bcc/subject/body/html/attachments` |
| `list` | 列出文件夹邮件，`folder`（默认 INBOX）、`limit`（≤50）、`offset` |
| `read` | 读单封，需要 `mail_id` |
| `search` | 搜索，`query` 或 `query_filter` |
| `download` | 下载附件，`mail_id` + 可选 `attachment_name`、`save_dir` |
| `delete` | 删除，优先移到回收站 |
| `mark_read` / `mark_unread` | 标记已读/未读 |
| `move` | 移动到 `target_folder` |
| `folders` | 列出文件夹 |

## 搜索

```json
{"action": "search", "query": "UNSEEN"}
{"action": "search", "query": "SUBJECT \"报告\" FROM \"boss@example.com\""}
{"action": "search", "query_filter": {"seen": false, "since": "2026-01-01"}}
```

`query` 和 `query_filter` 只能传一个；暂不支持 `OR`/`NOT`/括号。

## 示例

```json
{"action": "send", "to": "a@example.com", "subject": "会议通知", "body": "明天上午 10 点开会"}
{"action": "list", "limit": 10}
{"action": "read", "mail_id": "1234"}
{"action": "download", "mail_id": "1234", "save_dir": "C:/work/downloads"}
```

## 安全

- 发送、删除、移动前先向用户确认收件人/主题/目标文件夹。
- 只读取用户指定的邮件，不要批量翻阅无关邮件。
- 不要把授权码写进聊天或文件。
- 附件缺失会直接报错，不会静默漏发。
