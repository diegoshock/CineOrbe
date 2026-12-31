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
    <section>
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
const tabs = ["Todo", "Películas", "Series", "Continuar viendo", "Historial"];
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
  return (
    <main>
      <header>
        <strong>
          <img src="/icon.svg" />
          cineorbe
        </strong>
        {!current && (
          <>
            {controls}
            <button onClick={refresh}>↻ Actualizar</button>
          </>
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
              Tus películas, tu mundo,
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
            <h1>
              Biblioteca<span>.</span>
            </h1>
            <nav>
              {tabs.map((t, n) => (
                <button key={t} aria-pressed={tab === n} onClick={() => T(n)}>
                  {t}
                </button>
              ))}
              <input
                type="search"
                placeholder="Buscar título o carpeta"
                value={query}
                onChange={(e) => Q(e.target.value)}
              />
            </nav>
            {!filtered?.length && <p>Sin resultados</p>}
            {Array.from(groups, ([label, entries]) => (
              <section key={label}>
                {label && <h2>{label}</h2>}
                <div className="grid">
                  {entries.map((i) => (
                    <button key={i.id} onClick={() => C(i)}>
                      <div
                        className="cover"
                        style={{
                          backgroundImage: i.poster
                            ? "url(/assets-media/" + i.id + ".jpg)"
                            : undefined,
                        }}
                      >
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
          </>
        ))}
    </main>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
