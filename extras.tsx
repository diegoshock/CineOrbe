import React, { useState, useEffect } from "react";

async function send(path: string, body: object) {
  const r = await fetch("/api/" + path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(path === "dispatch" ? 24000 : 9000),
  });
  if (!r.ok) throw Error();
  return r.json();
}
export function Party({
  video,
  item,
}: {
  video: React.RefObject<HTMLVideoElement | null>;
  item: string;
}) {
  const [session, set] = useState<{ code: string; host: boolean }>(),
    [entry, type] = useState(""),
    [error, warn] = useState(""),
    [busy, wait] = useState(false);
  function state() {
    const v = video.current!;
    return {
      position: v.currentTime,
      playing: !v.paused && !v.ended && v.readyState >= 3,
    };
  }
  async function open(host: boolean) {
    wait(true);
    warn("");
    try {
      const code = host
        ? (await send("rooms", { item, action: "create", ...state() })).code
        : entry.trim().toLowerCase();
      set({ code, host });
    } catch {
      warn("No puedes crear la sala. Comprueba los permisos y la conexión.");
    } finally {
      wait(false);
    }
  }
  useEffect(() => {
    if (!session) return;
    const { code, host } = session;
    let active = true,
      timer: number;
    async function tick() {
      try {
        const data = await send("rooms", {
          item,
          code,
          action: host ? "update" : "join",
          ...state(),
        });
        if (!active) return;
        const v = video.current!;
        if (!host && v.readyState >= 1) {
          if (Math.abs(v.currentTime - data.position) > 1.4)
            v.currentTime = data.position;
          if (!data.playing) v.pause();
          else if (v.paused)
            await v
              .play()
              .catch(() => warn("Pulsa reproducir para sincronizar."));
        }
        if (active) timer = window.setTimeout(tick, 1500);
      } catch {
        if (active) {
          set(undefined);
          warn(
            "Sala cerrada o inaccesible. Abre el mismo vídeo y verifica el código.",
          );
        }
      }
    }
    tick();
    return () => {
      active = false;
      clearTimeout(timer);
      if (host)
        void send("rooms", { item, code, action: "leave" }).catch(() => {});
    };
  }, [session, item]);
  return (
    <details className="party">
      <summary>Ver juntos{session ? " · En sala" : ""}</summary>
      {session ? (
        <>
          <p>
            {session.host
              ? "Comparte este código con quien tenga abierto el mismo vídeo"
              : "Siguiendo al anfitrión"}
          </p>
          <code>{session.code}</code>{" "}
          <button onClick={() => set(undefined)}>Salir de la sala</button>
        </>
      ) : (
        <>
          <button disabled={busy} onClick={() => open(true)}>
            Crear sala
          </button>
          <input
            aria-label="Código de sala"
            placeholder="Código de sala"
            maxLength={16}
            value={entry}
            onChange={(e) => type(e.target.value)}
          />
          <button disabled={busy || !entry.trim()} onClick={() => open(false)}>
            Unirme
          </button>
        </>
      )}
      {error && <p role="status">{error}</p>}
    </details>
  );
}
export function Services() {
  const [results, set] = useState<Record<string, string>>({}),
    [busy, loading] = useState(false);
  return (
    <details>
      <summary>Conexiones externas</summary>
      <p>Valida las direcciones y claves configuradas en Docker.</p>
      <button
        disabled={busy}
        onClick={async () => {
          loading(true);
          try {
            set(await send("services", {}));
          } catch {
            set({ Error: "No se pudieron comprobar las conexiones" });
          } finally {
            loading(false);
          }
        }}
      >
        {busy ? "Comprobando…" : "Comprobar servicios"}
      </button>
      <div aria-live="polite">
        {Object.entries(results).map(([k, v]) => (
          <p key={k}>
            {k} · {v}
          </p>
        ))}
      </div>
    </details>
  );
}

type Candidate = {
  id: string;
  stamp: string;
  key: string;
  interval: number[];
  episode: number;
  season: number;
};
export function Detector() {
  const [rows, set] = useState<Candidate[]>([]),
    [busy, wait] = useState(false),
    [message, note] = useState("");
  const [abort, control] = useState<AbortController>();
  async function scan(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const controller = new AbortController();
    control(controller);
    wait(true);
    set([]);
    note("Analizando la temporada…");
    try {
      const r = await fetch("/api/sequences", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          series: form.get("series"),
          season: Number(form.get("season")),
          key: form.get("key"),
        }),
        signal: controller.signal,
      });
      if (!r.ok) throw Error();
      const data = await r.json();
      set(data.rows);
      note(
        (data.rows.length
          ? "Revisa los intervalos antes de guardar."
          : "Sin propuestas. Comprueba el título y la temporada.") +
          (data.incomplete ? " Algunos archivos no se pudieron analizar." : ""),
      );
    } catch {
      note(
        controller.signal.aborted
          ? "Análisis cancelado."
          : "Análisis ocupado o interrumpido. Vuelve a intentarlo.",
      );
    } finally {
      wait(false);
      control(undefined);
    }
  }
  return (
    <details className="detect">
      <summary>Introducciones y créditos</summary>
      <p>
        Compara al menos tres episodios de la misma temporada. Se conservan las
        marcas existentes.
      </p>
      <form
        onSubmit={scan}
        onChange={() => {
          set([]);
          note("");
        }}
      >
        <fieldset disabled={busy}>
          <label>
            Nombre exacto de la serie
            <input name="series" required maxLength={180} />
          </label>
          <label>
            Temporada a comparar
            <input
              name="season"
              type="number"
              min={1}
              max={9999}
              required
              defaultValue={1}
            />
          </label>
          <select aria-label="Secuencia" name="key">
            <option value="intro">Introducción</option>
            <option value="credits">Créditos finales</option>
          </select>
          <button type="submit">Analizar temporada</button>
        </fieldset>
      </form>
      {abort && (
        <button onClick={() => abort.abort()}>Cancelar análisis</button>
      )}
      <p role="status">{message}</p>
      {rows.map((row) => (
        <div key={row.id}>
          T{row.season} E{row.episode} · {row.interval.join("–")} s{" "}
          <button
            disabled={busy}
            onClick={async () => {
              wait(true);
              try {
                await send("sequences", { ...row, action: "save" });
                set(rows.filter((v) => v !== row));
                note("Marca guardada. Actualiza la biblioteca para verla.");
              } catch {
                note("No se guardó. Comprueba si cambió el episodio.");
              } finally {
                wait(false);
              }
            }}
          >
            Guardar marca
          </button>
        </div>
      ))}
    </details>
  );
}

export function Dispatch({ id, series }: { id: number; series: boolean }) {
  const [external, set] = useState(""),
    [busy, wait] = useState(false),
    [title, preview] = useState(""),
    [message, note] = useState("");
  const name = series ? "Sonarr" : "Radarr";
  async function submit() {
    wait(true);
    note("");
    try {
      const data = await send("dispatch", {
        id,
        external: Number(external),
        confirm: !!title,
      });
      preview(data.title || "");
      note(data.message || "");
    } catch {
      preview("");
      note("Comprueba el estado en el gestor antes de repetir.");
    } finally {
      wait(false);
    }
  }
  return (
    <details className="detect">
      <summary>Enviar a {name}</summary>
      <label>
        ID {series ? "TVDB" : "TMDB"}
        <input
          disabled={busy}
          inputMode="numeric"
          value={external}
          onChange={(e) => {
            set(e.target.value);
            preview("");
            note("");
          }}
        />
      </label>
      {title && (
        <p>
          {title} · Se añadirá con seguimiento activo, sin búsqueda inmediata.
        </p>
      )}
      <button disabled={busy || !/^\d{1,10}$/.test(external)} onClick={submit}>
        {title ? "Confirmar envío a " + name : "Verificar título"}
      </button>
      <p role="status">{message}</p>
    </details>
  );
}
