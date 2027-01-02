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


def dispatch(service, external, mode):
    import urllib.error

    series = service == "SONARR"
    base = os.getenv(service + "_URL", "").rstrip("/")
    key = os.getenv(service + "_API_KEY")
    root = os.getenv(service + "_ROOT")
    profile = os.getenv(service + "_PROFILE_ID", "")
    parsed = urllib.parse.urlsplit(base)
    if not (
        key
        and root
        and profile.isdecimal()
        and int(profile) > 0
        and parsed.scheme in ("https", "http")
        and parsed.hostname
        and not parsed.username
        and not parsed.query
        and not parsed.fragment
    ):
        return {"message": "Configura URL, API_KEY, ROOT y PROFILE_ID en Docker."}
    client = urllib.request.build_opener(NoRedirect(), urllib.request.ProxyHandler({}))
    kind, source = ("series", "tvdb") if series else ("movie", "tmdb")

    def call(path, body=None):
        req = urllib.request.Request(
            base + "/api/v3/" + path,
            headers={"X-Api-Key": key, "Content-Type": "application/json"},
            data=json.dumps(body).encode() if body is not None else None,
        )
        with client.open(req, timeout=8) as response:
            return json.loads(response.read(2097152))

    try:
        result = call(f"{kind}/lookup?term={source}%3A{external}")
        row = next((x for x in result if x.get(source + "Id") == external), None)
        if not row:
            return {"message": "Identificador sin coincidencias."}
        if row.get("id"):
            return {"message": "El título ya está registrado en el gestor."}
        label = f'{row["title"]} ({row.get("year") or "—"})'
        if mode != "add":
            return {"title": label}
        row.update(rootFolderPath=root, qualityProfileId=int(profile), monitored=True)
        if series:
            row.update(
                seasonFolder=True,
                addOptions={"monitor": "all", "searchForMissingEpisodes": False},
            )
        else:
            row.update(addOptions={"searchForMovie": False})
        answer = call(kind, row)
        if answer.get("id"):
            return {
                "added": True,
                "message": label + " añadido. La búsqueda inmediata está desactivada.",
            }
    except (ValueError, KeyError, TypeError, OSError, AttributeError):
        pass
    return {
        "message": "No se pudo verificar la operación. Revisa el gestor antes de repetirla."
    }


if __name__ == "__main__":
    import sys

    if len(sys.argv) == 4:
        print(json.dumps(dispatch(sys.argv[1], int(sys.argv[2]), sys.argv[3])))
        sys.exit()
    paths = dict(
        RADARR="/api/v3/system/status",
        SONARR="/api/v3/system/status",
        PROWLARR="/api/v1/system/status",
        BAZARR="/api/system/status",
    )
    with ThreadPoolExecutor(4) as pool:
        print(json.dumps(dict(zip(paths, pool.map(status, paths.items())))))
