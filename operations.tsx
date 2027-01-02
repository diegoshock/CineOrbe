import { Services, Detector } from "./extras";
import React, { useEffect, useState } from "react";
import {
  Cpu,
  MemoryStick,
  HardDrive,
  Database,
  CalendarClock,
  Monitor,
  Activity,
  Square,
  ChevronDown,
  ScrollText,
} from "lucide-react";

type Job = {
  key: string;
  path: string;
  profile: number;
  mode: string;
  height: number;
  audio: number;
  encoder: string;
  elapsed: number;
  cancel: boolean;
};
type Dashboard = {
  version: string;
  ceiling: number;
  encoder: string;
  secure: boolean;
  readonly: boolean;
  inventory?: {
    phase: string;
    files?: number;
    done?: number;
    queued?: number;
    seconds?: number;
    errors?: number;
    offline?: string[];
  };
  metrics?: {
    cpu: number | null;
    gpu: number | null;
    mbps: number | null;
    ram: number;
    used: number;
    at: number;
    disks: { path: string; total: number; used: number; free: number }[];
  };
  job?: Job;
  hours: number;
  scan: number;
  next: number;
  backups: { created: number; size: number; name: string }[];
  pending?: string;
  people: {
    id: number;
    name: string;
    blocked: number;
    sessions: number;
    started: number;
    finished: number;
    last: number | null;
  }[];
  devices: {
    device: string;
    name: string;
    agent: string;
    started: number;
    expires: number;
  }[];
  own: string;
  events: { at: number; level: string; message: string }[];
};
const date = (n: number) => new Date(n * 1000).toLocaleString("es");
function bytes(n: number) {
  if (!n) return "0 B";
  const power = Math.min(5, Math.floor(Math.log(n) / Math.log(1024)));
  return (
    (n / 1024 ** power).toLocaleString("es", { maximumFractionDigits: 1 }) +
    " " +
    ["B", "KiB", "MiB", "GiB", "TiB", "PiB"][power]
  );
}
function browser(agent: string) {
  return /Edg\//.test(agent)
    ? "Edge"
    : /Firefox/.test(agent)
      ? "Firefox"
      : /Chrome/.test(agent)
        ? "Chrome"
        : /Safari/.test(agent)
          ? "Safari"
          : agent.slice(0, 40);
}
function Metric({
  icon,
  name,
  percent,
  detail,
}: {
  icon: React.ReactNode;
  name: string;
  percent: number | null;
  detail: string;
}) {
  return (
    <div className="meter">
      <div>
        {icon}
        {name}
        <b>{percent == null ? "—" : Math.round(percent) + "%"}</b>
      </div>
      <progress value={percent ?? 0} max={100} />
      <span>{detail}</span>
    </div>
  );
}
export function Operations() {
  const [data, set] = useState<Dashboard>(),
    [busy, lock] = useState(false),
    [message, show] = useState(""),
    [filter, search] = useState(""),
    [fault, offline] = useState(false);
  const [samples, record] = useState<{ at: number; rate: number }[]>([]);
  async function refresh() {
    try {
      const res = await fetch("/api/operations");
      if (res.status === 401) {
        location.reload();
        return;
      }
      if (!res.ok) throw Error();
      const next: Dashboard = await res.json();
      set(next);
      const m = next.metrics;
      if (m && m.mbps != null) {
        const point = { at: m.at, rate: m.mbps };
        record((prev) =>
          prev.at(-1)?.at === point.at ? prev : [...prev.slice(-59), point],
        );
      }
      offline(false);
    } catch {
      offline(true);
    }
  }
  useEffect(() => {
    refresh();
    const timer = setInterval(() => {
      if (!document.hidden) refresh();
    }, 5000);
    return () => clearInterval(timer);
  }, []);
  async function run(action: string, fields: object = {}, prompt?: string) {
    if (busy || (prompt && !confirm(prompt))) return;
    lock(true);
    show("Procesando…");
    try {
      const res = await fetch("/api/operations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, ...fields }),
      });
      if (!res.ok)
        throw Error(
          res.status === 409
            ? "La tarea cambió o hay otra copia en curso."
            : res.status === 400
              ? "Acción no válida. Revisa los datos o el archivo de copia."
              : "No se completó la operación. Revisa el registro.",
        );
      show(
        action === "backup"
          ? "Copia creada y verificada."
          : action === "restore"
            ? "Restauración pendiente de reinicio."
            : action === "cancel"
              ? "Cancelación solicitada."
              : "Cambios guardados en el servidor.",
      );
    } catch (e) {
      show(String(e));
    } finally {
      await refresh();
      lock(false);
    }
  }
  if (!data)
    return (
      <p>
        {fault ? "No se pudo leer el estado del servidor." : "Leyendo estado…"}
      </p>
    );
  const { metrics: m, job, inventory } = data;
  return (
    <section className="ops">
      <Services />
      <Detector />
      {m?.disks
        .filter((d) => d.total > 0 && d.free / d.total < 0.1)
        .map((d) => (
          <p key={d.path} className="opsMessage" role="alert">
            Espacio bajo en {d.path} · quedan {bytes(d.free)}. Revisa la caché
            antes de convertir más vídeos.
          </p>
        ))}
      {inventory?.offline?.length ? (
        <p className="opsMessage" role="alert">
          Comprueba los montajes de {inventory.offline.join(", ")}
        </p>
      ) : null}
      {data.events.length > 0 && (
        <button
          onClick={() => {
            const link = document.createElement("a");
            link.href = URL.createObjectURL(
              new Blob([JSON.stringify(data.events, null, 2)], {
                type: "application/json",
              }),
            );
            link.download = "cineorbe-eventos.json";
            link.click();
            setTimeout(() => URL.revokeObjectURL(link.href), 1000);
          }}
        >
          Exportar registro
        </button>
      )}
      {data.events.some(
        (e) =>
          e.level === "warn" &&
          e.at > Date.now() / 1000 - 900 &&
          /acceso rechazado|recuperación/.test(e.message),
      ) && (
        <p className="opsMessage" role="alert">
          Aviso de seguridad · Revisa los accesos rechazados o las
          recuperaciones de los últimos 15 minutos en el registro.
        </p>
      )}
      <details className="diagnostics" open={!!inventory?.errors}>
        <summary>
          <Activity /> Diagnóstico · Cineorbe {data.version}
          <ChevronDown />
        </summary>
        <p>
          Bibliotecas ·{" "}
          {data.readonly ? "Importación desactivada" : "Importación habilitada"}
        </p>
        <p>
          Cookie de sesión ·{" "}
          {data.secure ? "Solo HTTPS" : "Compatible con HTTP local"}
        </p>
        {inventory && (
          <>
            <b>
              {inventory.phase}
              {inventory.seconds != null && " · " + inventory.seconds + " s"}
            </b>
            {inventory.files != null && (
              <p>
                Archivos encontrados · {inventory.files}
                <br />
                Fichas procesadas · {inventory.done} de {inventory.queued}
              </p>
            )}
            {!!inventory.queued && (
              <progress
                aria-label="Fichas procesadas"
                value={inventory.done}
                max={inventory.queued}
              />
            )}
            {!!inventory.errors && (
              <p role="alert">
                {inventory.errors === 1
                  ? "1 incidencia"
                  : inventory.errors + " incidencias"}
                . Revisa el registro y los montajes de Unraid.
              </p>
            )}
            {inventory.offline?.map((root) => (
              <p key={root}>
                /media/{root} sin archivos visibles. Se conserva el catálogo
                anterior.
              </p>
            ))}
          </>
        )}
      </details>
      {fault && <p role="alert">Estado sin actualizar. Reintentando…</p>}
      {m && (
        <>
          <div className="meters">
            <Metric
              icon={<Cpu />}
              name="CPU"
              percent={m.cpu}
              detail="Uso global"
            />
            <Metric
              icon={<MemoryStick />}
              name="RAM"
              percent={m.ram ? (100 * m.used) / m.ram : null}
              detail={
                m.ram ? bytes(m.used) + " de " + bytes(m.ram) : "Sin datos"
              }
            />
            <Metric
              icon={<Monitor />}
              name="GPU"
              percent={m.gpu}
              detail={m.gpu == null ? "Sin telemetría" : "Uso máximo visible"}
            />
            <div className="meter">
              <div>
                <Activity />
                Salida
                <b>{m.mbps == null ? "—" : m.mbps.toFixed(2) + " Mb/s"}</b>
              </div>
              <svg
                className="traffic"
                viewBox="0 0 240 36"
                preserveAspectRatio="none"
                aria-hidden
              >
                <polyline
                  fill="none"
                  stroke="var(--red)"
                  strokeWidth="2"
                  points={samples
                    .map((p, n) =>
                      [
                        (60 - samples.length + n) * 4,
                        34 -
                          (32 * p.rate) /
                            Math.max(1, ...samples.map((v) => v.rate)),
                      ].join(","),
                    )
                    .join(" ")}
                />
              </svg>
              <span>Red · hasta 60 muestras</span>
            </div>
            {m.disks.map((d) => (
              <Metric
                key={d.path}
                icon={<HardDrive />}
                name={d.path}
                percent={d.total ? (100 * d.used) / d.total : null}
                detail={bytes(d.free) + " libres"}
              />
            ))}
          </div>
          <p className="caption">
            Recursos visibles para Docker ·{" "}
            {new Date(m.at * 1000).toLocaleTimeString()} · Los montajes pueden
            compartir disco.
          </p>
        </>
      )}
      <div className="activeJob">
        <b>
          <Activity />
          Transcodificación · {data.encoder}
        </b>
        <label>
          Perfil máximo de vídeo HLS
          <select
            disabled={busy}
            value={data.ceiling}
            onChange={(e) =>
              run("bandwidth", { height: Number(e.target.value) })
            }
          >
            <option value={0}>Sin límite adicional</option>
            {[
              [360, "0,7"],
              [480, "1,2"],
              [720, "2,8"],
              [1080, "5,5"],
            ].map(([h, b]) => (
              <option value={h} key={h}>
                {h}p · {b} Mb/s
              </option>
            ))}
          </select>
        </label>
        <p className="caption">
          Objetivo por vídeo para nuevas conversiones. El audio y la
          reproducción directa quedan fuera del límite.
        </p>
      </div>
      {job && (
        <div className="activeJob">
          <b>
            <Activity /> Conversión en curso · {job.elapsed} s
          </b>
          <p>{job.path}</p>
          <p>
            {data.people.find((p) => p.id === job.profile)?.name} ·{" "}
            {job.encoder} ·{" "}
            {job.mode === "copy"
              ? "Direct Stream"
              : job.mode === "auto"
                ? "Adaptativa"
                : job.height
                  ? job.height + "p"
                  : "Original"}{" "}
            · Audio {job.audio + 1}
          </p>
          <button
            disabled={busy || job.cancel}
            onClick={() =>
              run(
                "cancel",
                { name: job.key },
                "¿Detener esta conversión? Se interrumpirán los reproductores que la utilizan.",
              )
            }
          >
            <Square size={14} />
            Detener conversión
          </button>
        </div>
      )}
      {data.pending && (
        <div className="activeJob">
          Al reiniciar se restaurará {data.pending}. Se cerrarán todas las
          sesiones.
          <p>
            <button disabled={busy} onClick={() => run("undo")}>
              Cancelar restauración
            </button>
          </p>
        </div>
      )}
      <details>
        <summary>
          <Database />
          Copias y restauración
          <ChevronDown />
        </summary>
        <p>
          Guarda cuentas, permisos, catálogo e historial en /config/backups. Los
          medios, las imágenes y las conversiones quedan fuera de la copia.
        </p>
        <button
          className="primary"
          disabled={busy}
          onClick={() => run("backup")}
        >
          Crear copia ahora
        </button>
        <div className="opList">
          {data.backups.map((b) => (
            <div className="opRow" key={b.name}>
              <div>
                <b>{date(b.created)}</b>
                <br />
                {b.name.split("-")[0]} · {bytes(b.size)}
                <br />
                <span>{b.name}</span>
              </div>
              <button
                disabled={busy || !!data.pending}
                onClick={() =>
                  run(
                    "restore",
                    { name: b.name },
                    "¿Restaurar la base del " +
                      date(b.created) +
                      " al reiniciar? Se recuperarán las contraseñas y permisos de esa fecha. Antes se guardará una copia del estado actual.",
                  )
                }
              >
                Restaurar
              </button>
            </div>
          ))}
        </div>
      </details>
      <details>
        <summary>
          <CalendarClock />
          Tareas programadas
          <ChevronDown />
        </summary>
        <form
          key={data.scan + "-" + data.hours}
          onSubmit={(e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            run("schedule", {
              scan: Number(f.get("scan")),
              hours: Number(f.get("hours")),
            });
          }}
        >
          <label>
            Intervalo de análisis en segundos
            <input
              type="number"
              min="30"
              max="86400"
              name="scan"
              required
              defaultValue={data.scan}
            />
          </label>
          <label>
            Copias automáticas
            <select name="hours" defaultValue={data.hours}>
              {[0, 6, 12, 24, 168].map((h) => (
                <option value={h} key={h}>
                  {h ? "Cada " + h + " horas" : "Desactivadas"}
                </option>
              ))}
            </select>
          </label>
          <p>
            Se conservan las siete últimas copias automáticas. Guardar inicia un
            análisis y reinicia el intervalo de copias.
          </p>
          {data.next > 0 && <p>Próxima copia · {date(data.next)}</p>}
          <button disabled={busy}>Guardar programación</button>
        </form>
      </details>
      <details>
        <summary>
          <Monitor />
          Usuarios y dispositivos · {data.devices.length}
          <ChevronDown />
        </summary>
        {data.people.map((p) => (
          <div className="opRow" key={p.id}>
            <b>
              {p.name}
              {p.id === 1
                ? " · Administrador"
                : p.blocked
                  ? " · Suspendido"
                  : ""}
            </b>
            <span>
              {p.sessions} {p.sessions === 1 ? "sesión" : "sesiones"} ·{" "}
              {p.started} en curso · {p.finished} completados
              {p.last ? (
                <small className="lastPlay">
                  Último progreso · {new Date(p.last * 1000).toLocaleString()}
                </small>
              ) : null}
            </span>
            {p.sessions > (p.id === 1 ? 1 : 0) && (
              <button
                disabled={busy}
                onClick={() =>
                  run(
                    "logoutOthers",
                    { id: p.id },
                    "¿Cerrar las sesiones de " + p.name + " excepto la actual?",
                  )
                }
              >
                {p.id === 1 ? "Cerrar otras sesiones" : "Cerrar sesiones"}
              </button>
            )}
            {p.id !== 1 && (
              <button
                disabled={busy}
                onClick={() =>
                  run(
                    "block",
                    { id: p.id, block: !p.blocked },
                    p.blocked
                      ? undefined
                      : "¿Suspender a " + p.name + " y cerrar sus sesiones?",
                  )
                }
              >
                {p.blocked ? "Reactivar" : "Suspender"}
              </button>
            )}
          </div>
        ))}
        <h3>Sesiones abiertas</h3>
        {data.devices.map((d) => (
          <div className="opRow" key={d.device}>
            <div>
              <b>
                {d.name} · {browser(d.agent)}
              </b>
              <br />
              Inicio · {date(d.started)}
              <br />
              Expira · {date(d.expires)}
              <br />
              <span>{d.agent}</span>
            </div>
            {d.device === data.own ? (
              <b>Este dispositivo</b>
            ) : (
              <button
                disabled={busy}
                onClick={() =>
                  run(
                    "revoke",
                    { name: d.device },
                    "¿Cerrar la sesión de " + d.name + " en este navegador?",
                  )
                }
              >
                Revocar
              </button>
            )}
          </div>
        ))}
      </details>
      <details>
        <summary>
          <ScrollText />
          Registro de actividad
          <ChevronDown />
        </summary>
        <input
          type="search"
          placeholder="Filtrar eventos o errores"
          aria-label="Filtrar registro"
          value={filter}
          onChange={(e) => search(e.target.value)}
        />
        <div className="opList">
          {data.events
            .filter((e) =>
              (e.message + " " + e.level)
                .toLowerCase()
                .includes(filter.toLowerCase()),
            )
            .map((e, n) => (
              <div className={"event " + e.level} key={n}>
                <span>
                  {date(e.at)} · {e.level}
                </span>
                <br />
                {e.message}
              </div>
            ))}
        </div>
      </details>
      {message && (
        <div className="opsMessage" role="status">
          {message}
        </div>
      )}
    </section>
  );
}
