import { Family, KidsHome } from "./family";
import { matchesLanguage, type Options } from "./experience";
import { Filmography, Trailer } from "./discover";
import { MusicLibrary, useMusic, CastButton } from "./music";
import { Editor, Sagas, imageUrl, Review, VerifyCopy } from "./editor";
import {
  Credits,
  Suggestions,
  matches,
  ranked,
  fields,
  type Field,
  type Role,
} from "./discover";
import {
  usePreferences,
  Transport,
  Guidance,
  type Markers,
} from "./experience";
import { Access } from "./accounts";
import {
  Music,
  House,
  Film,
  Tv,
  History,
  ListVideo,
  Play,
  Pause,
  Heart,
  Info,
  ChevronLeft,
  ChevronRight,
  Search,
  RefreshCw,
  X,
} from "lucide-react";
import { Party } from "./extras";
import React, { useState, useEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import Hls from "hls.js";
export type Item = {
  age: number | null;
  markers?: Markers;
  id: string;
  filename: string;
  lists: string[];
  trend: number;
  external?: string;
  edits?: Record<string, string>;
  art?: Record<string, string>;
  root: string;
  library: string;
  kind: string;
  added: number;
  favorite: boolean;
  title: string;
  folder: string;
  time: number;
  updated: number;
  poster: boolean;
  subs: boolean;
  meta?: {
    sample?: string;
    size: number;
    music: boolean;
    artist?: string;
    albumArtist?: string;
    disc?: number;
    track?: number;
    album?: string;
    saga?: string;
    identity?: string;
    logo: boolean;
    seasonCover: boolean;
    showPlot?: string;
    directors?: string[];
    cast?: string[];
    characters?: Record<string, string>;
    studios?: string[];
    trailer?: string;
    matched?: boolean;
    seconds: number;
    genres?: string[];
    year?: string;
    codec?: string;
    hdr?: string;
    width?: number;
    review?: string;
    height?: number;
    audio: string[];
    overview?: string;
    backdrop?: boolean;
    series?: string;
    season?: number;
    episode?: number;
  };
};
function Player({
  preferences,
  item: i,
  next,
  playNext,
  close,
  profile,
}: {
  preferences: Options;
  next?: Item;
  playNext: () => void;
  profile: number;
  item: Item & { marks?: number[] };
  close: () => void;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const [audio, setAudio] = useState(0),
    [status, setStatus] = useState(""),
    [url, setUrl] = useState(
      preferences.audioLang ? "" : "/media/" + i.id + "/video",
    );
  type Tracks = {
    markers: Markers;
    audio: string[];
    subtitles: { key: string; label: string }[];
    copy: boolean;
  };
  const [tracks, setTracks] = useState<Tracks>();
  const [subtitle, caption] = useState(
    i.subs && !preferences.subLang ? "local" : "",
  );
  const [advance, setAdvance] = useState(preferences.autoplay);
  const [setting, quality] = useState("auto");
  const [resolution, setResolution] = useState(0);
  const mode = url.includes("-auto/")
    ? "Adaptativa"
    : url.includes("-copy/")
      ? "Direct Stream"
      : url.endsWith("m3u8")
        ? "HLS"
        : "Direct Play";
  const client = useRef(Math.random().toString(36).slice(2));
  const fallback = useRef(false);
  useEffect(() => {
    fetch("/api/tracks/" + i.id)
      .then((r) => (r.ok ? r.json() : undefined))
      .catch(() => undefined)
      .then((info: Tracks | undefined) => {
        if (stopped.current) return;
        setTracks(info);
        const sub = info?.subtitles.find((t) =>
          matchesLanguage(
            t.label.startsWith(i.filename.replace(/\.[^.]+$/, "") + ".")
              ? t.label.slice(i.filename.lastIndexOf(".") + 1)
              : t.label,
            preferences.subLang,
          ),
        );
        if (sub) caption(sub.key);
        if (!preferences.audioLang) return;
        const n =
          info?.audio.findIndex((label) =>
            matchesLanguage(label, preferences.audioLang),
          ) ?? -1;
        if (n > 0) {
          setAudio(n);
          const choice = info?.copy ? "copy" : "auto";
          quality(choice);
          convert(choice, n);
        } else setUrl("/media/" + i.id + "/video");
      });
  }, []);
  function report(stop = false) {
    const v = video.current;
    fetch("/api/live/" + i.id, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client: client.current,
        mode,
        stop,
        seconds: v?.currentTime,
        paused: v?.paused,
        height: v?.videoHeight,
      }),
      keepalive: stop,
    }).catch(() => {});
  }
  useEffect(() => {
    const timer = setInterval(() => {
      if (!video.current?.ended) report();
    }, 5000);
    const leave = () => report(true);
    window.addEventListener("pagehide", leave);
    return () => {
      clearInterval(timer);
      window.removeEventListener("pagehide", leave);
      leave();
    };
  }, [url]);
  useEffect(() => {
    const track = video.current?.querySelector("track");
    if (track) track.track.mode = "showing";
  }, [subtitle, url]);
  const resume = useRef(i.time);
  const stopped = useRef(false);
  useEffect(
    () => () => {
      stopped.current = true;
    },
    [],
  );
  const lastSent = useRef(i.time);
  function save() {
    const v = video.current;
    if (v?.readyState && v.currentTime > 0) {
      resume.current = v.ended ? 0 : v.currentTime;
      const position = resume.current;
      if (position === lastSent.current) return;
      lastSent.current = position;
      fetch("/api/progress/" + i.id + "?profile=" + profile, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(resume.current),
        keepalive: true,
      })
        .then((r) => {
          if (!r.ok) throw Error();
        })
        .catch(() => {
          if (lastSent.current === position) {
            lastSent.current = -1;
            setStatus("No se guardó el progreso. Comprueba tu sesión.");
          }
        });
    }
  }
  useEffect(() => {
    const v = video.current!;
    if (!url) return;
    let h: Hls | undefined;
    if (url.endsWith("m3u8") && Hls.isSupported()) {
      h = new Hls({
        startPosition: resume.current,
        capLevelToPlayerSize: true,
        backBufferLength: 30,
        maxBufferLength: 24,
        abrEwmaDefaultEstimate: (
          navigator as Navigator & { connection?: { saveData: boolean } }
        ).connection?.saveData
          ? 650000
          : 1500000,
      });
      h.on(Hls.Events.ERROR, (_, info) => {
        if (info.fatal)
          setStatus("No se pudo reproducir HLS. Puedes volver al original.");
      });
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
  async function convert(choice = setting, track = audio) {
    const height = Number(choice) || 0;
    const mode = choice === "copy" || choice === "auto" ? choice : "fixed";
    video.current?.pause();
    save();
    setStatus("Preparando los primeros segundos…");
    try {
      const r = await fetch("/api/convert/" + i.id + "/" + track, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ height, mode }),
      });
      if (!r.ok)
        throw Error(
          r.status === 429 ? "Servidor ocupado" : "No se pudo convertir",
        );
      const manifest = await r.json();
      // An EVENT playlist grows as FFmpeg encodes. Wait for a saved seek point.
      const seekList =
        mode === "auto"
          ? manifest.replace("index.m3u8", "v360.m3u8")
          : manifest;
      while (resume.current > 0 && !stopped.current) {
        const playlist = await fetch(seekList);
        if (!playlist.ok) throw Error("La conversión se interrumpió.");
        const body = await playlist.text();
        const available = Array.from(
          body.matchAll(/#EXTINF:([0-9.]+)/g),
        ).reduce((sum, m) => sum + Number(m[1]), 0);
        if (body.includes("#EXT-X-ENDLIST") || available > resume.current + 1)
          break;
        setStatus(
          "Preparando tu posición · " +
            Math.floor((available / resume.current) * 100) +
            " %",
        );
        await new Promise((resolve) => setTimeout(resolve, 1500));
      }
      if (stopped.current) return;
      if (url === manifest) video.current?.play().catch(() => {});
      setUrl(manifest);
      setStatus("");
    } catch (e) {
      if (!url) {
        setAudio(0);
        setUrl("/media/" + i.id + "/video");
      }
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
      <div className="nowPlaying">
        <Party video={video} item={i.id} />
        <small>{i.meta?.series || "En reproducción"}</small>
        <h2>{i.title}</h2>
      </div>
      <div
        className="theater"
        style={{ "--still": "url(" + artwork(i) + ")" } as React.CSSProperties}
      >
        <video
          ref={video}
          style={
            {
              "--cue-color": preferences.yellow ? "#ffe35c" : "white",
              "--cue-bg": preferences.solid ? "black" : "#0009",
              "--cue-size": preferences.cueSize + "%",
            } as React.CSSProperties
          }
          autoPlay
          playsInline
          onLoadedMetadata={() => {
            video.current!.currentTime = resume.current;
          }}
          onPlaying={() => report()}
          onResize={(e) => setResolution(e.currentTarget.videoHeight)}
          onPause={() => {
            save();
            report();
          }}
          onEnded={() => {
            save();
            report(true);
            if (next && advance) playNext();
          }}
          onError={async () => {
            if (i.meta?.music) {
              setStatus("Audio no compatible con este navegador");
              return;
            }
            if (mode !== "Direct Play" || fallback.current) {
              setStatus("Prueba otra calidad o vuelve al original.");
              return;
            }
            fallback.current = true;
            const info =
              tracks ||
              (await fetch("/api/tracks/" + i.id)
                .then((r) => r.json())
                .catch(() => null));
            if (!stopped.current) convert(info?.copy ? "copy" : "auto");
          }}
        >
          {subtitle && (
            <track
              key={subtitle}
              default
              kind="subtitles"
              label={
                tracks?.subtitles.find((t) => t.key === subtitle)?.label ||
                "Local"
              }
              src={
                subtitle === "local"
                  ? "/media/" + i.id + "/subs"
                  : "/api/subtitles/" + i.id + "/" + subtitle
              }
              onError={() => setStatus("No se pudo cargar el subtítulo")}
            />
          )}
        </video>
        <Transport
          initialMarks={i.marks || []}
          video={video}
          previewId={i.meta?.music ? undefined : i.id}
          upcoming={next && advance ? next.title : undefined}
          cancel={() => setAdvance(false)}
          playNext={() => {
            save();
            playNext();
          }}
          markers={{ ...tracks?.markers, ...i.markers }}
          duration={i.meta?.seconds || 0}
        />
      </div>
      {next && (
        <button
          className="primary"
          onClick={() => {
            save();
            playNext();
          }}
        >
          Siguiente · {next.title}
        </button>
      )}
      <p>{i.meta?.overview}</p>
      {!i.meta?.music && (
        <div className="play-settings">
          <CastButton media={video} />
          <strong>
            {mode}
            {resolution ? " · " + resolution + "p" : ""}
          </strong>
          <label>
            Subtítulos
            <select value={subtitle} onChange={(e) => caption(e.target.value)}>
              <option value="">Desactivados</option>
              {i.subs && <option value="local">WebVTT local</option>}
              {tracks?.subtitles
                .filter(
                  (t) =>
                    !i.subs ||
                    t.label !== i.filename.replace(/\.[^.]+$/, ".vtt"),
                )
                .map((t) => (
                  <option key={t.key} value={t.key}>
                    {t.label}
                  </option>
                ))}
            </select>
          </label>
          <label>
            Audio
            <select value={audio} onChange={(e) => setAudio(+e.target.value)}>
              {(tracks?.audio || i.meta?.audio || ["Original"]).map(
                (name, n) => (
                  <option key={n} value={n}>
                    {n + 1} · {name}
                  </option>
                ),
              )}
            </select>
          </label>
          <label>
            Calidad
            <select value={setting} onChange={(e) => quality(e.target.value)}>
              <option value="auto">Adaptativa</option>
              {tracks?.copy && (
                <option value="copy">Direct Stream · conservar vídeo</option>
              )}
              <option value="0">HLS · resolución original</option>
              {[
                [1080, "5,5"],
                [720, "2,8"],
                [480, "1,2"],
                [360, "0,7"],
              ].map(([n, rate]) => (
                <option key={n} value={n}>
                  Hasta {n}p · {rate} Mb/s
                </option>
              ))}
            </select>
          </label>
          <button
            className="primary"
            disabled={status.startsWith("Preparando")}
            onClick={() => convert()}
          >
            Aplicar audio y calidad
          </button>
          {url.endsWith("m3u8") && (
            <button
              onClick={() => {
                save();
                setAudio(0);
                setUrl("/media/" + i.id + "/video");
                setStatus("");
              }}
            >
              Volver al original
            </button>
          )}
        </div>
      )}
      <span role="status">{status}</span>
    </section>
  );
}
const icons = [House, Film, Tv, ListVideo, History, Heart, Music];
const tabs = [
  "Inicio",
  "Películas",
  "Series",
  "Continuar viendo",
  "Historial",
  "Favoritos",
  "Música",
];
function App() {
  return (
    <Access>
      {(profile, controls, open, kidName) => (
        <Library
          key={profile}
          kidName={kidName}
          profile={profile}
          controls={controls}
          open={open}
        />
      )}
    </Access>
  );
}
function details(i: Item) {
  const mins = Math.ceil((i.meta?.seconds || 0) / 60);
  return [
    i.meta?.music
      ? i.meta.artist || "Música"
      : series(i)
        ? i.meta?.episode != null
          ? "T" + i.meta.season + " · E" + i.meta.episode
          : "Serie"
        : i.kind === "personal"
          ? "Vídeo"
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
function artwork(item: Item) {
  return item.meta?.backdrop
    ? imageUrl(item, "wide")
    : item.poster
      ? imageUrl(item, "poster")
      : "/hills.svg";
}
function Hero({
  entries,
  play,
  inspect,
}: {
  entries: Item[];
  play: (i: Item) => void;
  inspect: (id: string) => void;
}) {
  const [index, go] = useState(0);
  const [paused, pause] = useState(
    () => matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  const hero = useRef<HTMLDivElement>(null);
  const start = useRef<number | null>(null);
  useEffect(() => {
    if (paused || entries.length < 2) return;
    const timer = setInterval(() => {
      if (
        !document.hidden &&
        !document.querySelector("dialog[open]") &&
        !hero.current?.matches(":hover,:focus-within")
      )
        go((n) => (n + 1) % entries.length);
    }, 9000);
    return () => clearInterval(timer);
  }, [paused, entries.length]);
  const pos = index % entries.length;
  const item = entries[pos];
  const image = artwork(item);
  function move(delta: number) {
    go((pos + entries.length + delta) % entries.length);
  }
  const action = (
    <button className="primary" onClick={() => play(item)}>
      <Play size={19} fill="currentColor" />
      {item.time ? "Continuar" : "Reproducir"}
    </button>
  );
  return (
    <div
      className="hero"
      ref={hero}
      aria-label="Destacados"
      role="region"
      onTouchStart={(e) => (start.current = e.touches[0].clientX)}
      onTouchEnd={(e) => {
        if (start.current !== null) {
          const dx = e.changedTouches[0].clientX - start.current;
          if (Math.abs(dx) > 70) move(dx < 0 ? 1 : -1);
        }
        start.current = null;
      }}
      onKeyDown={(e) => {
        if (document.body.classList.contains("tv")) return;
        if (e.key === "ArrowLeft") move(-1);
        if (e.key === "ArrowRight") move(1);
      }}
    >
      <div
        key={image}
        className={paused ? "scene" : "scene moving"}
        style={{ backgroundImage: "url(" + image + ")" }}
      />
      <div
        className="feature"
        key={item.id}
        aria-live={paused ? "polite" : "off"}
      >
        <small>Destacado · {item.library}</small>
        <h1>
          {item.meta?.logo ? (
            <img
              className="heroLogo"
              src={imageUrl(item, "logo")}
              alt={item.meta?.series || item.title}
            />
          ) : (
            item.meta?.series || item.title
          )}
        </h1>
        <div className="facts">
          {[
            item.meta?.year,
            details(item),
            ...(item.meta?.genres || []).slice(0, 2),
          ]
            .filter(Boolean)
            .join("   ·   ")}
        </div>
        {(item.meta?.showPlot || item.meta?.overview) && (
          <p>{item.meta?.showPlot || item.meta?.overview}</p>
        )}
        <div className="actions">
          {action}
          <button onClick={() => inspect(item.id)}>
            <Info size={19} />
            Más información
          </button>
        </div>
      </div>
      {entries.length > 1 && (
        <div className="switcher">
          <button
            aria-label={paused ? "Activar carrusel" : "Pausar carrusel"}
            onClick={(e) => {
              pause(!paused);
              if (paused && e.detail) e.currentTarget.blur();
            }}
          >
            {paused ? <Play /> : <Pause />}
          </button>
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
function series(i: Item) {
  return !i.meta?.music && (i.kind === "series" || !!i.meta?.series);
}
function showKey(i: Item) {
  return JSON.stringify([
    i.library,
    i.meta?.identity || i.meta?.series || i.folder || i.title,
  ]);
}
function episodes(i: Item, items: Item[]) {
  return series(i)
    ? items
        .filter((v) => series(v) && showKey(v) === showKey(i))
        .sort(
          (a, b) =>
            (a.meta?.season || 0) - (b.meta?.season || 0) ||
            (a.meta?.episode || 0) - (b.meta?.episode || 0) ||
            titleOrder.compare(a.title, b.title),
        )
    : [];
}
function qualityLabel(i: Item) {
  const w = i.meta?.width || 0,
    h = i.meta?.height || 0;
  return w >= 3800 || h >= 2100
    ? "4K"
    : w >= 1920 || h >= 1080
      ? "1080p"
      : h
        ? h + "p"
        : "";
}
function versionKey(i: Item) {
  if (series(i)) return showKey(i);
  if (!i.meta || i.meta.music || i.kind === "personal") return i.id;
  return JSON.stringify([
    i.library,
    i.meta.identity || [i.title.toLowerCase(), i.meta.year],
  ]);
}
function collections(i: Item) {
  return [
    ...(!i.meta?.music && i.kind !== "personal"
      ? [
          ...(!i.updated && !i.time ? ["Descubre · Sin empezar"] : []),
          ...(i.meta?.trailer ? ["Descubre · Con tráiler"] : []),
          ...(i.favorite && !i.updated && !i.time
            ? ["Descubre · Favoritos pendientes"]
            : []),
          ...(!series(i) &&
          i.meta &&
          i.meta.seconds > 0 &&
          i.meta.seconds <= 5400
            ? ["Descubre · Cine de hasta 90 minutos"]
            : []),
        ]
      : []),
    ...i.lists.map((l) => "Lista · " + l),
    ...(i.meta?.saga ? ["Saga · " + i.meta.saga] : []),
  ];
}
function collapse(list: Item[]) {
  const seen = new Set<string>();
  return list.filter((i) => {
    const key = versionKey(i);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
const titleOrder = new Intl.Collator("es", { numeric: true });
function Shelf({
  label,
  entries,
  rail = false,
  group = false,
  select,
}: {
  label: string;
  entries: Item[];
  rail?: boolean;
  group?: boolean;
  select: (i: Item) => void;
}) {
  const row = useRef<HTMLDivElement>(null);
  const chunk = rail ? 48 : 96;
  const [limit, extend] = useState(chunk);
  if (!entries.length) return null;
  function scroll(direction: number) {
    row.current?.scrollBy({
      left: direction * row.current.clientWidth * 0.8,
      behavior: matchMedia("(prefers-reduced-motion: reduce)").matches
        ? "instant"
        : "smooth",
    });
  }
  return (
    <section className="shelf">
      <div className="heading">
        {label}
        <span>{entries.length}</span>
        {rail && entries.length > 1 && (
          <div className="arrows">
            <button
              aria-label={"Anterior en " + label}
              onClick={() => scroll(-1)}
            >
              <ChevronLeft />
            </button>
            <button
              aria-label={"Siguiente en " + label}
              onClick={() => scroll(1)}
            >
              <ChevronRight />
            </button>
          </div>
        )}
      </div>
      <div
        ref={row}
        className={"grid " + (rail ? "rail" : "")}
        onKeyDown={(e) => {
          if (!rail || document.body.classList.contains("tv")) return;
          const current = e.target as HTMLElement;
          const next =
            e.key === "ArrowRight"
              ? current.nextElementSibling
              : e.key === "ArrowLeft"
                ? current.previousElementSibling
                : null;
          if (next instanceof HTMLElement) {
            e.preventDefault();
            next.focus({ preventScroll: true });
            next.scrollIntoView({ block: "nearest", inline: "nearest" });
          }
        }}
      >
        {entries.slice(0, limit).map((i) => (
          <button key={i.id} onClick={() => select(i)}>
            <div className="cover">
              {i.poster && (
                <img
                  loading="lazy"
                  onLoad={(e) =>
                    e.currentTarget.classList.toggle(
                      "landscape",
                      e.currentTarget.naturalWidth >
                        e.currentTarget.naturalHeight,
                    )
                  }
                  onError={(e) => (e.currentTarget.hidden = true)}
                  alt=""
                  src={imageUrl(i, "poster")}
                />
              )}
              <div className="coverTitle">
                {group && series(i) ? i.meta?.series || i.title : i.title}
              </div>
              {(i.meta?.height || 0) >= 720 && (
                <span className="qualityBadge">
                  {[qualityLabel(i), i.meta?.hdr].filter(Boolean).join(" · ")}
                </span>
              )}
              {i.favorite && (
                <Heart className="heart" size={21} fill="var(--red)" />
              )}
              <Info className="hoverPlay" />
              {i.time > 0 && (
                <progress value={i.time} max={i.meta?.seconds || i.time} />
              )}
            </div>
            {group && series(i) ? i.meta?.series || i.title : i.title}
            <footer>
              {group && series(i) ? "Serie · " + i.library : details(i)}
            </footer>
          </button>
        ))}
        {limit < entries.length && (
          <button
            className="moreTitles"
            onClick={() => {
              extend(limit + chunk);
              requestAnimationFrame(() => {
                const card = row.current?.children[limit] as
                  HTMLElement | undefined;
                card?.focus({ preventScroll: true });
                card?.scrollIntoView({ block: "nearest", inline: "start" });
              });
            }}
          >
            Ver más · {entries.length - limit} restantes
          </button>
        )}
      </div>
    </section>
  );
}
function TitleSheet({
  explore,
  admin,
  update,
  pick,
  item,
  items,
  play,
  close,
  favorite,
}: {
  explore: (k: Role, v: string) => void;
  admin: boolean;
  update: () => Promise<void>;
  pick: (id: string) => void;
  item: Item;
  items: Item[];
  play: (i: Item) => void;
  close: () => void;
  favorite: (i: Item) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const list = episodes(item, items);
  const versions = list.length
    ? []
    : items
        .filter((i) => versionKey(i) === versionKey(item))
        .sort(
          (a, b) =>
            (b.meta?.width || 0) - (a.meta?.width || 0) ||
            (b.meta?.height || 0) - (a.meta?.height || 0),
        );
  const [message, setMessage] = useState("");
  async function edit(i: Item, data: object) {
    const r = await fetch("/api/items/" + i.id, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    }).catch(() => null);
    setMessage(
      !r?.ok
        ? "No se pudo guardar. Revisa los datos."
        : "external" in data
          ? "Corrección guardada. El análisis actualizará la ficha."
          : "Guardado",
    );
    if (r?.ok) await update();
    return !!r?.ok;
  }
  function watched(i: Item) {
    const seen = i.updated > 0 && !i.time;
    return (
      <button onClick={() => edit(i, { watched: !seen })}>
        {seen ? "Marcar como no visto" : "Marcar como visto"}
      </button>
    );
  }
  const [season, change] = useState(item.meta?.season ?? 1);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  const chosen = list.filter((i) => (i.meta?.season ?? 1) === season);
  const target = chosen.find((i) => i.id === item.id) || chosen[0] || item;
  const nums = new Set(chosen.map((i) => i.meta?.episode || 0));
  const gaps = season
    ? Array.from(
        { length: Math.min(2000, Math.max(0, ...nums)) },
        (_, n) => n + 1,
      ).filter((n) => !nums.has(n))
    : [];
  const m = item.meta;
  const related = ranked(collapse(items), [item], versionKey, false);

  const cover = chosen.find((i) => i.meta?.seasonCover);
  const copies = items.filter(
    (i) =>
      i.id !== item.id &&
      m?.sample &&
      i.meta?.sample === m.sample &&
      i.meta?.size === m.size,
  );
  return (
    <dialog
      ref={dialog}
      className="sheet"
      aria-label={m?.series || item.title}
      onClose={close}
    >
      <div
        className="sheetScene"
        style={{ backgroundImage: "url(" + artwork(item) + ")" }}
      />
      <button className="close" aria-label="Cerrar ficha" onClick={close}>
        <X />
      </button>
      <div className="sheetBody">
        <div className="sheetIntro">
          <small>
            {item.library}
            {item.age != null ? " · " + item.age + "+" : ""}
          </small>
          <h2>{item.meta?.series || item.title}</h2>
          <p>
            {[
              item.meta?.year,
              ...(item.meta?.genres || []),
              item.meta?.height && item.meta.height + "p",
              item.meta?.codec?.toUpperCase(),
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
          {m?.logo && (
            <img className="mark" alt="" src={imageUrl(item, "logo")} />
          )}
          <p>{m?.showPlot || m?.overview}</p>
          {versions.length > 1 && (
            <select
              aria-label="Versión"
              value={item.id}
              onChange={(e) => pick(e.target.value)}
            >
              {versions.map((i) => (
                <option key={i.id} value={i.id}>
                  {[
                    qualityLabel(i),
                    i.meta?.hdr,
                    i.meta?.codec?.toUpperCase(),
                    i.meta?.size &&
                      (i.meta.size / 1073741824).toFixed(2) + " GiB",
                    i.folder + "/" + i.filename,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </option>
              ))}
            </select>
          )}
          {copies.length > 0 && (
            <details>
              <summary>Posibles duplicados · {copies.length}</summary>
              {copies.map((i) => (
                <div key={item.id + i.id}>
                  <p>
                    {i.folder}/{i.filename}
                  </p>
                  {admin && <VerifyCopy left={item.id} right={i.id} />}
                </div>
              ))}
            </details>
          )}
          <div className="actions">
            <button className="primary" onClick={() => play(target)}>
              <Play size={18} />
              {target.time ? "Continuar" : "Reproducir"}
            </button>
            <button
              aria-label="Favorito"
              aria-pressed={item.favorite}
              onClick={() => favorite(item)}
            >
              <Heart fill={item.favorite ? "var(--red)" : "none"} />
            </button>
          </div>
          {m?.trailer && <Trailer key={item.id + m.trailer} id={m.trailer} />}
        </div>
        {admin && (
          <details className="offline">
            <summary>Ver sin conexión</summary>
            <p>
              Guarda el original en el dispositivo. La copia seguirá allí
              después de cerrar sesión.
            </p>
            <a
              download={target.filename}
              href={"/media/" + target.id + "/video"}
            >
              Descargar {target.filename}
            </a>
          </details>
        )}
        <Credits item={item} explore={explore} />
        <div className="sheetExtra">
          {!list.length && watched(item)}
          {admin && !list.length && (
            <Guidance
              key={item.id}
              age={item.age}
              markers={item.markers}
              onSave={(d) => edit(item, d)}
            />
          )}
          {admin && !m?.music && item.kind !== "personal" && (
            <Editor item={item} update={update} edit={edit} />
          )}
          <details>
            <summary>Mi lista y colecciones</summary>
            {item.lists.map((l) => (
              <button
                key={l}
                onClick={() => edit(item, { collection: l, remove: true })}
              >
                {l} ×
              </button>
            ))}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                edit(item, {
                  collection: new FormData(e.currentTarget).get("collection"),
                });
              }}
            >
              <input
                aria-label="Colección"
                name="collection"
                required
                maxLength={60}
                defaultValue="Mi lista"
                list="saved"
              />
              <datalist id="saved">
                {[...new Set(items.flatMap((i) => i.lists))].map((l) => (
                  <option key={l}>{l}</option>
                ))}
              </datalist>
              <button>Añadir</button>
            </form>
          </details>
          <details>
            <summary>Créditos y archivo</summary>
            {[
              ["Saga", m?.saga],
              ["Álbum", m?.album],
              ["Archivo", item.folder + "/" + item.filename],
              ["ID", m?.identity],
            ].map(
              ([label, value]) =>
                value && (
                  <p key={label}>
                    {label} · {value}
                  </p>
                ),
            )}
            {admin && !m?.music && item.kind !== "personal" && (
              <form
                key={item.id + (item.external || "")}
                onSubmit={(e) => {
                  e.preventDefault();
                  edit(item, {
                    external: new FormData(e.currentTarget).get("external"),
                  });
                }}
              >
                <p>
                  Identificador de{" "}
                  {list.length ? "la serie para este episodio" : "la película"}.
                  Requiere TMDB_TOKEN. Déjalo vacío para volver a automático.
                </p>
                <input
                  name="external"
                  aria-label="Identificador"
                  defaultValue={item.external || ""}
                  pattern="(tmdb:|tt)[0-9]{1,12}"
                  placeholder="tmdb:123 o tt1234567"
                />
                <button>Corregir</button>
              </form>
            )}
            {m?.matched === false && (
              <p>
                {m.review === "ambiguo"
                  ? "Hay varias coincidencias. Selecciona el título correcto en el editor."
                  : "No se obtuvo una coincidencia en TMDB."}
              </p>
            )}
          </details>
          <small role="status">{message}</small>
          {list.length > 0 && (
            <>
              <select
                aria-label="Temporada"
                value={season}
                onChange={(e) => change(+e.target.value)}
              >
                {[...new Set(list.map((i) => i.meta?.season ?? 1))].map((s) => (
                  <option value={s} key={s}>
                    {s ? "Temporada " + s : "Especiales"}
                  </option>
                ))}
              </select>
              {cover && (
                <img
                  className="seasonArt"
                  alt=""
                  src={"/assets-media/" + cover.id + ".season.jpg"}
                />
              )}
              {!!gaps.length && <p>Faltan episodios · {gaps.join(", ")}</p>}
              {chosen.map((i) => (
                <div key={i.id}>
                  <button
                    className="episode"
                    key={i.id}
                    onClick={() => play(i)}
                  >
                    <Play size={16} />
                    <div>
                      {i.title}
                      <p>{i.meta?.overview}</p>
                      <footer>
                        {details(i)}{" "}
                        {i.time > 0
                          ? " · En curso"
                          : i.updated
                            ? " · Visto"
                            : ""}
                      </footer>
                    </div>
                  </button>
                  {watched(i)}
                  {admin && (
                    <Guidance
                      age={i.age}
                      markers={i.markers}
                      onSave={(d) => edit(i, d)}
                    />
                  )}
                </div>
              ))}
            </>
          )}
          {!list.length && (
            <p>
              {details(item)}
              <br />
              Audio · {item.meta?.audio.join(", ") || "Sin datos"}
            </p>
          )}
        </div>
        <Shelf
          rail
          group
          label="También te puede gustar"
          entries={related}
          select={(i) => pick(i.id)}
        />
      </div>
    </dialog>
  );
}

function Library({
  kidName,
  open,
  profile,
  controls,
}: {
  profile: number;
  open: () => void;
  controls: React.ReactNode;
  kidName: string;
}) {
  const { options, visible, panel } = usePreferences();
  const [items, set] = useState<Item[]>(),
    [tab, T] = useState(0),
    [query, Q] = useState(""),
    [current, C] = useState<Item>(),
    [error, E] = useState("");
  const previous = useRef<Set<string> | null>(null);
  const [arrivals, announce] = useState<string[]>([]);
  const tag = useRef(""),
    request = useRef(0);
  async function refresh() {
    const seq = ++request.current;
    try {
      const r = await fetch("/api/library?profile=" + profile, {
        headers: tag.current ? { "If-None-Match": tag.current } : {},
      });
      if (seq !== request.current) return;
      if (r.status === 304) {
        E("");
        return;
      }
      if (r.status === 401) {
        location.reload();
        return;
      }
      if (!r.ok) throw Error();
      const incoming = await r.json();
      if (seq !== request.current) return;
      tag.current = r.headers.get("etag") || "";
      const ids = new Set<string>(incoming.map((i: Item) => i.id));
      const old = previous.current;
      if (old)
        announce((prev) => [
          ...new Set([
            ...prev.filter((id) => ids.has(id)),
            ...[...ids].filter((id) => !old.has(id)),
          ]),
        ]);
      previous.current = ids;
      set(incoming);
      E("");
    } catch {
      if (seq === request.current) E("No se pudo leer la biblioteca");
    }
  }
  useEffect(() => {
    refresh();
    function sync() {
      if (!document.hidden) refresh();
    }
    const t = setInterval(sync, 30000);
    document.addEventListener("visibilitychange", sync);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", sync);
    };
  }, []);
  const [searching, search] = useState(false);
  const [field, scope] = useState<Field>("all"),
    [exact, precise] = useState(false),
    [year, chooseYear] = useState(""),
    [order, sortBy] = useState("title");
  function resetFilters() {
    setRoot("");
    setGenre("");
    setCollection("");
    chooseYear("");
    sortBy("title");
    scope("all");
    precise(false);
    Q("");
  }
  function explore(role: Role, name: string) {
    inspect("");
    resetFilters();
    T(0);
    search(true);
    scope(role);
    Q(name);
    precise(true);
    window.scrollTo(0, 0);
  }
  const [root, setRoot] = useState(""),
    [collection, setCollection] = useState(""),
    [genre, setGenre] = useState(""),
    [picked, inspect] = useState("");
  const all = items || [];
  const music = useMusic(profile, items, !!current, async (i) => {
    try {
      const r = await fetch("/api/progress/" + i.id, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "0",
      });
      if (r.status === 401) location.reload();
      if (r.ok)
        set((old) =>
          old?.map((v) =>
            v.id === i.id
              ? { ...v, time: 0, updated: Math.floor(Date.now() / 1000) }
              : v,
          ),
        );
    } catch {
      /* A transient disconnect must not interrupt buffered audio. */
    }
  });
  const selected = all.find((i) => i.id === picked);
  const roots = Array.from(new Map(all.map((i) => [i.library, i.library])));
  const genres = [...new Set(all.flatMap((i) => i.meta?.genres || []))].sort();
  const hit = matches(query, field, exact);
  const years = [...new Set(all.map((i) => i.meta?.year).filter(Boolean))]
    .sort()
    .reverse();
  const filtered = all
    .filter(
      (i) =>
        [
          true,
          !series(i) && !i.meta?.music && i.kind !== "personal",
          series(i),
          i.time > 0,
          i.updated > 0,
          i.favorite,
          !!i.meta?.music,
        ][tab] &&
        (!root || root === "/" + i.library) &&
        (!collection || collections(i).includes(collection)) &&
        (!genre || i.meta?.genres?.includes(genre)) &&
        (!year || i.meta?.year === year) &&
        hit(i),
    )
    .sort((a, b) =>
      searching && order === "year"
        ? Number(b.meta?.year || 0) - Number(a.meta?.year || 0)
        : searching && order === "added"
          ? b.added - a.added
          : tab === 3 || tab === 4
            ? b.updated - a.updated
            : titleOrder.compare(a.title, b.title),
    );
  const playing = filtered
    .filter((i) => i.time > 0)
    .sort((a, b) => b.updated - a.updated);
  const showcase = collapse(
    [...filtered].sort((a, b) => b.added - a.added),
  ).slice(0, 16);
  const sequence = current ? episodes(current, all) : [];
  const next = sequence[sequence.findIndex((i) => i.id === current?.id) + 1];
  const opening = useRef(0);
  async function play(i: Item) {
    const requestId = ++opening.current;
    inspect("");
    if (i.meta?.music) {
      music.start([i]);
      return;
    }
    music.pause();
    let selected = i;
    try {
      const r = await fetch("/api/progress/" + i.id + "?profile=" + profile, {
        cache: "no-store",
      });
      if (r.ok) selected = { ...i, ...(await r.json()) };
    } catch {
      /* Keep the latest catalog position if the server cannot be reached. */
    }
    if (requestId !== opening.current) return;
    C(selected);
    window.scrollTo(0, 0);
  }
  async function favorite(i: Item) {
    try {
      const res = await fetch("/api/favorites/" + i.id, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(!i.favorite),
      });
      if (!res.ok) throw Error();
      await refresh();
    } catch {
      E("No se pudo guardar el favorito");
    }
  }

  const [busy, spin] = useState(false);
  const populated = !!items?.length && !current;
  useEffect(() => {
    const mobile = window.matchMedia("(max-width: 760px)");
    function reveal() {
      if (populated && mobile.matches)
        document
          .querySelector("header nav [aria-pressed=true]")
          ?.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
    reveal();
    mobile.addEventListener("change", reveal);
    return () => mobile.removeEventListener("change", reveal);
  }, [populated, tab]);
  const history = all
    .filter((i) => i.updated)
    .sort((a, b) => b.updated - a.updated);
  const recommendations = React.useMemo(
    () =>
      ranked(
        collapse(all),
        collapse([
          ...history.filter((i) => i.favorite),
          ...all.filter((i) => i.favorite && !i.updated),
          ...history,
        ]),
        versionKey,
        true,
      ),
    [items],
  );

  const affinity = React.useMemo(() => {
    const seed =
      all.find((i) => i.favorite && !i.meta?.music && i.kind !== "personal") ||
      history.find((i) => !i.meta?.music && i.kind !== "personal");
    if (!seed) return null;
    const seen = new Set(
      all.filter((i) => i.updated || i.time || i.favorite).map(versionKey),
    );
    const candidates = collapse(
      all.filter(
        (i) =>
          !i.meta?.music && i.kind !== "personal" && !seen.has(versionKey(i)),
      ),
    );
    return {
      seed,
      entries: ranked(candidates, [seed], versionKey, true).slice(0, 6),
    };
  }, [items]);
  const split =
    affinity?.entries.length &&
    recommendations.some((i) => !affinity.entries.includes(i));
  const featured =
    !searching &&
    !collection &&
    tab === 0 &&
    !query &&
    !root &&
    !genre &&
    !!filtered.length;
  return (
    <main className={kidName ? "kids" : ""}>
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
                  window.scrollTo(0, 0);
                  T(n);
                  resetFilters();
                  search(false);
                }}
              >
                {React.createElement(icons[n], {
                  size: 20,
                  "aria-hidden": true,
                })}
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
                  T(0);
                  resetFilters();
                  search(!searching);
                  window.scrollTo(0, 0);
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
            <Family
              admin={profile === 1}
              kids={!!kidName}
              items={all}
              inspect={inspect}
            />
            {panel}
            {controls}
          </div>
        )}
        {searching && populated && (
          <input
            autoFocus
            type="search"
            aria-label="Búsqueda global"
            placeholder="Título, actor, director, productora, género…"
            value={query}
            onChange={(e) => {
              precise(false);
              Q(e.target.value);
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                resetFilters();
                search(false);
              }
            }}
          />
        )}
      </header>
      {error ||
        (current ? (
          <div className="cinema">
            <Player
              preferences={options}
              key={current.id}
              next={next}
              playNext={() => {
                if (next) play(next);
              }}
              item={current}
              profile={profile}
              close={() => {
                opening.current++;
                C(undefined);
                setTimeout(refresh, 300);
              }}
            />
          </div>
        ) : !items ? (
          "Cargando…"
        ) : !items.length ? (
          <article>
            <small>
              {kidName ? "Cineorbe Kids · " + kidName : "BIENVENIDO A CINEORBE"}
            </small>
            <h1>
              Tus películas,
              <br />
              tu mundo,
              <br />
              tus reglas<span>.</span>
            </h1>
            {profile === 1 ? (
              <>
                <p>
                  Monta tus bibliotecas en <b>/media</b> y solicita un análisis
                  desde Administración.
                </p>
                <button onClick={open}>Gestionar bibliotecas</button>
              </>
            ) : (
              <p>
                {kidName
                  ? "Pide a una persona adulta que elija películas para ti."
                  : "Aún no hay vídeos disponibles para tu cuenta."}
              </p>
            )}
          </article>
        ) : (
          <>
            {featured && kidName && (
              <KidsHome
                name={kidName}
                go={(n) => {
                  T(n);
                  resetFilters();
                  window.scrollTo(0, 0);
                }}
              />
            )}
            {featured && !kidName && visible("hero") && (
              <Hero entries={showcase} play={play} inspect={inspect} />
            )}
            <div className="library" key={tab}>
              {searching && (
                <div className="searchHead">
                  <small>{exact ? fields[field] : "Búsqueda global"}</small>
                  <h2>{exact ? query : "Explora tu biblioteca"}</h2>
                </div>
              )}
              {searching &&
                exact &&
                (field === "cast" || field === "directors") && (
                  <Filmography
                    name={query}
                    titles={collapse(all.filter(hit))}
                    open={(i) => inspect(i.id)}
                  />
                )}
              <div className="filters">
                {searching && (
                  <>
                    <select
                      aria-label="Buscar en"
                      value={field}
                      onChange={(e) => {
                        scope(e.target.value as Field);
                        precise(false);
                      }}
                    >
                      {Object.entries(fields).map(([k, v]) => (
                        <option key={k} value={k}>
                          {v}
                        </option>
                      ))}
                    </select>
                    <select
                      aria-label="Año"
                      value={year}
                      onChange={(e) => chooseYear(e.target.value)}
                    >
                      <option value="">Todos los años</option>
                      {years.map((y) => (
                        <option key={y}>{y}</option>
                      ))}
                    </select>
                    <select
                      aria-label="Ordenar"
                      value={order}
                      onChange={(e) => sortBy(e.target.value)}
                    >
                      <option value="title">Título A–Z</option>
                      <option value="year">Año más reciente</option>
                      <option value="added">Últimos añadidos</option>
                    </select>
                    <button onClick={resetFilters}>Limpiar</button>
                  </>
                )}
                <select
                  aria-label="Biblioteca"
                  value={root}
                  onChange={(e) => setRoot(e.target.value)}
                >
                  <option value="">Todas las bibliotecas</option>
                  {roots.map(([r, label]) => (
                    <option key={r} value={"/" + r}>
                      {label}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Género"
                  value={genre}
                  onChange={(e) => setGenre(e.target.value)}
                >
                  <option value="">Todos los géneros</option>
                  {genres.map((g) => (
                    <option key={g}>{g}</option>
                  ))}
                </select>
                <select
                  aria-label="Colecciones"
                  value={collection}
                  onChange={(e) => setCollection(e.target.value)}
                >
                  <option value="">Todas las colecciones</option>
                  {[...new Set(all.flatMap(collections))].sort().map((c) => (
                    <option key={c}>{c}</option>
                  ))}
                </select>
              </div>
              {featured && arrivals.length > 0 && (
                <div className="audit" role="status">
                  <button
                    onClick={() => {
                      inspect(arrivals[0]);
                      announce(arrivals.slice(1));
                    }}
                  >
                    Nuevos archivos · {arrivals.length} · Abrir ficha
                  </button>{" "}
                  <button onClick={() => announce([])}>Descartar</button>
                </div>
              )}
              {featured && profile === 1 && (
                <Review items={all} inspect={inspect} />
              )}
              {tab === 4 && (
                <p>
                  {history.filter((i) => !i.time).length} completados ·{" "}
                  {history.filter((i) => i.time).length} en curso ·{" "}
                  {all.filter((i) => i.favorite).length} favoritos
                </p>
              )}
              {searching && !exact && (
                <Suggestions
                  items={filtered}
                  field={field}
                  query={query}
                  explore={explore}
                />
              )}
              {tab !== 6 && !filtered.length && <p>Sin resultados</p>}
              {tab === 6 ? (
                <MusicLibrary
                  key={JSON.stringify([genre, root, collection])}
                  tracks={filtered}
                  music={music}
                  favorite={favorite}
                  inspect={inspect}
                />
              ) : featured ? (
                <>
                  {options.order.map(
                    (key) =>
                      visible(key) && (
                        <React.Fragment key={key}>
                          {{
                            continue: () => (
                              <Shelf
                                rail
                                label="Seguir reproduciendo"
                                entries={playing}
                                select={play}
                              />
                            ),
                            recent: () => (
                              <Shelf
                                rail
                                group
                                label="Recién añadidos"
                                entries={showcase}
                                select={(i) => inspect(i.id)}
                              />
                            ),
                            sagas: () => (
                              <Sagas
                                items={collapse(filtered)}
                                open={(name) => {
                                  setCollection("Saga · " + name);
                                  window.scrollTo(0, 0);
                                }}
                              />
                            ),
                            recommend: () => (
                              <>
                                <Shelf
                                  rail
                                  group
                                  label="Para ti"
                                  entries={
                                    split
                                      ? recommendations.filter(
                                          (i) => !affinity.entries.includes(i),
                                        )
                                      : recommendations
                                  }
                                  select={(i) => inspect(i.id)}
                                />
                                {split ? (
                                  <Shelf
                                    rail
                                    group
                                    label={
                                      "Porque " +
                                      (affinity.seed.favorite
                                        ? "te gusta "
                                        : "reprodujiste ") +
                                      (affinity.seed.meta?.series ||
                                        affinity.seed.title)
                                    }
                                    entries={affinity.entries}
                                    select={(i) => inspect(i.id)}
                                  />
                                ) : null}
                              </>
                            ),
                            trends: () => (
                              <Shelf
                                rail
                                group
                                label="Tendencias · últimos 7 días"
                                entries={collapse(
                                  filtered
                                    .filter((i) => i.trend)
                                    .sort((a, b) => b.trend - a.trend),
                                ).slice(0, 16)}
                                select={(i) => inspect(i.id)}
                              />
                            ),
                            premieres: () => (
                              <Shelf
                                rail
                                group
                                label="Estrenos recientes"
                                entries={collapse(
                                  filtered
                                    .filter(
                                      (i) =>
                                        Number(i.meta?.year) >=
                                        new Date().getFullYear() - 1,
                                    )
                                    .sort(
                                      (a, b) =>
                                        Number(b.meta?.year) -
                                        Number(a.meta?.year),
                                    ),
                                ).slice(0, 16)}
                                select={(i) => inspect(i.id)}
                              />
                            ),
                            libraries: () =>
                              roots.map(([r, label]) => (
                                <Shelf
                                  rail
                                  group
                                  key={r}
                                  label={label}
                                  entries={collapse(
                                    filtered.filter((i) => i.library === r),
                                  )}
                                  select={(i) => inspect(i.id)}
                                />
                              )),
                          }[key]()}
                        </React.Fragment>
                      ),
                  )}
                </>
              ) : (
                <Shelf
                  key={JSON.stringify([
                    tab,
                    query,
                    field,
                    year,
                    root,
                    genre,
                    collection,
                    order,
                  ])}
                  label={searching ? "Resultados" : collection || tabs[tab]}
                  group={tab === 2 || (searching && !query)}
                  entries={
                    searching && query
                      ? filtered
                      : tab <= 2
                        ? collapse(filtered)
                        : filtered
                  }
                  select={tab === 3 ? play : (i) => inspect(i.id)}
                />
              )}
            </div>
            {selected && (
              <TitleSheet
                key={selected.id}
                explore={explore}
                admin={profile === 1}
                update={refresh}
                pick={inspect}
                item={selected}
                items={items}
                play={play}
                favorite={favorite}
                close={() => inspect("")}
              />
            )}
          </>
        ))}
      {music.player}
    </main>
  );
}
createRoot(document.getElementById("root")!).render(<App />);

if (window.isSecureContext && "serviceWorker" in navigator) {
  navigator.serviceWorker
    .register("/sw.js")
    .catch((error) =>
      console.warn("No se pudo activar el modo sin conexión", error),
    );
}
