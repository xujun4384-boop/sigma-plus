---
name: crawler
description: 确定性网页采集管线：供 CLI Manager 探索采集并生成 YAML，供 CLI Operator 无 LLM 执行固定管线
whenToUse: 当需要把网页操作流程固化为可重复执行的 YAML 管线时：1) Manager 阶段用 network_bridge + crawler 工具探索页面并生成 YAML；2) Operator 阶段用 crawler_run_pipeline 无 LLM 执行固定管线，拿结构化结果做业务操作（回复消息/发布信息/填表单）。
---

# crawler 采集 Skill

确定性网页采集管线，供 Sigma Plus CLI Manager 和 CLI Operator 两阶段使用。

## 架构

- **阶段一（Manager，有 LLM）**：LLM 用 network_bridge 探索页面 + crawler 工具确定性采集 → 生成 YAML
- **阶段二（Operator，模型+YAML）**：crawler_run_pipeline 无 LLM 执行固定管线 → 结果交 LLM 做业务操作

## 工具

### crawler_run_pipeline
执行 YAML 管线，返回结构化结果。用于 Operator 阶段。

**参数**：
- `pipeline` (string)：管线文件路径

**返回**：小摘要，含 `ok`、每步状态、提取数量、字段、最多 3 条短预览和 `result_path`。完整结果只写入文件，不进入模型上下文。

**可选参数**：`preview_limit`（0～10，默认 3）。不要为了拿到全量而调大预览；需要更多结果用分页工具。

### crawler_read_result
按需读取已落盘结果的一页，避免大结果挤爆上下文。

**参数**：
- `result_path`（必填）：运行管线返回的结果路径
- `extract`：提取组名，默认第一组
- `offset`：起始下标，默认 0
- `limit`：一页条数，默认 20，最多 50
- `fields`：字段白名单，尽量只取业务需要的字段

### crawler_validate
校验 YAML 结构，不执行。

**参数**：
- `yaml` (string)：YAML 管线内容

### crawler_list
列出 pipelines/ 下所有管线。

### crawler_status
检查 bridge 控制端点状态。

## YAML 管线格式

```yaml
name: 管线名
url: "起始地址"
steps:
  # 独立生命周期：不依赖当前活动页，支持 NTP / 其他网页。
  - action: new_tab
  - action: navigate
    params: { url: "..." }
  - action: wait
    params: { duration: 1500 }
  - action: cdp_type
    params: { selector: "#kw", text: "搜索词" }
  - action: cdp_keypress
    params: { key: "Enter", selector: "#kw" }
  - action: wait
    params: { duration: 1500 }
  - action: extract
    name: results
    selector: ".item"
    fields:
      title: ".title"
      link: "@href"
      attr_from_child: ".title@title"
  - action: close_tab
```

## 上下文预算（强制）

### Manager：探索与制作 YAML

1. 调 `network_bridge` 时顶层传 `response_mode: "compact"`；禁止默认 `snapshot`、禁止把整页 HTML 交给模型。
2. 页面定位优先 `inspect_page`（当前 URL/标题、最多 1200 字正文预览、少量元素 selector），一次只看一个局部；`limit` 默认 12，最多 30。
3. 已知容器后，用 crawler YAML 做一次小范围 extract 验证，不通过探针把整页 DOM 回显给模型。
4. 每确认一步，立即把 URL、容器 selector、字段 selector、等待时间、浏览器入口/收尾写入 YAML 或 `pipelines/<name>.notes.md`。上下文压缩后从文件恢复，不依赖聊天记忆。
5. 不把 HTML、长 snapshot、完整商品列表复制到对话、笔记或最终回复中。

### Operator：执行与消费结果

1. 只执行 `crawler_run_pipeline`，先看小摘要；完整结果由引擎落盘。
2. 业务确需更多数据时，用 `crawler_read_result` 分页并设置 `fields`，一次只读必要的一页。
3. 能确定性完成的去重、过滤、排序、字段裁剪应写入管线/引擎，不让模型逐条搬运原始数据。
4. 禁止用 network_bridge 补采、重新探索或读取整页来替代结果分页。

## 关键注意事项

1. **导航后必须 wait**（公网 ≥1500ms，异步列表 ≥5000ms）
2. **点击用 cdp_click**；按钮遮挡时用 cdp_keypress Enter 提交
3. **输入用 cdp_type**（CDP 通道稳定）
4. **NTP 标签页无法操作**，用 new_tab 创建
5. **随机后缀类名用子串选择器** `[class*="前缀"]`
6. **按容器聚合提取**，避免全页平铺过宽

## 示例管线

- `pipelines/baidu-weather.yaml`：百度搜索天气
- `pipelines/taobao-orders.yaml`：淘宝订单列表

## 配置

- bridge 端点：`ws://127.0.0.1:8765/ws/control`
- 管线目录：`pipelines/`
- 输出目录：`output/`
