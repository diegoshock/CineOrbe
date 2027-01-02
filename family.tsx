import { Dispatch } from "./extras";
import React, { useEffect, useRef, useState } from "react";
import {
  Bell,
  X,
  Star,
  Send,
  Clock,
  Heart,
  Popcorn,
  ListVideo,
} from "lucide-react";
import type { Item } from "./main";

type Shared = { id: number; person: string; list: string; items: string[] };
type FamilyData = {
  people: { id: number; name: string }[];
  wishes: {
    id: number;
    title: string;
    kind: string;
    status: string;
    at: number;
    name: string;
  }[];
  notices: { id: number; message: string; seen: number; at: number }[];
  sent: Omit<Shared, "items">[];
  received: Shared[];
  activity: { day: string; seconds: number }[];
};
const date = (at: number) =>
  new Date(at * 1000).toLocaleString("es", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
const sections = ["Avisos", "Solicitudes", "Listas", "Mi actividad"];

export function Family({
  admin,
  items,
  inspect,
  kids,
}: {
  admin: boolean;
  items: Item[];
  inspect: (id: string) => void;
  kids: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [section, select] = useState(0);
  const [data, set] = useState<FamilyData>();
  const [busy, lock] = useState(false);
  const [error, fail] = useState("");
  const [message, say] = useState("");
  const seq = useRef(0);
  async function refresh() {
    const n = ++seq.current;
    try {
      const r = await fetch("/api/family");
      if (!r.ok) throw Error();
      const info = await r.json();
      if (n === seq.current) {
        set(info);
        fail("");
      }
    } catch {
      if (n === seq.current) fail("No se pudo actualizar Familia.");
    }
  }
  useEffect(() => {
    refresh();
    const timer = setInterval(() => {
      if (!document.hidden) refresh();
    }, 30000);
    return () => clearInterval(timer);
  }, []);
  async function change(action: string, fields: object, done: string) {
    if (busy) return false;
    lock(true);
    say("");
    try {
      const r = await fetch("/api/family", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, ...fields }),
      });
      if (!r.ok) {
        say(
          r.status === 409
            ? "Ya existe o alcanzaste el límite diario."
            : "Revisa los datos o los permisos.",
        );
        return false;
      }
      await refresh();
      say(done);
      return true;
    } catch {
      say("Comprueba la conexión.");
      return false;
    } finally {
      lock(false);
    }
  }
  const count = data?.notices.filter((n) => !n.seen).length || 0;
  const lists =
    section === 2 ? [...new Set(items.flatMap((i) => i.lists))].sort() : [];
  const lookup =
    section === 2
      ? new Map(items.map((i) => [i.id, i]))
      : new Map<string, Item>();
  function open(id: string) {
    dialog.current?.close();
    inspect(id);
  }
  return (
    <>
      <button
        className="familyBell"
        title="Familia"
        aria-label="Familia"
        onClick={() => {
          say("");
          select(0);
          dialog.current?.showModal();
          refresh();
        }}
      >
        <Bell size={19} />
        {count > 0 && <b>{count}</b>}
      </button>
      <dialog ref={dialog} className="familyPanel" aria-label="Familia">
        <button
          className="close"
          aria-label="Cerrar Familia"
          onClick={() => dialog.current?.close()}
        >
          <X />
        </button>
        <small>Mi cine</small>
        <h2>{kids ? "Mi familia" : "Familia"}</h2>
        <div className="familyTabs">
          {sections.map((name, n) => (
            <button
              key={name}
              aria-pressed={n === section}
              onClick={() => {
                select(n);
                say("");
                refresh();
              }}
            >
              {name}
            </button>
          ))}
        </div>
        {error && <p role="alert">{error}</p>}
        {message && <p role="status">{message}</p>}
        {data && section === 0 && (
          <>
            <div className="familyLine">
              <h3>{count ? count + " sin leer" : "Estás al día"}</h3>
              {count > 0 && (
                <button
                  disabled={busy}
                  onClick={() =>
                    change("read", { id: data.notices[0].id }, "Avisos leídos")
                  }
                >
                  Marcar como leídos
                </button>
              )}
            </div>
            {!data.notices.length && (
              <p>Aquí aparecerán los avisos de listas y solicitudes.</p>
            )}
            {data.notices.map((n) => (
              <div key={n.id} className="familyRow">
                {!n.seen && <i />}
                {n.message}
                <time>{date(n.at)}</time>
              </div>
            ))}
          </>
        )}
        {data && section === 1 && (
          <>
            <h3>¿Qué quieres ver?</h3>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                const form = e.currentTarget;
                if (
                  await change(
                    "request",
                    Object.fromEntries(new FormData(form)),
                    "Solicitud enviada",
                  )
                )
                  form.reset();
              }}
            >
              <select name="kind" aria-label="Tipo de solicitud">
                <option>Película</option>
                <option>Serie</option>
              </select>
              <input
                name="title"
                placeholder="Título"
                aria-label="Título solicitado"
                required
                maxLength={120}
              />
              <button className="primary" disabled={busy}>
                <Send size={16} /> Solicitar
              </button>
            </form>
            <p>El administrador revisa cada petición. Máximo 20 al día.</p>
            {data.wishes.map((w) => (
              <div key={w.id} className="familyRow">
                <div className="familyLine">
                  <b>{w.title}</b>
                  <strong>{w.status}</strong>
                </div>
                <time>
                  {w.kind} · {w.name} · {date(w.at)}
                </time>
                {admin && w.status === "Aceptada" && (
                  <Dispatch id={w.id} series={w.kind === "Serie"} />
                )}
                {admin && ["Pendiente", "Aceptada"].includes(w.status) && (
                  <div className="familyActions">
                    {["Aceptada", "Disponible", "Rechazada"]
                      .filter((status) => status !== w.status)
                      .map((status) => (
                        <button
                          key={status}
                          disabled={busy}
                          onClick={() =>
                            change(
                              "respond",
                              { id: w.id, status },
                              "Estado actualizado",
                            )
                          }
                        >
                          {status === "Aceptada"
                            ? "Aceptar"
                            : status === "Disponible"
                              ? "Marcar disponible"
                              : "Rechazar"}
                        </button>
                      ))}
                  </div>
                )}
              </div>
            ))}
          </>
        )}
        {data && section === 2 && (
          <>
            <h3>Compartir una lista</h3>
            {lists.length && data.people.length ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const form = new FormData(e.currentTarget);
                  change(
                    "share",
                    {
                      id: Number(form.get("recipient")),
                      list: form.get("list"),
                    },
                    "Lista compartida",
                  );
                }}
              >
                <select name="list" aria-label="Lista personal">
                  {lists.map((n) => (
                    <option key={n}>{n}</option>
                  ))}
                </select>
                <select name="recipient" aria-label="Destinatario">
                  {data.people.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
                <button className="primary" disabled={busy}>
                  Compartir
                </button>
              </form>
            ) : (
              <p>
                {!lists.length
                  ? "Crea una lista desde la ficha de una película o serie."
                  : "No hay destinatarios disponibles."}
              </p>
            )}
            <p>
              El destinatario solo verá los títulos permitidos. Los cambios en
              la lista se comparten automáticamente.
            </p>
            {data.sent.map((s) => (
              <div className="familyLine" key={s.id + s.list}>
                <b>
                  {s.list} · {s.person}
                </b>
                <button
                  disabled={busy}
                  onClick={() =>
                    change(
                      "unshare",
                      { id: s.id, list: s.list },
                      "Acceso retirado",
                    )
                  }
                >
                  Dejar de compartir
                </button>
              </div>
            ))}
            <h3>Compartidas conmigo</h3>
            {!data.received.length && (
              <p>Aún no hay listas con títulos disponibles.</p>
            )}
            {data.received.map((s) => (
              <div key={s.id + s.list} className="familyRow">
                <b>
                  {s.list} · {s.person}
                </b>
                <div className="familyActions">
                  {s.items.map((id) => {
                    const i = lookup.get(id);
                    return (
                      i && (
                        <button key={id} onClick={() => open(id)}>
                          {i.title}
                        </button>
                      )
                    );
                  })}
                </div>
              </div>
            ))}
          </>
        )}
        {data && section === 3 && (
          <Activity items={items} days={data.activity} open={open} />
        )}
      </dialog>
    </>
  );
}

function Activity({
  items,
  days,
  open,
}: {
  items: Item[];
  days: FamilyData["activity"];
  open: (id: string) => void;
}) {
  const history = items
    .filter((i) => i.updated)
    .sort((a, b) => b.updated - a.updated);
  const [limit, more] = useState(10);
  const week = Array.from({ length: 7 }, (_, i) => {
    const day = new Date(Date.now() - (6 - i) * 86400000)
      .toISOString()
      .slice(0, 10);
    return { day, seconds: days.find((d) => d.day === day)?.seconds || 0 };
  });
  const max = Math.max(60, ...week.map((d) => d.seconds));
  const total = week.reduce((n, d) => n + d.seconds, 0);
  return (
    <>
      <div className="familyStats">
        {[
          ["Completados", history.filter((i) => !i.time).length],
          ["En curso", history.filter((i) => i.time).length],
          ["Favoritos", items.filter((i) => i.favorite).length],
        ].map(([name, n]) => (
          <div key={name}>
            <b>{n}</b>
            {name}
          </div>
        ))}
      </div>
      <div className="familyRow">
        <div className="familyLine">
          <b>Vídeo · últimos 7 días</b>
          <strong>
            {Math.floor(total / 3600)} h {Math.floor((total % 3600) / 60)} min
          </strong>
        </div>
        <div className="week">
          {week.map((d) => (
            <div key={d.day} title={d.day + " · " + d.seconds + " s"}>
              <span>{Math.round(d.seconds / 60)} min</span>
              <i style={{ height: 3 + (72 * d.seconds) / max }} />
              <span>
                {d.day.slice(8)}/{d.day.slice(5, 7)}
              </span>
            </div>
          ))}
        </div>
        <time>Tiempo estimado desde la actualización · UTC</time>
      </div>
      <h3>Historial personal</h3>
      {history.slice(0, limit).map((i) => (
        <button
          key={i.id}
          className="familyLine historyItem"
          onClick={() => open(i.id)}
        >
          {i.title}
          <time>
            {date(i.updated)} ·{" "}
            {i.time ? Math.floor(i.time / 60) + " min" : "Completado"}
          </time>
        </button>
      ))}
      {!history.length && <p>Todavía no hay reproducciones.</p>}
      {limit < history.length && (
        <button onClick={() => more(limit + 20)}>Ver más</button>
      )}
    </>
  );
}

export function KidsHome({
  name,
  go,
}: {
  name: string;
  go: (n: number) => void;
}) {
  return (
    <section className="kidsHome">
      <small>
        <Star size={16} /> Cineorbe Kids
      </small>
      <h1>Hola, {name}</h1>
      <p>¿Qué vemos hoy?</p>
      <div>
        {[Popcorn, ListVideo, Clock, Heart].map((Icon, i) => (
          <button key={i} onClick={() => go([1, 2, 3, 5][i])}>
            <Icon size={34} />
            {["Ver pelis", "Mis series", "Seguir viendo", "Mis favoritos"][i]}
          </button>
        ))}
      </div>
    </section>
  );
}
