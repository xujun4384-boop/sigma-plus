---
name: wecom-email
description: 企业微信邮箱（腾讯企业邮箱）收发：SMTP/IMAP，读取、搜索、附件、标记、移动，以及客户端配置建议。
whenToUse: 用户要查看/搜索/发送企业微信邮箱，处理企业邮箱附件，或需要邮箱客户端配置参数时使用。
---

# 企业微信邮箱

通过 **wecom-email MCP server** 操作腾讯企业邮箱。工具名 `wecom_email`，配置检查用 `wecom_email_status`。

## 配置

1. 管理员：企业微信管理端 → 协作 → 邮件 → 安全管理 → 客户端访问权限 → 开启 POP/SMTP 或 IMAP/SMTP 服务范围
2. 成员：网页版企业邮箱 → 设置 → 收发信设置 → 开启服务
3. 在 MCP 设置 → 企业微信邮箱 → 配置：
   - 企业邮箱地址
   - 密码；开启安全登录时使用「客户端授权码」（网页版 → 设置 → 邮箱绑定 → 生成客户端专用密码）
   - 默认 `smtp.exmail.qq.com:465`、`imap.exmail.qq.com:993`
   - 信创环境：`xcsmtp.exmail.qq.com:465`、`xcimap.exmail.qq.com:993`

## 操作

| action | 说明 |
| --- | --- |
| `send` | 发信，支持 `to/cc/bcc/subject/body/html/attachments` |
| `list` | 列出文件夹邮件，`limit`（≤50）、`offset` |
| `read` | 读单封，需要 `mail_id` |
| `search` | 搜索，`query` 或 `query_filter` |
| `download` | 下载附件，`mail_id` + 可选 `attachment_name`、`save_dir` |
| `delete` | 删除，优先移到回收站 |
| `mark_read` / `mark_unread` | 标记已读/未读 |
| `move` | 移动到 `target_folder` |
| `folders` | 列出文件夹 |
| `config_advice` | 按域名/环境推荐 IMAP/SMTP/POP3/Exchange 配置 |

## 配置建议

```json
{"action": "config_advice", "domain": "company.com", "env_type": "general"}
{"action": "config_advice", "domain": "company.com", "env_type": "xc"}
```

`env_type=xc` 会返回信创服务器 `xcsmtp` / `xcimap` / `xcpop`，并提示信创不支持 Exchange。

## 搜索

```json
{"action": "search", "query": "UNSEEN"}
{"action": "search", "query": "SUBJECT \"报告\""}
{"action": "search", "query_filter": {"seen": false, "from": "boss@company.com"}}
```

## 安全

- 发送、删除、移动前先向用户确认收件人/主题/目标文件夹。
- 只读取用户指定的邮件，不要把无关邮件内容带进回答。
- 不要把密码或授权码写进聊天或文件。
- 附件缺失会直接报错，不会静默漏发。
