import {
  Play,
  Info,
  ChevronLeft,
  ChevronRight,
  Search,
  RefreshCw,
  X,
} from "lucide-react";
import React, { useState, useEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import Hls from "hls.js";
type Item = {
  id: string;
  title: string;
  folder: string;
  time: number;
  updated: number;
  poster: boolean;
  subs: boolean;
  meta?: {
    seconds: number;
    audio: string[];
    overview?: string;
    backdrop?: boolean;
    series?: string;
    season?: number;
    episode?: number;
  };
};
function Player({
  item: i,
  close,
  profile,
}: {
  profile: number;
  item: Item;
  close: () => void;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const [audio, setAudio] = useState(0),
    [status, setStatus] = useState(""),
    [url, setUrl] = useState("/media/" + i.id + "/video");
  const resume = useRef(i.time);
  function save() {
    const v = video.current;
    if (v?.readyState && v.currentTime > 0) {
      resume.current = v.ended ? 0 : v.currentTime;
      fetch("/api/progress/" + i.id + "?profile=" + profile, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(resume.current),
        keepalive: true,
      }).catch(() => setStatus("Error al guardar el progreso"));
    }
  }
  useEffect(() => {
    const v = video.current!;
    let h: Hls | undefined;
    if (url.endsWith("m3u8") && Hls.isSupported()) {
      h = new Hls();
      h.loadSource(url);
      h.attachMedia(v);
    } else v.src = url;
    const timer = setInterval(() => {
      if (!v.paused) save();
    }, 5000);
    window.addEventListener("pagehide", save);
    return () => {
      clearInterval(timer);
      window.removeEventListener("pagehide", save);
      h?.destroy();
    };
  }, [url]);
  async function convert() {
    setStatus("Preparando el vídeo completo…");
    try {
      const r = await fetch("/api/convert/" + i.id + "/" + audio, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      if (!r.ok)
        throw Error(
          r.status === 429 ? "Servidor ocupado" : "No se pudo convertir",
        );
      save();
      setUrl(await r.json());
      setStatus("");
    } catch (e) {
      setStatus(String(e));
    }
  }
  return (
    <section className="player">
      <button
        onClick={() => {
          save();
          close();
        }}
      >
        ← Biblioteca
      </button>
      <h2>{i.title}</h2>
      <video
        ref={video}
        controls
        autoPlay
        playsInline
        onLoadedMetadata={() => {
          video.current!.currentTime = resume.current;
        }}
        onPause={save}
        onEnded={save}
        onError={() => setStatus("Prueba la conversión HLS")}
      >
        {i.subs && (
          <track
            default
            kind="subtitles"
            label="Local"
            src={"/media/" + i.id + "/subs"}
          />
        )}
      </video>
      <p>{i.meta?.overview}</p>
      {Boolean(i.meta?.audio.length) && (
        <select
          aria-label="Audio para HLS"
          onChange={(e) => setAudio(+e.target.value)}
        >
          {i.meta!.audio.map((a, n) => (
            <option key={n} value={n}>
              Audio {n + 1} · {a}
            </option>
          ))}
        </select>
      )}
      <button disabled={status.startsWith("Preparando")} onClick={convert}>
        Convertir a HLS
      </button>{" "}
      {status}
    </section>
  );
}
const tabs = ["Inicio", "Películas", "Series", "Continuar viendo", "Historial"];
type Profile = { id: number; name: string };
function App() {
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [active, choose] = useState(
    Number(localStorage.getItem("cineorbe.profile")) || 1,
  );
  const [error, message] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  function select(id: number) {
    localStorage.setItem("cineorbe.profile", String(id));
    choose(id);
  }
  useEffect(() => {
    fetch("/api/profiles")
      .then((r) => {
        if (!r.ok) throw Error();
        return r.json();
      })
      .then((list: Profile[]) => {
        setProfiles(list);
        if (!list.some((p) => p.id === active)) select(1);
      })
      .catch(() =>
        message("No se pudieron cargar los perfiles. Recarga la página."),
      );
  }, []);
  async function create(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const name = String(new FormData(form).get("name")).trim();
    if (!name) return message("Escribe un nombre");
    try {
      const r = await fetch("/api/profiles", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(name),
      });
      if (r.status === 409) return message("Ese perfil ya existe");
      if (!r.ok) throw Error();
      const id = await r.json();
      setProfiles((list) => [...list, { id, name }]);
      select(id);
      form.reset();
      dialog.current?.close();
    } catch {
      message("No se pudo crear el perfil");
    }
  }
  if (!profiles.length) return <main>{error || "Cargando perfiles…"}</main>;
  return (
    <>
      <Library
        key={active}
        profile={active}
        controls={
          <div className="profiles">
            <select
              aria-label="Perfil activo"
              value={active}
              onChange={(e) => select(Number(e.target.value))}
            >
              {profiles.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            <button
              onClick={() => {
                message("");
                dialog.current?.showModal();
              }}
            >
              + Perfil
            </button>
          </div>
        }
      />
      <dialog ref={dialog}>
        <form onSubmit={create}>
          <h2>Nuevo perfil</h2>
          <p>
            Tu historial será independiente. Todos podrán cambiar de perfil.
          </p>
          <input
            name="name"
            aria-label="Nombre del perfil"
            placeholder="Nombre"
            maxLength={32}
            required
          />
          <p role="alert">{error}</p>
          <button type="button" onClick={() => dialog.current?.close()}>
            Cancelar
          </button>{" "}
          <button type="submit">Crear perfil</button>
        </form>
      </dialog>
    </>
  );
}
function details(i: Item) {
  const mins = Math.ceil((i.meta?.seconds || 0) / 60);
  return [
    i.meta?.episode
      ? "T" + i.meta.season + " · E" + i.meta.episode
      : "Película",
    mins
      ? (mins >= 60 ? Math.floor(mins / 60) + " h " : "") +
        (mins % 60 ? (mins % 60) + " min" : "")
      : "",
    i.subs ? "Subtítulos" : "",
  ]
    .filter(Boolean)
    .join("   ·   ");
}
function Hero({ entries, play }: { entries: Item[]; play: (i: Item) => void }) {
  const [index, go] = useState(0);
  const info = useRef<HTMLDialogElement>(null);
  const pos = index % entries.length;
  const item = entries[pos];
  const image = item.meta?.backdrop
    ? "/assets-media/" + item.id + ".wide.jpg"
    : item.poster
      ? "/assets-media/" + item.id + ".jpg"
      : "/hills.svg";
  const action = (
    <button className="primary" onClick={() => play(item)}>
      <Play size={19} fill="currentColor" />
      {item.time ? "Continuar" : "Reproducir"}
    </button>
  );
  return (
    <div className="hero">
      <div
        key={image}
        className="scene"
        style={{ backgroundImage: "url(" + image + ")" }}
      />
      <div className="feature" key={item.id} aria-live="polite">
        <small>Destacado</small>
        <h1>{item.title}</h1>
        <div className="facts">{details(item)}</div>
        {item.meta?.overview && <p>{item.meta.overview}</p>}
        <div className="actions">
          {action}
          <button onClick={() => info.current?.showModal()}>
            <Info size={19} />
            Más información
          </button>
        </div>
      </div>
      {entries.length > 1 && (
        <div className="switcher">
          <b>{String(pos + 1).padStart(2, "0")}</b>
          <div className="line">
            <div style={{ width: ((pos + 1) / entries.length) * 100 + "%" }} />
          </div>
          {String(entries.length).padStart(2, "0")}
          <button
            aria-label="Anterior"
            onClick={() => go((pos + entries.length - 1) % entries.length)}
          >
            <ChevronLeft />
          </button>
          <button
            aria-label="Siguiente"
            onClick={() => go((pos + 1) % entries.length)}
          >
            <ChevronRight />
          </button>
        </div>
      )}
      <dialog ref={info}>
        <button
          aria-label="Cerrar"
          className="close"
          onClick={() => info.current?.close()}
        >
          <X />
        </button>
        <h2>{item.title}</h2>
        <div>{details(item)}</div>
        <p>{item.meta?.overview}</p>
        <p>
          Carpeta · {item.folder || "media/"}
          <br />
          Audio · {item.meta?.audio.join(", ") || "Sin datos"}
        </p>
        {action}
      </dialog>
    </div>
  );
}
function pulse(e: MouseEvent) {
  const button = (e.target as Element)?.closest?.("button");
  if (!button || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const rect = button.getBoundingClientRect();
  const spot = document.createElement("i");
  spot.className = "pulse";
  spot.style.left = (e.detail ? e.clientX : rect.left + rect.width / 2) + "px";
  spot.style.top = (e.detail ? e.clientY : rect.top + rect.height / 2) + "px";
  document.body.append(spot);
  spot.addEventListener("animationend", () => spot.remove(), { once: true });
}
document.addEventListener("click", pulse, true);
function Library({
  profile,
  controls,
}: {
  profile: number;
  controls: React.ReactNode;
}) {
  const [items, set] = useState<Item[]>(),
    [tab, T] = useState(0),
    [query, Q] = useState(""),
    [current, C] = useState<Item>(),
    [error, E] = useState("");
  async function refresh() {
    try {
      const r = await fetch("/api/library?profile=" + profile);
      if (!r.ok) throw Error();
      set(await r.json());
      E("");
    } catch {
      E("No se pudo leer la biblioteca");
    }
  }
  useEffect(() => {
    refresh();
    const t = setInterval(refresh, 30000);
    return () => clearInterval(t);
  }, []);
  const filtered = items
    ?.filter(
      (i) =>
        [true, !i.meta?.episode, !!i.meta?.episode, i.time > 0, i.updated > 0][
          tab
        ] &&
        (i.title + " " + i.folder).toLowerCase().includes(query.toLowerCase()),
    )
    .sort((a, b) =>
      tab >= 3
        ? b.updated - a.updated
        : a.title.localeCompare(b.title, "es", { numeric: true }),
    );
  const groups = new Map<string, Item[]>();
  for (const item of filtered ?? []) {
    const group =
      tab === 2
        ? (item.meta?.series || item.folder || "Serie") +
          " · Temporada " +
          item.meta?.season
        : "";
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group)!.push(item);
  }
  const [searching, search] = useState(false);
  const [busy, spin] = useState(false);
  const populated = !!items?.length && !current;
  const featured = tab === 0 && !query && !!filtered?.length;
  return (
    <main>
      <header>
        <strong>
          <img src="/icon.svg" alt="" />
          cineorbe
        </strong>
        {populated && (
          <nav aria-label="Biblioteca">
            {tabs.map((t, n) => (
              <button
                key={t}
                aria-pressed={tab === n}
                onClick={() => {
                  T(n);
                  Q("");
                  search(false);
                }}
              >
                {t}
              </button>
            ))}
          </nav>
        )}
        {!current && (
          <div className="tools">
            {populated && (
              <button
                aria-label="Buscar"
                aria-expanded={searching}
                onClick={() => {
                  search(!searching);
                  Q("");
                }}
              >
                {searching ? <X /> : <Search />}
              </button>
            )}
            <button
              aria-label="Actualizar"
              disabled={busy}
              onClick={async () => {
                spin(true);
                await refresh();
                setTimeout(() => spin(false), 600);
              }}
            >
              <RefreshCw className={busy ? "spin" : ""} />
            </button>
            {controls}
          </div>
        )}
        {searching && populated && (
          <input
            autoFocus
            type="search"
            aria-label="Buscar título o carpeta"
            placeholder="Buscar título o carpeta"
            value={query}
            onChange={(e) => Q(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                Q("");
                search(false);
              }
            }}
          />
        )}
      </header>
      {error ||
        (current ? (
          <Player
            item={current}
            profile={profile}
            close={() => {
              C(undefined);
              setTimeout(refresh, 300);
            }}
          />
        ) : !items ? (
          "Cargando…"
        ) : !items.length ? (
          <article>
            <small>BIENVENIDO A CINEORBE</small>
            <h1>
              Tus películas,
              <br />
              tu mundo,
              <br />
              tus reglas<span>.</span>
            </h1>
            <p>
              Guarda tus películas y series en la carpeta <b>media/</b> del
              servidor. Cineorbe las encontrará automáticamente.
            </p>
            <button onClick={refresh}>Buscar vídeos →</button>
          </article>
        ) : (
          <>
            {featured && <Hero entries={filtered!} play={C} />}
            <div className="library" key={tab}>
              <div className="heading">
                {query ? "Resultados" : tab === 0 ? "Mi biblioteca" : tabs[tab]}{" "}
                <span>{filtered?.length}</span>
              </div>
              {!filtered?.length && <p>Sin resultados</p>}
              {Array.from(groups, ([label, entries]) => (
                <section key={label}>
                  {label && <h2>{label}</h2>}
                  <div className="grid">
                    {entries.map((i) => (
                      <button
                        key={i.id}
                        onClick={() => {
                          C(i);
                          window.scrollTo(0, 0);
                        }}
                      >
                        <div
                          className="cover"
                          style={{
                            backgroundImage: i.poster
                              ? "url(/assets-media/" + i.id + ".jpg)"
                              : undefined,
                          }}
                        >
                          <Play className="hoverPlay" fill="white" />
                          {i.time > 0 && (
                            <progress
                              max={i.meta?.seconds || i.time}
                              value={i.time}
                            />
                          )}
                        </div>
                        {i.title}
                        <footer>
                          {i.meta?.episode
                            ? "Temporada " +
                              i.meta.season +
                              " · Episodio " +
                              i.meta.episode
                            : i.folder || "Película"}{" "}
                          {i.meta &&
                            " · " + Math.ceil(i.meta.seconds / 60) + " min"}
                        </footer>
                      </button>
                    ))}
                  </div>
                </section>
              ))}
            </div>
          </>
        ))}
    </main>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
