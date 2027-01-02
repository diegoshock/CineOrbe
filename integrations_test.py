"""Local protocol fixtures. No requests to configured services."""

import json
import os
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest.mock import patch
from integrations import status


class Fixture(BaseHTTPRequestHandler):
    def do_GET(self):
        assert self.headers["X-Api-Key"] == "test"
        if self.path == "/redirect":
            self.send_response(302)
            self.send_header("Location", "/unexpected")
            self.end_headers()
            return
        data = {
            "/api/v3/system/status": {"version": "1"},
            "/api/v1/system/status": {"version": "2"},
            "/api/system/status": {"data": {"version": "3"}},
            "/api/v1/indexer": [{"enable": True}, {"enable": False}],
            "/api/v3/queue?page=1&pageSize=1": {"totalRecords": 4},
        }
        self.send_response(200)
        self.end_headers()
        self.wfile.write(json.dumps(data[self.path]).encode())


with ThreadingHTTPServer(("127.0.0.1", 0), Fixture) as server:
    threading.Thread(target=server.serve_forever, daemon=True).start()
    for app, path, expected in [
        ("SONARR", "/api/v3/system/status", "4 en cola"),
        ("RADARR", "/api/v3/system/status", "4 en cola"),
        ("PROWLARR", "/api/v1/system/status", "Indexadores activos · 1"),
        ("BAZARR", "/api/system/status", "Conectado"),
        ("SONARR", "/redirect", "Revisar"),
    ]:
        with patch.dict(
            os.environ,
            {
                app + "_URL": f"http://127.0.0.1:{server.server_port}",
                app + "_API_KEY": "test",
            },
        ):
            assert expected in status((app, path))
    server.shutdown()
    print("Four service fixtures and redirect rejection OK")
