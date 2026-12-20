#!/usr/bin/env python3
"""
跨市场量化交易终端 · 本地服务器入口
双击 start_terminal.bat (Windows) 或运行 python app.py 即可在浏览器打开类东方财富/同花顺交互终端。
"""

from __future__ import annotations

import argparse
import json
import sys
import threading
if hasattr(sys.stdout, 'reconfigure'):
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')
import webbrowser
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Dict

from data_updater import update_domestic, update_overseas
from quant_engine import compute_dashboard_payload

ROOT = Path(__file__).resolve().parent
DATA_DIR = ROOT / "data"
UI_FILE = ROOT / "ui" / "index.html"
MOBILE_DIR = ROOT / "mobile"
DRAWINGS_FILE = DATA_DIR / "drawings.json"

_MIME_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".woff2": "font/woff2",
    ".png": "image/png",
    ".svg": "image/svg+xml",
}

_LOCK = threading.Lock()
_UPDATE_LOCK = threading.Lock()
_CACHE_PAYLOAD: Dict[str, Any] | None = None


def get_payload(force_recompute: bool = False) -> Dict[str, Any]:
    global _CACHE_PAYLOAD
    with _LOCK:
        if force_recompute or _CACHE_PAYLOAD is None:
            _CACHE_PAYLOAD = compute_dashboard_payload(DATA_DIR)
        return _CACHE_PAYLOAD


class TerminalHandler(BaseHTTPRequestHandler):
    def log_message(self, format: str, *args: Any) -> None:
        # 精简终端日志
        pass

    def _send_cors_headers(self) -> None:
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")

    def do_OPTIONS(self) -> None:
        self.send_response(HTTPStatus.NO_CONTENT)
        self._send_cors_headers()
        self.end_headers()

    def _send_json(self, obj: Any, status: int = HTTPStatus.OK) -> None:
        body = json.dumps(obj, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self._send_cors_headers()
        self.end_headers()
        self.wfile.write(body)

    def _read_json(self) -> Dict[str, Any]:
        length = int(self.headers.get("Content-Length", "0"))
        if length <= 0:
            return {}
        raw = self.rfile.read(length)
        return json.loads(raw.decode("utf-8"))

    def do_GET(self) -> None:
        path = self.path.split("?", 1)[0]
        if path in ("/", "/index.html"):
            html = UI_FILE.read_bytes()
            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(html)))
            self.end_headers()
            self.wfile.write(html)
            return

        if path in ("/mobile", "/mobile/"):
            html = (MOBILE_DIR / "index_mobile.html").read_bytes()
            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(html)))
            self.end_headers()
            self.wfile.write(html)
            return

        if path.startswith("/mobile/"):
            rel = path[len("/mobile/"):].lstrip("/")
            target = (MOBILE_DIR / rel).resolve()
            if MOBILE_DIR.resolve() in target.parents and target.is_file():
                data = target.read_bytes()
                self.send_response(HTTPStatus.OK)
                self.send_header("Content-Type", _MIME_TYPES.get(target.suffix.lower(), "application/octet-stream"))
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)
                return

        if path == "/api/dashboard":
            try:
                self._send_json(get_payload(force_recompute=False))
            except Exception as e:
                self._send_json({"ok": False, "error": str(e)}, HTTPStatus.INTERNAL_SERVER_ERROR)
            return

        if path == "/api/drawings":
            try:
                data = json.loads(DRAWINGS_FILE.read_text(encoding="utf-8")) if DRAWINGS_FILE.exists() else {}
                self._send_json(data)
            except Exception:
                self._send_json({})
            return

        self.send_error(HTTPStatus.NOT_FOUND, "Not Found")

    def do_POST(self) -> None:
        if self.path == "/api/update/domestic":
            with _UPDATE_LOCK:
                res = update_domestic(DATA_DIR / "a_share_domestic_data.csv")
                if res.get("ok"):
                    get_payload(force_recompute=True)
            self._send_json(res)
            return

        if self.path == "/api/update/overseas":
            body = self._read_json()
            proxy = str(body.get("proxy", "") or "")
            with _UPDATE_LOCK:
                res = update_overseas(DATA_DIR / "overseas_market_data.csv", proxy=proxy)
                if res.get("ok"):
                    get_payload(force_recompute=True)
            self._send_json(res)
            return

        if self.path == "/api/drawings":
            try:
                body = self._read_json()
                DRAWINGS_FILE.parent.mkdir(parents=True, exist_ok=True)
                DRAWINGS_FILE.write_text(json.dumps(body, ensure_ascii=False, indent=2), encoding="utf-8")
                self._send_json({"ok": True})
            except Exception as e:
                self._send_json({"ok": False, "error": str(e)}, HTTPStatus.INTERNAL_SERVER_ERROR)
            return

        self.send_error(HTTPStatus.NOT_FOUND, "Not Found")


def main() -> None:
    parser = argparse.ArgumentParser(description="跨市场量化终端本地服务")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--no-browser", action="store_true")
    args = parser.parse_args()

    print("正在加载本地历史数据并计算七标的（4大类资产 + 组合总控 + 中美热门行业轮动）...")
    get_payload(force_recompute=True)
    url = f"http://{args.host}:{args.port}/"
    print(f"[OK] 量化终端已启动：{url}（关闭此窗口即退出程序）")
    if not args.no_browser:
        threading.Timer(0.6, lambda: webbrowser.open(url)).start()

    server = ThreadingHTTPServer((args.host, args.port), TerminalHandler)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n已安全退出量化终端。")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
