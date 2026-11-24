from __future__ import annotations

import argparse
import importlib.util
import sys
import traceback
from pathlib import Path

from .plugin import Plugin
from .server import JsonRpcServer


def load_plugin(entry: Path) -> Plugin:
    """按文件路径加载插件入口，并接受 plugin 实例或 create_plugin() 工厂。"""
    sys.path.insert(0, str(entry.parent))
    spec = importlib.util.spec_from_file_location("sigma_plugin_entry", entry)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"无法加载插件入口: {entry}")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)

    plugin = getattr(module, "plugin", None)
    if plugin is None:
        factory = getattr(module, "create_plugin", None)
        if callable(factory):
            plugin = factory()

    if not isinstance(plugin, Plugin):
        raise TypeError("入口必须暴露 plugin 实例或 create_plugin() 工厂")
    return plugin


def main() -> None:
    parser = argparse.ArgumentParser(prog="sigma_plugin_sdk")
    parser.add_argument("entry", help="插件入口 .py 文件")
    args = parser.parse_args()

    protocol_out = sys.stdout
    # 插件的 print 一律去 stderr，确保 stdout 只有 JSON-RPC。
    sys.stdout = sys.stderr

    try:
        plugin = load_plugin(Path(args.entry).resolve())
        JsonRpcServer(plugin, out=protocol_out).serve()
    except Exception:  # noqa: BLE001
        traceback.print_exc(file=sys.stderr)
        raise SystemExit(1)


if __name__ == "__main__":
    main()
