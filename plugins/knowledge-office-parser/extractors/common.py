SCHEMA_VERSION = 1
PARSER_VERSION = 1


def document(format_name, blocks, assets=None, warnings=None):
    for index, block in enumerate(blocks):
        block["id"] = f"block-{index + 1}"
    return {
        "schemaVersion": SCHEMA_VERSION,
        "parserVersion": PARSER_VERSION,
        "format": format_name,
        "blocks": blocks,
        "assets": assets or [],
        "warnings": warnings or [],
    }


def split_rows(text, location, max_chars=1600):
    text = text.strip()
    if not text:
        return []
    return [{"text": text[start:start + max_chars], "location": dict(location)} for start in range(0, len(text), max_chars)]
