---
name: office-docx
description: Word 文档读写与编辑（office MCP 工具 read_docx/write_docx/edit_docx/search_docx）：读取正文/表格/元数据、按块生成排版文档、精确替换段落与表格。
whenToUse: 需要生成或修改 .docx（报告、合同、公文、技术文档），读取 Word 内容，或定位文档里的某段文字/表格单元格时使用。
---

# Word 文档（docx）

所有操作由 office MCP 的 `docx_*` 工具完成，不要自己写 python-docx 临时脚本。

**路径一律用绝对路径。** MCP server 的工作目录不是当前会话目录；相对路径会落到启动进程的目录。

## 工具

| 工具 | 用途 |
| --- | --- |
| `read_docx` | 读取正文；可带元数据、表格、图片信息，大文档用 `chunk_size` 分段 |
| `write_docx` | 新建文档：`content` 直写正文，`blocks` 精细排版 |
| `edit_docx` | 精确编辑：替换/插入/删除段落、表格单元格、样式 |
| `search_docx` | 在文档中搜索关键词，返回段落/表格位置 |

## 写文档

1. 短内容（<500 字）直接 `write_docx(content=...)`。
2. 需要精确字体/字号/颜色/对齐/表格时用 `blocks`：
   `heading` / `paragraph`（可含 `runs` 混排）/ `table` / `page_break`。
3. 长文档先把正文写出来，再交给 `write_docx`：
   - 内容量大时调用 `subagent` 生成完整正文（不要让主对话承担长文）；
   - 拿到正文后用 `content` 写入，或用 `blocks` 做结构化排版。
4. `doc_type` 可选 `general` / `contract` / `report` / `documentation` / `official`：
   - `contract`：`number`、`party_a`、`party_b`、`clauses`、`signature_date`
   - `report`：`subtitle`、`author`、`date`、`sections`
   - `documentation`：`version`
   - `official`：`issuer`、`doc_number`、`recipient`、`issuer_name`、`issue_date`

## 改文档

先 `read_docx` 看清结构，再 `edit_docx`。修改指令 `edit_instructions` 每项包含：

- `target`：`paragraph` / `table` / `heading`
- `match_type`：`index` / `content` / `regex` / `style` / `level`
- `match_value`：匹配值
- `action`：`replace` / `insert` / `delete` / `modify_style`
- `new_content`、`style_changes`、表格用 `cell_location: {row, col}`

不确定时先 `dry_run: true` 预览；默认 `backup: true` 会留 `.backup`。改完再 `read_docx` 验证关键段落。

## 与上游 DOCX 技能的分工

- 默认用本技能（office MCP 工具）：读写、表格、按块排版、精确替换。
- 需要 Track Changes 修订、批注、模板库或 OOXML 级保真时，如果技能目录里有 `docx`（上游可选包），先加载它并按说明执行。
- 不要用两套实现同时改同一个文件；先确定用哪一套，再交付。

## 注意

- 需要 `python-docx`；缺失时工具会返回安装命令。
- 文档里有修订（Track Changes）时，工具会读取实际可见文本，编辑前会自动接受修订。
- 不要在最终答复里贴大段文档正文，交付文件路径即可。
