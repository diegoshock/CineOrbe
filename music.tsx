import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Music,
  Pause,
  Play,
  SkipBack,
  SkipForward,
  Heart,
  ListMusic,
  ListPlus,
  Cast,
  X,
  Shuffle,
  ArrowUp,
  ArrowDown,
  Repeat,
  Info,
} from "lucide-react";
import type { Item } from "./main";
import { imageUrl } from "./editor";

export function CastButton({
  media,
}: {
  media: React.RefObject<HTMLMediaElement | null>;
}) {
  const [notice, say] = useState("");
  const [connected, connect] = useState(false);
  useEffect(() => {
    const remote = media.current?.remote;
    if (!remote) return;
    const sync = () => connect(remote.state === "connected");
    sync();
    remote.addEventListener("connect", sync);
    remote.addEventListener("disconnect", sync);
    return () => {
      remote.removeEventListener("connect", sync);
      remote.removeEventListener("disconnect", sync);
    };
  }, [media]);
  return (
    <>
      <button
        aria-label="Transmitir a otro dispositivo"
        aria-pressed={connected}
        title={connected ? "Transmitiendo" : "Transmitir"}
        onClick={async () => {
          const element = media.current as
            | (HTMLMediaElement & {
                webkitShowPlaybackTargetPicker?: () => void;
              })
            | null;
          say("");
          try {
            if (element?.remote?.prompt) {
              await element.remote.prompt();
              return;
            }
            if (element?.webkitShowPlaybackTargetPicker) {
              element.webkitShowPlaybackTargetPicker();
              return;
            }
          } catch (e) {
            if (e instanceof DOMException && e.name === "NotAllowedError")
              return;
          }
          say(
            "No hay un receptor disponible aquí. Para Chromecast, abre Transmitir en Chrome y elige la pestaña de Cineorbe.",
          );
        }}
      >
        <Cast size={19} />
      </button>
      {notice && (
        <button className="castNote" onClick={() => say("")}>
          {notice}
          <X size={16} />
        </button>
      )}
    </>
  );
}
const artist = (i: Item) => i.meta?.artist || "Artista desconocido";
const album = (i: Item) => i.meta?.album || "Sin álbum";
const albumKey = (i: Item) =>
  JSON.stringify([i.meta?.albumArtist || artist(i), album(i)]);
const time = (s: number) =>
  Math.floor(s / 60) + ":" + String(Math.floor(s % 60)).padStart(2, "0");
function Cover({ item }: { item: Item }) {
  return (
    <span className="albumCover">
      {item.poster ? (
        <img loading="lazy" alt="" src={imageUrl(item, "poster")} />
      ) : (
        <Music />
      )}
    </span>
  );
}
type Queue = { ids: string[]; active: string; action: number };
const empty: Queue = { ids: [], active: "", action: 0 };
function restore(key: string): Queue {
  try {
    const q = JSON.parse(sessionStorage.getItem(key) || "null");
    if (
      Array.isArray(q?.ids) &&
      q.ids.every((v: unknown) => typeof v === "string") &&
      q.ids.includes(q.active)
    )
      return { ids: q.ids, active: q.active, action: 0 };
  } catch {}
  return empty;
}
export function useMusic(
  profile: number,
  items: Item[] | undefined,
  video: boolean,
  heard: (i: Item) => void,
) {
  const key = "cineorbe.queue." + profile;
  const audio = useRef<HTMLAudioElement>(null);
  const [q, set] = useState(() => restore(key));
  const catalog = useMemo(
    () => new Map(items?.filter((i) => i.meta?.music).map((i) => [i.id, i])),
    [items],
  );
  const queue = useMemo(
    () => q.ids.map((id) => catalog.get(id)).filter((i): i is Item => !!i),
    [q.ids, catalog],
  );
  const active = catalog.get(q.active);
  useEffect(() => {
    if (!items) return;
    if (!active && q.ids.length) {
      set(empty);
      return;
    }
    try {
      sessionStorage.setItem(
        key,
        JSON.stringify({ ids: queue.map((i) => i.id), active: q.active }),
      );
    } catch {}
  }, [items, queue, active, key, q]);
  function start(list: Item[], at = 0) {
    if (!list[at]) return;
    set((old) => ({
      ids: list.map((i) => i.id),
      active: list[at].id,
      action: old.action + 1,
    }));
  }
  function add(i: Item) {
    if (!active) {
      start([i]);
      return;
    }
    set((old) =>
      old.ids.includes(i.id) ? old : { ...old, ids: [...old.ids, i.id] },
    );
  }
  function revise(list: Item[]) {
    set((old) => ({ ...old, ids: list.map((i) => i.id) }));
  }
  return {
    active,
    queue,
    start,
    add,
    pause: () => audio.current?.pause(),
    player: active ? (
      <MiniPlayer
        {...{ audio, queue, active, start, revise, video, heard }}
        storage={key + ".position"}
        action={q.action}
        close={() => set(empty)}
      />
    ) : null,
  };
}
function MiniPlayer({
  storage,
  audio,
  queue,
  active,
  start,
  revise,
  video,
  action,
  close,
  heard,
}: {
  audio: React.RefObject<HTMLAudioElement | null>;
  queue: Item[];
  active: Item;
  start: (list: Item[], n: number) => void;
  revise: (list: Item[]) => void;
  video: boolean;
  storage: string;
  action: number;
  close: () => void;
  heard: (i: Item) => void;
}) {
  const [paused, pause] = useState(true),
    [seconds, seek] = useState(0),
    [loop, repeat] = useState(false),
    [error, fail] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const played = useRef(false);
  const index = queue.findIndex((i) => i.id === active.id);
  const duration = active.meta?.seconds || 0;
  const [page, paginate] = useState<number | null>(null);
  const offset =
    page == null ? 0 : Math.min(page, Math.floor((queue.length - 1) / 60)) * 60;
  function openQueue() {
    paginate(Math.floor(index / 60));
    dialog.current?.showModal();
  }
  function resume() {
    audio.current?.play().catch((e) => {
      if (e.name !== "AbortError")
        fail("Pulsa reproducir o comprueba el formato del archivo.");
    });
  }
  function step(n: number) {
    const next = index + n;
    if (next >= 0 && next < queue.length) start(queue, next);
    else if (loop) start(queue, n > 0 ? 0 : queue.length - 1);
  }
  useEffect(() => {
    const el = audio.current!;
    fail("");
    seek(0);
    played.current = false;
    el.src = "/media/" + active.id + "/video";
    function restorePosition() {
      if (action) return;
      try {
        const saved = JSON.parse(sessionStorage.getItem(storage) || "null");
        if (
          saved?.id === active.id &&
          saved.time > 0 &&
          saved.time < el.duration - 1
        )
          el.currentTime = saved.time;
      } catch {}
    }
    function savePosition() {
      if (!el.readyState) return;
      try {
        sessionStorage.setItem(
          storage,
          JSON.stringify({
            id: active.id,
            time: el.ended ? 0 : el.currentTime,
          }),
        );
      } catch {}
    }
    el.addEventListener("loadedmetadata", restorePosition);
    el.addEventListener("pause", savePosition);
    window.addEventListener("pagehide", savePosition);
    if (action) resume();
    return () => {
      savePosition();
      window.removeEventListener("pagehide", savePosition);
      el.removeEventListener("pause", savePosition);
      el.removeEventListener("loadedmetadata", restorePosition);
      el.pause();
      el.removeAttribute("src");
      el.load();
    };
  }, [active.id, action, storage]);
  useEffect(() => {
    if (!navigator.mediaSession || !window.MediaMetadata || video) return;
    const session = navigator.mediaSession;
    session.metadata = new MediaMetadata({
      title: active.title,
      artist: artist(active),
      album: album(active),
      artwork: active.poster ? [{ src: imageUrl(active, "poster") }] : [],
    });
    function bind(
      key: MediaSessionAction,
      handler: MediaSessionActionHandler | null,
    ) {
      try {
        session.setActionHandler(key, handler);
      } catch {
        /* Optional transport keys vary by browser. */
      }
    }
    bind("nexttrack", () => step(1));
    bind("previoustrack", () => step(-1));
    return () => {
      session.metadata = null;
      bind("nexttrack", null);
      bind("previoustrack", null);
    };
  }, [active, queue, loop, video]);
  function move(n: number, by: number) {
    const list = [...queue];
    const [i] = list.splice(n, 1);
    if (by) list.splice(n + by, 0, i);
    revise(list);
  }
  return (
    <aside
      className="musicDock"
      hidden={video}
      aria-label="Reproductor de música"
    >
      <audio
        ref={audio}
        onPause={() => pause(true)}
        onTimeUpdate={(e) => seek(e.currentTarget.currentTime)}
        onError={(e) => {
          if (e.currentTarget.hasAttribute("src"))
            fail("No se pudo abrir esta pista.");
        }}
        onPlaying={() => {
          pause(false);
          fail("");
          if (!played.current) {
            played.current = true;
            heard(active);
          }
        }}
        onEnded={() => step(1)}
      />
      {error && <div role="status">{error}</div>}
      <Cover item={active} />
      <button className="trackText" onClick={openQueue}>
        <b>{active.title}</b>
        <span>{artist(active)}</span>
      </button>
      <button
        aria-label="Pista anterior"
        disabled={!index && !loop}
        onClick={() => step(-1)}
      >
        <SkipBack />
      </button>
      <button
        className="primary"
        aria-label={paused ? "Reproducir música" : "Pausar música"}
        onClick={() => (paused ? resume() : audio.current?.pause())}
      >
        {paused ? <Play /> : <Pause />}
      </button>
      <button
        aria-label="Pista siguiente"
        disabled={index === queue.length - 1 && !loop}
        onClick={() => step(1)}
      >
        <SkipForward />
      </button>
      <input
        aria-label="Posición de la pista"
        type="range"
        min="0"
        step="0.1"
        max={Math.max(duration, seconds)}
        value={seconds}
        onChange={(e) => (audio.current!.currentTime = +e.currentTarget.value)}
      />
      <time>
        {time(seconds)} / {time(duration)}
      </time>
      <button
        aria-label="Repetir cola"
        aria-pressed={loop}
        onClick={() => repeat(!loop)}
      >
        <Repeat />
      </button>
      <CastButton media={audio} />
      <button aria-label="Abrir cola" onClick={openQueue}>
        <ListMusic />
      </button>
      <button aria-label="Cerrar reproductor de música" onClick={close}>
        <X />
      </button>
      <dialog
        className="queueDialog"
        onClose={() => paginate(null)}
        ref={dialog}
        aria-label="Cola de reproducción"
      >
        <button
          aria-label="Cerrar cola"
          onClick={() => dialog.current?.close()}
        >
          <X />
        </button>
        <h2>
          Cola · {index + 1} de {queue.length}
        </h2>
        {offset > 0 && (
          <button onClick={() => paginate(offset / 60 - 1)}>Anteriores</button>
        )}
        {page != null &&
          queue.slice(offset, offset + 60).map((i, k) => {
            const n = offset + k;
            return (
              <div className="trackRow" key={i.id}>
                <button
                  className="trackText"
                  aria-current={n === index}
                  onClick={() => start(queue, n)}
                >
                  <b>{i.title}</b>
                  <span>{artist(i)}</span>
                </button>
                <button
                  aria-label={"Subir " + i.title}
                  disabled={!n}
                  onClick={() => move(n, -1)}
                >
                  <ArrowUp />
                </button>
                <button
                  aria-label={"Bajar " + i.title}
                  disabled={n === queue.length - 1}
                  onClick={() => move(n, 1)}
                >
                  <ArrowDown />
                </button>
                <button
                  aria-label={"Quitar " + i.title}
                  disabled={n === index}
                  onClick={() => move(n, 0)}
                >
                  <X />
                </button>
              </div>
            );
          })}
        {offset + 60 < queue.length && (
          <button onClick={() => paginate(offset / 60 + 1)}>Siguientes</button>
        )}
      </dialog>
    </aside>
  );
}

const lists = [
  "Todas",
  "Favoritas",
  "Sin escuchar",
  "Últimas escuchas",
  "Recién añadidas",
];
const collator = new Intl.Collator("es", { numeric: true });
export function MusicLibrary({
  tracks,
  music,
  favorite,
  inspect,
}: {
  tracks: Item[];
  music: ReturnType<typeof useMusic>;
  favorite: (i: Item) => void;
  inspect: (id: string) => void;
}) {
  const [mode, select] = useState(0),
    [chosen, pick] = useState(""),
    [singer, choose] = useState(""),
    [limit, more] = useState(60);
  const artists = [...new Set(tracks.map(artist))].sort(collator.compare);
  const albums = new Map<string, Item>();
  for (const i of tracks)
    if (!singer || artist(i) === singer) albums.set(albumKey(i), i);
  const selection = tracks
    .filter(
      (i) =>
        (!singer || artist(i) === singer) &&
        (!chosen || albumKey(i) === chosen) &&
        [true, i.favorite, !i.updated, i.updated > 0, true][mode],
    )
    .sort((a, b) =>
      mode === 3
        ? b.updated - a.updated
        : mode === 4
          ? b.added - a.added
          : collator.compare(albumKey(a), albumKey(b)) ||
            (a.meta?.disc || 1) - (b.meta?.disc || 1) ||
            (a.meta?.track || 0) - (b.meta?.track || 0) ||
            collator.compare(a.title, b.title),
    );
  const playing = mode >= 3 ? selection.slice(0, 50) : selection;
  function shuffle() {
    const list = [...playing];
    for (let n = list.length - 1; n > 0; n--) {
      const k = Math.floor(Math.random() * (n + 1));
      [list[n], list[k]] = [list[k], list[n]];
    }
    music.start(list);
  }
  return (
    <section className="musicLibrary">
      <div className="musicHead">
        <div>
          <small>Tu biblioteca · {albums.size} álbumes</small>
          <h1>Música</h1>
        </div>
        <div className="actions">
          <button
            className="primary"
            disabled={!playing.length}
            onClick={() => music.start(playing)}
          >
            <Play size={18} />
            Reproducir todo
          </button>
          <button disabled={!playing.length} onClick={shuffle}>
            <Shuffle size={18} />
            Aleatorio
          </button>
        </div>
      </div>
      {!tracks.length && (
        <p>Revisa los filtros o el montaje de solo lectura en /media/Musica.</p>
      )}
      <div className="albumRail">
        {[...albums.entries()].slice(0, 36).map(([id, i]) => (
          <button
            key={id}
            aria-pressed={chosen === id}
            onClick={() => {
              pick(chosen === id ? "" : id);
              more(60);
            }}
          >
            <Cover item={i} />
            <b>{album(i)}</b>
            <span>{i.meta?.albumArtist || artist(i)}</span>
          </button>
        ))}
      </div>
      <div className="musicChoices">
        <select
          aria-label="Artista"
          value={singer}
          onChange={(e) => {
            choose(e.target.value);
            pick("");
            more(60);
          }}
        >
          <option value="">Todos los artistas</option>
          {artists.map((a) => (
            <option key={a}>{a}</option>
          ))}
        </select>
        <select
          aria-label="Álbum"
          value={chosen}
          onChange={(e) => {
            pick(e.target.value);
            more(60);
          }}
        >
          <option value="">Todos los álbumes</option>
          {[...albums].map(([key, i]) => (
            <option key={key} value={key}>
              {album(i)} · {i.meta?.albumArtist || artist(i)}
            </option>
          ))}
        </select>
        {lists.map((l, n) => (
          <button
            key={l}
            aria-pressed={n === mode}
            onClick={() => {
              select(n);
              more(60);
            }}
          >
            {l}
          </button>
        ))}
      </div>
      <h2 className="heading">
        Canciones <span>{playing.length}</span>
      </h2>
      {!playing.length && !!tracks.length && (
        <p>No hay canciones en esta selección.</p>
      )}
      {playing.slice(0, limit).map((i, n) => (
        <div className="trackRow" key={i.id}>
          <Cover item={i} />
          <button
            className="trackText"
            aria-current={music.active?.id === i.id}
            onClick={() => music.start(playing, n)}
          >
            <b>{i.title}</b>
            <span>
              {artist(i)} · {album(i)}
            </span>
          </button>
          <time>{time(i.meta?.seconds || 0)}</time>
          <button
            aria-pressed={i.favorite}
            aria-label={"Favorito " + i.title}
            onClick={() => favorite(i)}
          >
            <Heart fill={i.favorite ? "currentColor" : "none"} />
          </button>
          <button
            aria-label={"Añadir a la cola " + i.title}
            disabled={music.queue.some((q) => q.id === i.id)}
            onClick={() => music.add(i)}
          >
            <ListPlus />
          </button>
          <button
            aria-label={"Ficha de " + i.title}
            onClick={() => inspect(i.id)}
          >
            <Info />
          </button>
        </div>
      ))}
      {playing.length > limit && (
        <button onClick={() => more(limit + 60)}>Ver más canciones</button>
      )}
    </section>
  );
}
