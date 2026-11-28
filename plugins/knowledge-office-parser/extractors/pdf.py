from extractors.common import document, split_rows


def extract_pdf(path):
    try:
        import fitz
    except ImportError as error:
        raise RuntimeError("缺少 PyMuPDF，请为知识库 Python 环境安装 pymupdf") from error
    blocks = []
    empty_pages = []
    with fitz.open(str(path)) as pdf:
        for index, page in enumerate(pdf):
            text = page.get_text("text").strip()
            if text:
                blocks.extend(split_rows(text, {"page": index + 1}))
            else:
                empty_pages.append(index + 1)
    warnings = [f"第 {', '.join(map(str, empty_pages))} 页未提取到文本；扫描件需要后续 OCR"] if empty_pages else []
    return document("pdf", blocks, warnings=warnings)
