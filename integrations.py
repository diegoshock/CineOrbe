"""Check only operator-configured endpoints. Never relay credentials on redirects."""

import json
import os
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def status(service):
    name, path = service
    base = os.getenv(name + "_URL", "").rstrip("/")
    key = os.getenv(name + "_API_KEY")
    if not base or not key:
        return "Sin configurar"
    try:
        parsed = urllib.parse.urlsplit(base)
        if (
            parsed.scheme not in ("http", "https")
            or parsed.username
            or parsed.query
            or parsed.fragment
        ):
            return "URL inválida"
        req = urllib.request.Request(base + path, headers={"X-Api-Key": key})
        client = urllib.request.build_opener(
            NoRedirect(), urllib.request.ProxyHandler({})
        )
        with client.open(req, timeout=4) as response:
            info = json.loads(response.read(131072))
            if name == "BAZARR":
                info = info.get("data", info)
            if not isinstance(info, dict) or not info.get("version"):
                return "Respuesta inesperada"
        if name in {"RADARR", "SONARR"}:
            endpoint = "/api/v3/queue?page=1&pageSize=1"
        elif name == "PROWLARR":
            endpoint = "/api/v1/indexer"
        else:
            return "Conectado"
        try:
            req = urllib.request.Request(base + endpoint, headers={"X-Api-Key": key})
            with client.open(req, timeout=2) as response:
                result = json.loads(response.read(1048576))
                if name == "PROWLARR":
                    enabled = sum(r.get("enable") is True for r in result)
                    return f"Conectado · Indexadores activos · {enabled}"
                count = int(result["totalRecords"])
                return f"Conectado · {count} en cola"
        except Exception:
            return "Conectado · estadísticas no disponibles"
    except Exception:
        return "Revisar conexión y clave"


if __name__ == "__main__":
    paths = dict(
        RADARR="/api/v3/system/status",
        SONARR="/api/v3/system/status",
        PROWLARR="/api/v1/system/status",
        BAZARR="/api/system/status",
    )
    with ThreadPoolExecutor(4) as pool:
        print(json.dumps(dict(zip(paths, pool.map(status, paths.items())))))
