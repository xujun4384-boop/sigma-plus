---
name: office-pdf
description: PDF 读取（office MCP 工具 read_pdf）：提取文本页、按页码范围读取；扫描页渲染为图片交给主模型直接识别，无需额外 OCR Key。
whenToUse: 需要读取 PDF 内容、核对扫描件、从 PDF 提取条款/表格，或确认 PDF 分页与内容时使用。
---

# PDF 读取

由 office MCP 的 `read_pdf` 完成，不要自己写 PyMuPDF 临时脚本。

**路径一律用绝对路径。**

## 用法

```json
{ "file_path": "C:/docs/合同.pdf", "page_range": "1-5", "image_dpi": 150 }
```

- `page_range`：`"1-5"`、`"1,3,5"`，省略表示全部。
- `image_dpi`：扫描页渲染清晰度，默认 150；图表密集时可调到 200–300。
- 文本页直接返回文字；扫描页会渲染成图片随结果返回，主模型能直接看图，不需要 OCR Key。

## 与上游 PDF 技能的分工

- 默认用本技能（office MCP 的 `read_pdf`）：文本提取与扫描页识别。
- 需要填写 PDF 表单、拆分/合并、渲染页面或抽取表单结构时，如果技能目录里有 `pdf`（上游可选包），先加载它并按说明执行。
- 两套工具不要同时改同一个 PDF。

## 注意

- 需要 `PyMuPDF`（fitz）与 `Pillow`；缺失时工具会返回安装命令。
- 大文档先读目录页或指定页码范围，不要一次读几百页。
- 扫描页识别结果要标出页码；看不清就说明具体页，不要编造。
- 本工具只负责读 PDF，不负责生成 PDF。需要 PDF 交付时，先产出 Word/Markdown，再用系统 Word / LibreOffice 转成 PDF。
