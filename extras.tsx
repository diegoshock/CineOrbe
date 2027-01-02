import React, { useState, useEffect } from "react";

async function send(path: string, body: object) {
  const r = await fetch("/api/" + path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(9000),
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
