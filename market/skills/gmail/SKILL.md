---
name: gmail
description: Gmail 邮箱收发：SMTP 发信，IMAP 读取、搜索、下载附件、标记、删除、移动与标签管理。
whenToUse: 用户要查看/搜索/发送 Gmail，或处理 Gmail 附件、标签、已读状态时使用。
---

# Gmail

通过 **gmail MCP server** 操作 Gmail。工具名 `gmail`，配置检查用 `gmail_status`。

## 配置

在 MCP 设置 → Gmail 邮箱 → 配置：

1. Gmail 地址（完整地址）
2. 应用专用密码：Google 账号 → 安全性 → 两步验证 → 应用专用密码，16 位，**不是登录密码**
3. SMTP / IMAP 服务器与端口，默认 `smtp.gmail.com:465`、`imap.gmail.com:993`

Gmail 服务器在国外，国内网络需要代理才能连 IMAP/SMTP。连不上时先确认代理，再查配置。

代理相关配置（可选）：

4. 代理地址：如 `http://127.0.0.1:12450` 或 `socks5://127.0.0.1:1080`，留空表示不走代理
5. 代理启动命令：代理客户端可执行文件路径，工具会在需要时自动启动
6. 代理启动参数、就绪超时、关闭命令：按需填写

## 代理流程

每次使用 Gmail 前先调用 `proxy_start`，任务结束后再按需调用 `proxy_stop`。

1. 先调用 `{"action": "proxy_start"}`。
2. 返回 `available: true` 时继续邮件操作；其中 `started: true` 表示代理由本工具启动，任务结束后必须调用 `{"action": "proxy_stop"}` 关闭；`already_running: true` 表示代理原本就在运行，**不要**调用 `proxy_stop`。
3. 返回 `available: false` 时，说明本机没有可用代理。此时**不要**继续邮件操作，也**不要**当作任务失败，直接把 `message` 里的情况告诉用户：本机没有可用代理，Gmail 无法访问，请手动打开代理后重试。
4. 需要确认代理状态时调用 `{"action": "proxy_status"}`，返回端口是否监听、是否由本工具启动等。

代理不可用不是错误，不要反复重试；一次 `proxy_start` 返回 `available: false` 就停止并告知用户。

## 操作

| action | 说明 |
| --- | --- |
| `send` | 发信，支持 `to/cc/bcc/subject/body/html/attachments` |
| `list` | 列出文件夹邮件，`folder`（默认 INBOX）、`limit`（≤50）、`offset` |
| `read` | 读单封，需要 `mail_id`，返回正文、HTML、附件清单 |
| `search` | 搜索，`query` 或 `query_filter` |
| `download` | 下载附件，`mail_id` + 可选 `attachment_name`、`save_dir` |
| `delete` | 删除，优先移到 `[Gmail]/Trash` |
| `mark_read` / `mark_unread` | 标记已读/未读 |
| `move` | 移动/加标签，`mail_id` + `target_folder` |
| `folders` | 列出文件夹与标签 |

Gmail 常用文件夹：`INBOX`、`[Gmail]/Sent Mail`、`[Gmail]/Trash`、`[Gmail]/Spam`、`[Gmail]/Starred`、`[Gmail]/Drafts`。

## 搜索

标准 IMAP：

```json
{"action": "search", "query": "UNSEEN"}
{"action": "search", "query": "SUBJECT \"报告\" FROM \"boss@example.com\""}
{"action": "search", "query": "SINCE 2026-01-01 LARGER 100000"}
```

Gmail 全文语法：

```json
{"action": "search", "query": "X-GM-RAW \"has:attachment is:unread newer_than:7d\""}
```

也可以用结构化条件：

```json
{"action": "search", "query_filter": {"seen": false, "subject": "报告", "since": "2026-01-01"}}
```

`query` 和 `query_filter` 只能传一个；暂不支持 `OR`/`NOT`/括号，拆成多次搜索。

## 示例

```json
{"action": "send", "to": "a@example.com", "subject": "会议通知", "body": "明天上午 10 点开会", "attachments": ["C:/work/议程.pdf"]}
{"action": "list", "folder": "INBOX", "limit": 10}
{"action": "read", "folder": "INBOX", "mail_id": "1234"}
{"action": "download", "folder": "INBOX", "mail_id": "1234", "attachment_name": "报告.pdf", "save_dir": "C:/work/downloads"}
```

## 安全

- 发送前向用户确认收件人、主题和正文要点；删除/移动前确认邮件和目标文件夹。
- 只读取用户明确要求的那封/那一批邮件，不要主动翻阅无关邮件，也不要把邮件正文原样贴进回答。
- 不要把应用专用密码写进聊天或文件。
- 附件路径不存在时工具会直接失败，不会静默漏发；下载目录默认当前目录下 `mail_attachments`。
