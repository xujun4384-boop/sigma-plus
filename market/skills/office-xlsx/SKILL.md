---
name: office-xlsx
description: Excel 表格读写与编辑（office MCP 工具 read_xlsx/write_xlsx/edit_xlsx）：列出工作表与数据、创建工作簿、批量改单元格/公式/行列。
whenToUse: 需要读取 .xlsx 数据、导出报表、创建多工作表工作簿，或批量修改现有表格时使用。
---

# Excel 表格（xlsx）

所有操作由 office MCP 的 `xlsx_*` 工具完成，不要自己写 openpyxl 临时脚本。

**路径一律用绝对路径**，MCP server 的工作目录不是当前会话目录。

## 工具

| 工具 | 用途 |
| --- | --- |
| `read_xlsx` | 读取工作表与数据；`sheet_name` 指定表，`data_only` 默认只读公式结果 |
| `write_xlsx` | 从零创建工作簿：多 sheet、表头、二维数据、合并单元格 |
| `edit_xlsx` | 编辑现有工作簿：改值、公式、增删行列、工作表管理 |

## 写表格

`write_xlsx` 的 `sheets` 每项：

```json
{
  "name": "销售",
  "headers": ["月份", "金额"],
  "data": [["1月", 1200], ["2月", 1500]],
  "merge_cells": ["A1:C1"]
}
```

表头会自动套用蓝底白字加粗居中，列宽按内容自适应；目录不存在会自动创建。

## 改表格

`edit_xlsx` 需要 `sheet_name` 和 `modifications`，支持的 action：

- `set_cell` `{cell:"A1", value:"新值"}`
- `set_row` / `set_col`
- `add_formula` `{cell:"C1", value:"=SUM(C2:C10)"}`
- `delete_row` / `delete_col` / `insert_row` / `insert_col`
- `clear_cell`
- `add_sheet` / `delete_sheet` / `rename_sheet` / `auto_fit`

改单元格值默认保留原格式；需要另存时用 `save_as`，不要先复制文件再改。

## 与上游 XLSX 技能的分工

- 默认用本技能（office MCP 工具）：读写、创建、批量改单元格/行列/工作表。
- 需要复杂公式、图表、数据校验、透视表等高级能力时，如果技能目录里有 `xlsx`（上游可选包），先加载它并按说明执行。
- 不要用两套实现同时改同一个工作簿。

## 注意

- 需要 `openpyxl`；缺失时工具会返回安装命令。
- 大表先 `read_xlsx` 看行数/列数，再决定读哪张表，避免一次拉全量。
- 交付时返回文件绝对路径和关键统计，不要贴整张表。
