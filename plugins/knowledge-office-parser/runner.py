"""知识库解析入口：从 stdin 读一次请求，向 stdout 输出带标记的单行 JSON。

用标记行而不是裸 JSON，避免第三方库的打印污染结果。诊断信息一律走 stderr。
"""
import json
import shutil
import sys
import traceback
from pathlib import Path

PLUGIN_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(PLUGIN_DIR))

MARKER = "__SIGMA_PARSED__"


def capabilities():
    import importlib.util

    def present(name):
        try:
            return importlib.util.find_spec(name) is not None
        except (ImportError, ValueError):
            return False

    return {
        "docx": present("docx"),
        "xlsx": present("openpyxl"),
        "pdf": present("fitz"),
        "pptx": present("pptx"),
        "preview": shutil.which("soffice") is not None and present("fitz"),
    }


def parse(path, render_dir):
    resolved = Path(path).resolve()
    if not resolved.is_file():
        raise ValueError(f"文件不存在: {resolved}")
    suffix = resolved.suffix.lower()
    if suffix == ".docx":
        from extractors.word import extract_docx
        return extract_docx(resolved)
    if suffix == ".xlsx":
        from extractors.spreadsheet import extract_xlsx
        return extract_xlsx(resolved)
    if suffix == ".pdf":
        from extractors.pdf import extract_pdf
        return extract_pdf(resolved)
    if suffix == ".pptx":
        from extractors.presentation import extract_pptx
        return extract_pptx(resolved, Path(render_dir).resolve() if render_dir else None)
    raise ValueError("仅支持 docx、xlsx、pdf、pptx")


def main():
    request = json.loads(sys.stdin.read() or "{}")
    action = request.get("action")
    if action == "capabilities":
        result = capabilities()
    elif action == "parse":
        result = parse(request.get("path", ""), request.get("renderDir"))
    else:
        raise ValueError(f"未知操作: {action}")
    print(MARKER + json.dumps(result, ensure_ascii=False))


if __name__ == "__main__":
    try:
        main()
    except Exception as error:  # 解析失败要把原因带回宿主，而不是只留堆栈
        traceback.print_exc(file=sys.stderr)
        print(MARKER + json.dumps({"ok": False, "error": str(error)}, ensure_ascii=False))
        sys.exit(1)
