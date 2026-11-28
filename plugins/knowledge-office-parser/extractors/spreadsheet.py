from openpyxl import load_workbook
from openpyxl.utils import get_column_letter

from extractors.common import document, split_rows


def extract_xlsx(path):
    values = load_workbook(str(path), read_only=False, data_only=True)
    formulas = load_workbook(str(path), read_only=False, data_only=False)
    blocks = []
    warnings = []
    for sheet in values.worksheets:
        formula_sheet = formulas[sheet.title]
        lines = []
        start = 1
        for row in sheet.iter_rows():
            cells = []
            nonempty = False
            for cell in row:
                value = cell.value
                formula = formula_sheet[cell.coordinate].value
                if value is not None or formula is not None:
                    nonempty = True
                rendered = "" if value is None else str(value)
                if isinstance(formula, str) and formula.startswith("="):
                    rendered += f" [公式 {formula}]"
                cells.append(f"{cell.coordinate}={rendered}")
            if nonempty:
                if not lines:
                    start = row[0].row
                lines.append(" | ".join(cells))
            if len(lines) >= 40:
                blocks.extend(split_rows("\n".join(lines), {"sheet": sheet.title, "range": f"{start}:{row[0].row}"}))
                lines = []
        if lines:
            blocks.extend(split_rows("\n".join(lines), {"sheet": sheet.title, "range": f"{start}:{sheet.max_row}"}))
        if formula_sheet.max_row and any(
            isinstance(cell.value, str) and cell.value.startswith("=")
            for row in formula_sheet.iter_rows() for cell in row
        ):
            warnings.append(f"工作表 {sheet.title} 含公式；缓存值可能为空或不是最新结果，未触发重算")
    values.close()
    formulas.close()
    return document("xlsx", blocks, warnings=warnings)
