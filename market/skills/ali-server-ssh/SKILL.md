---
name: ali-server-ssh
description: 在你自己的阿里云 ECS 服务器上执行命令与推送文件：查看进程/端口/服务状态、把构建产物或脚本传到指定路径。与「管 ECS 实例」的阿里云 OpenAPI MCP 互补：本技能管「机器里面」。
whenToUse: 用户要把文件传到阿里云服务器、查看服务器上跑的进程/端口/服务、在远端执行命令时使用；只涉及 ECS 实例开关机/配置时改用阿里云 OpenAPI MCP。
---

# 阿里云服务器 SSH 运维

工具：`ali_ssh_exec`（远端执行命令）、`ali_ssh_put`（本机文件 → 远端路径）。

适用边界：
- 这层负责**操作系统内部**：进程、端口、日志、文件。ECS 实例本身（开关机、规格、镜像）请用阿里云 OpenAPI MCP，不要混用。
- 服务器必须先在插件 `ali-server-ssh` 的配置里声明（id / host / user / 私钥路径），模型不接受临时拼出来的地址。

## 看进程与服务

```
ali_ssh_exec({ server: "prod", command: "ps -ef | head -40" })
ali_ssh_exec({ server: "prod", command: "ss -lntp" })
ali_ssh_exec({ server: "prod", command: "systemctl --type=service --state=running" })
```

常用只读命令：`df -h`、`free -m`、`uptime`、`tail -n 100 /var/log/...`、`docker ps`（有 Docker 时）。

## 推文件

```
ali_ssh_put({ server: "prod", localPath: "C:/work/app/dist.tar.gz", remotePath: "/home/app/dist.tar.gz" })
```

- 两端都必须是绝对路径；远端父目录不存在时会先 `mkdir -p`。
- 推送前向用户说明「哪个文件 → 哪台机器的哪个路径」，覆盖同名文件前先确认。

## 安全约束

- 远程执行默认需要用户批准；未获批准时不要重试或换命令绕过。
- 涉及修改、重启、删除的命令（`rm / systemctl restart / kill` 等）先向用户说明影响，再执行。
- 不要把私钥内容、服务器密码读出来贴进对话；插件只用私钥路径。

## 出错时

- 「未配置的服务器」→ 请用户在插件配置里补上对应 id，不要自己编一个。
- 连接超时 / 拒绝 → 多为安全组未放行 22 端口或私钥不对，提示用户检查，不要反复重试。
