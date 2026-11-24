---
name: office-pptx
description: PPT 生成与读取（office MCP 工具 convert_pptx/read_pptx）：用 PPTD DSL 写 .pptd + .page 再转 .pptx；支持封面/目录/章节/内容页、文本/形状/图片。
whenToUse: 需要生成、重做或更新 PPT/演示文稿/幻灯片，或读取现有 .pptx 文本内容时使用。生成 PPT 必须走本技能，不要自己写 python-pptx 脚本重建。
---

# PPT（pptx）

生成路径固定：**先写 PPTD DSL 文件，再用 `convert_pptx` 转换**。不要用 python-pptx 直接拼页面。

**路径一律用绝对路径**，MCP server 的工作目录不是当前会话目录。

## 工具

| 工具 | 用途 |
| --- | --- |
| `read_pptx` | 提取现有 .pptx 的幻灯片文本与表格 |
| `convert_pptx` | 检查并转换 `.pptd` → `.pptx`；`action`: `check` / `convert` / `check_convert`（默认） |

## 工作目录

```
<项目>/pptx_work/<名称>/
├── outline.md          # 内容大纲（自己先想清楚）
├── design.md           # 视觉方案
├── <名称>.pptd         # 主文件：主题 + 页列表
└── pages/
    ├── cover.page
    ├── slide_01.page
    └── ...
```

## 主文件 .pptd（YAML）

```yaml
size: [1280, 720]
theme:
  colors:
    background: "#FFFFFF"
    text: "#111827"
    textSecondary: "#374151"
    accent: "#0B2545"
    primary: "#0B2545"
  textStyles:
    title:
      fontFamily: "Microsoft YaHei"
      fontSize: 40
      color: "#F8FAFC"
    body:
      fontFamily: "Microsoft YaHei"
      fontSize: 18
      color: "#111827"
pages:
  - pages/cover.page
  - pages/slide_01.page
```

## 页面 .page（YAML）

```yaml
pageType: content          # cover / table_of_contents / chapter / content / ending
background:
  type: solid              # solid / gradient / image
  color: "#FFFFFF"
elements:
  - elementId: title
    elementType: text
    bounds: [80, 60, 1120, 70]     # [x, y, width, height] px
    content:
      text: "<p>页面标题</p>"
      fontFamily: "Microsoft YaHei"
      fontSize: 40
      color: "#111827"
  - elementId: body
    elementType: text
    bounds: [80, 160, 1120, 400]
    content:
      text: "<p>正文第一段</p><p>第二段</p>"
      fontFamily: "Microsoft YaHei"
      fontSize: 18
      color: "#374151"
```

元素类型：

- `text`：`content.text` 用 HTML 片段（`<p>` / `<strong>` / `<span style="color:#...">`）
- `shape`：`shapeName` = `rect` / `roundRect` / `ellipse` / `line`，配 `fill` / `border`
- `image`：`src` 必须是绝对路径或 http(s) URL

## 必须遵守的格式

- 页面文件后缀必须是 `.page`，不是 `.ppage`。
- 位置统一用 `bounds: [x, y, w, h]`，不要拆成 x/y/width/height。
- 主题色用 `theme.colors`，字体样式用 `theme.textStyles`，不要写 `theme.fonts`。
- 不要写 `title:` / `subtitle:` / `author:` / `ratio:` / `layout:` / `type:` 这些旧字段。
- `background` 是对象；`content.text` 必须在 `content` 里，不能放顶层。

## 流程

1. 读用户给的资料（用 `read_docx` / `read_xlsx` / `read_pdf`），确定内容模式与视觉风格。
2. 写 `outline.md` 与 `design.md`。
3. 写 `<名称>.pptd` 和 `pages/*.page`。页数多时先用 `subagent` 分章生成页面内容，再落盘。
4. 调 `convert_pptx(input_path=".../<名称>.pptd")`，默认 `check_convert`。
5. 有报错就按 checker 输出修复对应文件后重试；成功后用 `read_pptx` 抽查页数与文本。

## 与上游 PPTX 技能的分工

- 默认用本技能（PPTD + `convert_pptx`）：结构化生成与转换。
- 需要 HTML→PPTX、模板复用、缩略图或 OOXML 级编辑时，如果技能目录里有 `pptx`（上游可选包），先加载它并按说明执行。
- 两套实现不要同时改同一个演示文稿。

## 详细规范

技能目录下的 `references/` 里有完整规范：

- `references/format/pptd.md`：PPTD 格式细节
- `references/format/fonts.md`：字体与字号
- `references/format/shapes.md`：形状与样式
- `references/guideline/`：内容模式、设计模式、各行业模板

用 `shell` 读取这些文件（技能目录路径见 `skill` 工具输出里的「技能目录」）。
