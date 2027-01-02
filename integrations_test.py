"""Local protocol fixtures. No requests to configured services."""

import json
import os
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest.mock import patch
from integrations import status, dispatch


class Fixture(BaseHTTPRequestHandler):
    def do_POST(self):
        assert self.headers["X-Api-Key"] == "test"
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        assert body["qualityProfileId"] == 3 and body["rootFolderPath"] == "/library"
        assert body["monitored"] and not any(
            v for k, v in body["addOptions"].items() if k.startswith("search")
        )
        assert self.path in ("/api/v3/movie", "/api/v3/series")
        self.send_response(201)
        self.end_headers()
        self.wfile.write(b'{"id":12}')

    def do_GET(self):
        assert self.headers["X-Api-Key"] == "test"
        if self.path == "/redirect":
            self.send_response(302)
            self.send_header("Location", "/unexpected")
            self.end_headers()
            return
        data = {
            "/api/v3/movie/lookup?term=tmdb%3A42": [dict(title="Luna", tmdbId=42)],
            "/api/v3/series/lookup?term=tvdb%3A42": [dict(title="Luna", tvdbId=42)],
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
    for name in ("SONARR", "RADARR"):
        with patch.dict(
            os.environ,
            {
                name + "_URL": f"http://127.0.0.1:{server.server_port}",
                name + "_API_KEY": "test",
                name + "_ROOT": "/library",
                name + "_PROFILE_ID": "3",
            },
        ):
            assert dispatch(name, 42, "lookup")["title"].startswith("Luna")
            assert dispatch(name, 42, "add")["added"]
    server.shutdown()
    print("Four service fixtures and redirect rejection OK")
