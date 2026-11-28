from docx import Document
from docx.document import Document as DocumentType
from docx.oxml.table import CT_Tbl
from docx.oxml.text.paragraph import CT_P
from docx.table import Table
from docx.text.paragraph import Paragraph

from extractors.common import document, split_rows


def iter_blocks(parent):
    # 按 OOXML body 顺序保留正文与表格，而非分别拼接两个集合。
    body = parent.element.body if isinstance(parent, DocumentType) else parent._tc
    for child in body.iterchildren():
        if isinstance(child, CT_P):
            yield Paragraph(child, parent)
        elif isinstance(child, CT_Tbl):
            yield Table(child, parent)


def extract_docx(path):
    doc = Document(str(path))
    blocks = []
    heading = ""
    paragraphs = []

    def flush():
        text = "\n".join(paragraphs).strip()
        paragraphs.clear()
        if text:
            blocks.extend(split_rows(text, {"heading": heading} if heading else {}))

    for item in iter_blocks(doc):
        if isinstance(item, Paragraph):
            text = item.text.strip()
            if not text:
                flush()
                continue
            style = item.style.name if item.style is not None else ""
            if style.startswith("Heading"):
                flush()
                heading = text
            else:
                paragraphs.append(text)
                if sum(len(value) for value in paragraphs) > 1600:
                    flush()
        else:
            flush()
            rows = [" | ".join(cell.text.strip().replace("\n", " / ") for cell in row.cells) for row in item.rows]
            blocks.extend(split_rows("\n".join(rows), {"heading": heading} if heading else {}))
    flush()
    return document("docx", blocks)
