import hashlib
import os
import shutil
import subprocess
import tempfile
from pathlib import Path, PurePosixPath

from pptx import Presentation
from pptx.enum.shapes import MSO_SHAPE_TYPE

from extractors.common import document, split_rows


def color_of(color):
    if color is None:
        return None
    try:
        if color.type is None:
            return None
        return {
            "type": str(color.type),
            "rgb": str(color.rgb) if color.rgb is not None else None,
            "theme": str(color.theme_color) if color.theme_color is not None else None,
        }
    except (AttributeError, ValueError):
        return None


def font_of(run):
    font = run.font
    return {
        "text": run.text,
        "name": font.name,
        "sizePt": font.size.pt if font.size is not None else None,
        "bold": font.bold,
        "italic": font.italic,
        "underline": str(font.underline) if font.underline is not None else None,
        "color": color_of(font.color),
    }


def paragraph_of(paragraph):
    return {
        "text": paragraph.text,
        "level": paragraph.level,
        "alignment": str(paragraph.alignment) if paragraph.alignment is not None else None,
        "lineSpacing": str(paragraph.line_spacing) if paragraph.line_spacing is not None else None,
        "spaceBeforePt": paragraph.space_before.pt if paragraph.space_before is not None else None,
        "spaceAfterPt": paragraph.space_after.pt if paragraph.space_after is not None else None,
        "runs": [font_of(run) for run in paragraph.runs],
    }


def part_name(part):
    try:
        return str(part.partname)
    except AttributeError:
        return None


def layout_of(layout):
    master = layout.slide_master
    return {
        "name": layout.name,
        "part": part_name(layout.part),
        "master": {"name": master.name, "part": part_name(master.part)},
    }


def shape_of(shape, z_index, warnings):
    value = {
        "id": shape.shape_id,
        "name": shape.name,
        "type": str(shape.shape_type),
        "bounds": {"x": shape.left, "y": shape.top, "width": shape.width, "height": shape.height},
        "rotation": shape.rotation,
        "zIndex": z_index,
        "placeholder": None,
        "paragraphs": [],
        "image": None,
    }
    if shape.is_placeholder:
        value["placeholder"] = {"index": shape.placeholder_format.idx, "type": str(shape.placeholder_format.type)}
    if shape.has_text_frame:
        value["paragraphs"] = [paragraph_of(paragraph) for paragraph in shape.text_frame.paragraphs]
        value["textFrame"] = {
            "marginLeft": shape.text_frame.margin_left,
            "marginRight": shape.text_frame.margin_right,
            "marginTop": shape.text_frame.margin_top,
            "marginBottom": shape.text_frame.margin_bottom,
            "wordWrap": shape.text_frame.word_wrap,
            "verticalAnchor": str(shape.text_frame.vertical_anchor) if shape.text_frame.vertical_anchor is not None else None,
        }
    if shape.shape_type == MSO_SHAPE_TYPE.PICTURE:
        value["image"] = {
            "part": part_name(shape.part.related_part(shape._element.blip_rId)),
            "sha256": hashlib.sha256(shape.image.blob).hexdigest(),
            "filename": shape.image.filename,
            "contentType": shape.image.content_type,
        }
    if shape.shape_type == MSO_SHAPE_TYPE.GROUP:
        value["children"] = [shape_of(child, index, warnings) for index, child in enumerate(shape.shapes)]
    if shape.shape_type in (MSO_SHAPE_TYPE.CHART, MSO_SHAPE_TYPE.MEDIA, MSO_SHAPE_TYPE.EMBEDDED_OLE_OBJECT):
        warnings.append(f"形状 {shape.name} 保留位置与原始部件，但首日不解析其完整内容")
    return value


def extract_pptx(path, render_dir=None):
    prs = Presentation(str(path))
    blocks = []
    assets = []
    warnings = []
    for number, slide in enumerate(prs.slides, start=1):
        texts = []
        shapes = [shape_of(shape, index, warnings) for index, shape in enumerate(slide.shapes)]
        for shape in shapes:
            for paragraph in shape["paragraphs"]:
                if paragraph["text"].strip():
                    texts.append(paragraph["text"].strip())
        title = slide.shapes.title.text.strip() if slide.shapes.title is not None and slide.shapes.title.has_text_frame else ""
        blocks.extend(split_rows("\n".join(texts), {"slide": number, "heading": title} if title else {"slide": number}))
        layout = layout_of(slide.slide_layout)
        assets.append({
            "id": f"slide-{number}",
            "kind": "presentation",
            "location": {"slide": number},
            "data": {
                "slidePart": part_name(slide.part),
                "layout": layout,
                "shapes": shapes,
                "notes": slide.notes_slide.notes_text_frame.text if slide.has_notes_slide else "",
            },
        })
    assets.append({
        "id": "presentation",
        "kind": "presentation",
        "location": {},
        "data": {
            "width": prs.slide_width,
            "height": prs.slide_height,
            "slideCount": len(prs.slides),
            "masters": [
                {
                    "name": master.name,
                    "part": part_name(master.part),
                    "layouts": [layout_of(layout) for layout in master.slide_layouts],
                    "themePart": part_name(master.part.part_related_by("http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme")),
                }
                for master in prs.slide_masters
            ],
        },
    })
    if render_dir is not None:
        rendered, render_warning = render_previews(path, render_dir)
        assets.extend(rendered)
        if render_warning:
            warnings.append(render_warning)
    return document("pptx", blocks, assets=assets, warnings=warnings)


def render_previews(path, render_dir):
    if shutil.which("soffice") is None:
        return [], "未找到 LibreOffice/soffice：已保存文字与版式结构，但未生成逐页预览"
    try:
        import fitz
    except ImportError:
        return [], "缺少 PyMuPDF：已保存文字与版式结构，但未生成逐页预览"
    render_dir.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="sigma-knowledge-ppt-") as temporary:
        profile = (Path(temporary) / "lo-profile").as_uri()
        environment = os.environ.copy()
        # 无界面后端：缺少它时 soffice 可能等待图形初始化而挂起。
        environment["SAL_USE_VCLPLUGIN"] = "svp"
        try:
            result = subprocess.run(
                [
                    "soffice",
                    # 每次使用独立用户配置，避免复用常驻实例导致 headless 转换挂起。
                    f"-env:UserInstallation={profile}",
                    "--headless", "--norestore", "--nolockcheck",
                    "--convert-to", "pdf", "--outdir", temporary, str(path),
                ],
                capture_output=True,
                text=True,
                timeout=60,
                check=False,
                env=environment,
                # 子进程的 stdin 是 JSON-RPC 管道；soffice 不能继承它，否则可能一直等待输入。
                stdin=subprocess.DEVNULL,
            )
        except subprocess.TimeoutExpired:
            return [], "LibreOffice 页面预览超时：已保存文字与版式结构，可稍后重试导入"
        pdf_path = Path(temporary) / f"{path.stem}.pdf"
        if result.returncode != 0 or not pdf_path.exists():
            return [], f"LibreOffice 页面预览失败: {result.stderr[-500:]}"
        previews = []
        with fitz.open(str(pdf_path)) as pdf:
            for index, page in enumerate(pdf):
                target = render_dir / f"slide-{index + 1}.png"
                page.get_pixmap(matrix=fitz.Matrix(1.5, 1.5), alpha=False).save(str(target))
                previews.append({"id": f"preview-{index + 1}", "kind": "preview", "path": str(target), "location": {"slide": index + 1}})
        return previews, None
