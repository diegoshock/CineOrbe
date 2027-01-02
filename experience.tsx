import { Security } from "./security";
import React, { useEffect, useState, useRef } from "react";
import {
  Play,
  Pause,
  RotateCcw,
  RotateCw,
  Maximize,
  Volume2,
  VolumeX,
  X,
  Palette,
  Orbit,
  Rocket,
  Cat,
  Gamepad2,
  Clapperboard,
  Star,
  Mountain,
  Headphones,
} from "lucide-react";

const icons = [
  Orbit,
  Rocket,
  Cat,
  Gamepad2,
  Clapperboard,
  Star,
  Mountain,
  Headphones,
];
export function Avatar({ n, photo }: { n: number; photo?: string }) {
  if (photo) return <img className="customAvatar" alt="" src={photo} />;
  const Icon = icons[n] || Orbit;
  return <Icon aria-hidden size={24} />;
}
const sections = {
  continue: "Seguir reproduciendo",
  recent: "Recién añadidos",
  sagas: "Sagas",
  recommend: "Para ti",
  trends: "Tendencias",
  premieres: "Estrenos recientes",
  libraries: "Bibliotecas",
};
function ink(hex: string) {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const n = parseInt(hex.slice(i, i + 2), 16) / 255;
    return n <= 0.04045 ? n / 12.92 : Math.pow((n + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.179 ? "#000" : "#fff";
}
const defaults = {
  order: Object.keys(sections) as (keyof typeof sections)[],
  avatar: 0,
  photo: "",
  color: "#dc143c",
  hidden: [] as string[],
  tv: false,
  ambient: true,
  glass: 12,
  autoplay: true,
  audioLang: "",
  subLang: "",
  cueSize: 100,
  yellow: false,
  solid: false,
};
export type Options = typeof defaults;
const languages = {
  es: ["Español", "spa"],
  en: ["Inglés", "eng"],
  pt: ["Portugués", "por"],
  fr: ["Francés", "fre", "fra"],
  it: ["Italiano", "ita"],
  de: ["Alemán", "ger", "deu"],
  ja: ["Japonés", "jpn"],
  ko: ["Coreano", "kor"],
};
export function matchesLanguage(label: string, code: string) {
  const names = languages[code as keyof typeof languages];
  if (!names) return false;
  const parts = label.toLowerCase().split(/[. _·()[\]\-]+/u);
  return [code, ...names.slice(1)].some((v) => parts.includes(v));
}
export function usePreferences() {
  const [options, set] = useState(defaults);
  const [ready, loaded] = useState(false);
  useEffect(() => {
    fetch("/api/preferences")
      .then((r) => {
        if (!r.ok) throw Error();
        return r.json();
      })
      .then((v) => {
        set({ ...defaults, ...v });
        loaded(true);
      })
      .catch(() => loaded(false));
  }, []);
  useEffect(() => {
    document.documentElement.style.setProperty("--red", options.color);
    document.documentElement.style.setProperty("--ink", ink(options.color));
    document.body.classList.toggle("tv", options.tv);
    document.body.classList.toggle("ambient", options.ambient);
    document.body.style.setProperty("--glassAlpha", options.glass + "%");
    return () => {
      document.documentElement.style.removeProperty("--red");
      document.documentElement.style.removeProperty("--ink");
      document.body.classList.remove("tv", "ambient");
      document.body.style.removeProperty("--glassAlpha");
    };
  }, [options]);
  useEffect(() => {
    if (!options.tv) return;
    const home = document.querySelector<HTMLButtonElement>(
      'nav[aria-label="Biblioteca"] button',
    );
    if (document.activeElement === document.body) home?.focus();
    function navigate(e: KeyboardEvent) {
      const active = document.activeElement as HTMLElement;
      const dialog = document.querySelector(
        "dialog[open]",
      ) as HTMLDialogElement | null;
      const root = document.fullscreenElement || dialog || document;
      if (e.defaultPrevented) return;
      if (
        (e.keyCode === 23 || e.key === "Select") &&
        active.matches("button,a,summary")
      ) {
        e.preventDefault();
        active.click();
        return;
      }
      if (
        ["Escape", "BrowserBack", "GoBack", "Backspace"].includes(e.key) ||
        [10009, 461].includes(e.keyCode)
      ) {
        if (
          e.key === "Backspace" &&
          active.matches("input,textarea,[contenteditable]")
        )
          return;
        e.preventDefault();
        const closePlayer =
          document.querySelector<HTMLButtonElement>(".player > button");
        if (document.fullscreenElement) void document.exitFullscreen();
        else if (dialog) dialog.close();
        else if (closePlayer) closePlayer.click();
        else {
          home?.click();
          home?.focus();
        }
        return;
      }
      if (
        !["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key) ||
        e.altKey ||
        e.ctrlKey
      )
        return;
      if (
        active.matches("input:not([type=checkbox]),select") &&
        ["ArrowLeft", "ArrowRight"].includes(e.key)
      )
        return;
      if (active.matches("select") && e.shiftKey) return;
      const nodes = Array.from(
        root.querySelectorAll<HTMLElement>(
          "button:enabled,summary,a[href],input:enabled,select:enabled",
        ),
      ).filter(
        (n) =>
          n.getClientRects().length &&
          getComputedStyle(n).visibility === "visible",
      );
      e.preventDefault();
      let next = nodes[0];
      if (nodes.includes(active)) {
        const r = active.getBoundingClientRect();
        const horizontal = ["ArrowLeft", "ArrowRight"].includes(e.key);
        const sign = ["ArrowDown", "ArrowRight"].includes(e.key) ? 1 : -1;
        let score = Infinity;
        next = active;
        for (const n of nodes) {
          const b = n.getBoundingClientRect();
          const dx = b.left + b.width / 2 - r.left - r.width / 2,
            dy = b.top + b.height / 2 - r.top - r.height / 2;
          const forward = (horizontal ? dx : dy) * sign,
            offset = Math.abs(horizontal ? dy : dx);
          if (forward < 4 || offset > forward * 2) continue;
          const cost = forward + offset * 3;
          if (cost < score) {
            next = n;
            score = cost;
          }
        }
      }
      next?.focus({ preventScroll: true });
      next?.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
    window.addEventListener("keydown", navigate);
    return () => window.removeEventListener("keydown", navigate);
  }, [options.tv]);
  return {
    options,
    visible: (key: string) => !options.hidden.includes(key),
    panel: <Preferences options={options} save={set} ready={ready} />,
  };
}
function Preferences({
  options,
  save,
  ready,
}: {
  options: Options;
  save: (v: Options) => void;
  ready: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [form, set] = useState(options),
    [error, fail] = useState("");
  const [security, showSecurity] = useState(false);
  const patch = (p: Partial<Options>) => set({ ...form, ...p });
  return (
    <>
      <button
        title="Personalizar"
        aria-label="Personalizar"
        onClick={() => {
          set(options);
          fail("");
          ref.current?.showModal();
        }}
      >
        <Avatar n={options.avatar} photo={options.photo} />
      </button>
      <dialog
        className="prefs"
        onClose={() => showSecurity(false)}
        ref={ref}
        style={
          {
            "--red": form.color,
            "--ink": ink(form.color),
          } as React.CSSProperties
        }
      >
        <button
          className="close"
          aria-label="Cerrar preferencias"
          onClick={() => ref.current?.close()}
        >
          <X />
        </button>
        <small>
          <Palette size={16} /> Mi perfil
        </small>
        <h2>Personalizar</h2>
        <button
          aria-expanded={security}
          onClick={() => showSecurity(!security)}
        >
          Seguridad y sesiones
        </button>
        {security && <Security />}
        <h3>Ambiente</h3>
        <label>
          <input
            type="checkbox"
            checked={form.ambient}
            onChange={(e) => patch({ ambient: e.target.checked })}
          />{" "}
          Fondo cinematográfico
        </label>
        <label>
          Opacidad del vidrio · {form.glass}%
          <input
            type="range"
            min={5}
            max={35}
            value={form.glass}
            onChange={(e) => patch({ glass: Number(e.target.value) })}
          />
        </label>
        <h3>Avatar</h3>
        <div className="choices">
          {icons.map((_, n) => (
            <button
              key={n}
              aria-label={"Avatar " + (n + 1)}
              aria-pressed={form.avatar === n}
              onClick={() => patch({ avatar: n, photo: "" })}
            >
              <Avatar n={n} />
            </button>
          ))}
        </div>
        <details className="portrait">
          <summary>Foto personalizada</summary>
          <p>
            La foto será visible en la pantalla de acceso. Elige un icono para
            retirarla.
          </p>
          {form.photo && <Avatar n={form.avatar} photo={form.photo} />}
          <label>
            Elegir foto
            <input
              accept="image/jpeg,image/png,image/webp"
              type="file"
              onChange={async (e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (!f) return;
                try {
                  if (
                    f.size > 8000000 ||
                    !["image/jpeg", "image/png", "image/webp"].includes(f.type)
                  )
                    throw Error();
                  const img = await createImageBitmap(f);
                  const side = Math.min(img.width, img.height);
                  const canvas = document.createElement("canvas");
                  canvas.width = canvas.height = 144;
                  canvas
                    .getContext("2d")!
                    .drawImage(
                      img,
                      (img.width - side) / 2,
                      (img.height - side) / 2,
                      side,
                      side,
                      0,
                      0,
                      144,
                      144,
                    );
                  img.close();
                  const photo = canvas.toDataURL("image/jpeg", 0.85);
                  if (ref.current?.open) set((old) => ({ ...old, photo }));
                  fail("");
                } catch {
                  fail("Elige un JPEG, PNG o WebP de hasta 8 MB.");
                }
              }}
            />
          </label>
        </details>
        <h3>Color de acento</h3>
        <div className="choices">
          {Object.entries({
            Crimson: "#dc143c",
            Violeta: "#8647de",
            Azul: "#2267d5",
            Océano: "#007d87",
            Bosque: "#188052",
            Ámbar: "#b45512",
          }).map(([name, color]) => (
            <button
              key={name}
              title={name}
              aria-label={name}
              aria-pressed={form.color === color}
              style={{ background: color }}
              onClick={() => patch({ color })}
            />
          ))}
          <input
            type="color"
            aria-label="Color personalizado"
            value={form.color}
            onChange={(e) => patch({ color: e.target.value })}
          />
        </div>
        <h3>Inicio</h3>
        <div className="homeOrder">
          {(["hero", ...form.order] as const).map((key, i) => {
            const name = key === "hero" ? "Destacado" : sections[key];
            function move(delta: number) {
              const order = [...form.order];
              const n = i - 1;
              [order[n], order[n + delta]] = [order[n + delta], order[n]];
              patch({ order });
            }
            return (
              <div key={key}>
                <label>
                  <input
                    type="checkbox"
                    checked={!form.hidden.includes(key)}
                    onChange={(e) =>
                      patch({
                        hidden: e.target.checked
                          ? form.hidden.filter((k) => k !== key)
                          : [...form.hidden, key],
                      })
                    }
                  />
                  {name}
                </label>
                {i > 0 && (
                  <>
                    <button
                      aria-label={"Subir " + name}
                      disabled={i === 1}
                      onClick={() => move(-1)}
                    >
                      ↑
                    </button>
                    <button
                      aria-label={"Bajar " + name}
                      disabled={i === form.order.length}
                      onClick={() => move(1)}
                    >
                      ↓
                    </button>
                  </>
                )}
              </div>
            );
          })}
        </div>
        <button onClick={() => patch({ order: defaults.order, hidden: [] })}>
          Restaurar inicio
        </button>
        <h3>Instalar Cineorbe</h3>
        <p>
          {!window.isSecureContext
            ? "Abre Cineorbe por HTTPS para instalarlo. Puedes seguir usando la web por HTTP."
            : "En Safari usa Compartir → Añadir a pantalla de inicio. En Chrome abre el menú y elige Instalar aplicación si está disponible."}
        </p>
        <h3>Idiomas y subtítulos</h3>
        <div className="cuePanel">
          {(["audioLang", "subLang"] as const).map((k) => (
            <label key={k}>
              {k === "audioLang" ? "Audio preferido" : "Subtítulos preferidos"}
              <select
                value={form[k]}
                onChange={(e) => patch({ [k]: e.target.value })}
              >
                <option value="">
                  {k === "audioLang" ? "Original" : "WebVTT local si existe"}
                </option>
                {k === "subLang" && <option value="off">Desactivados</option>}
                {Object.entries(languages).map(([id, [label]]) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          ))}
          <label>
            Tamaño de subtítulos
            <select
              value={form.cueSize}
              onChange={(e) => patch({ cueSize: Number(e.target.value) })}
            >
              {[80, 100, 125, 150].map((n) => (
                <option key={n} value={n}>
                  {n} %
                </option>
              ))}
            </select>
          </label>
          <label>
            <input
              type="checkbox"
              checked={form.yellow}
              onChange={(e) => patch({ yellow: e.target.checked })}
            />
            Texto amarillo
          </label>
          <label>
            <input
              type="checkbox"
              checked={form.solid}
              onChange={(e) => patch({ solid: e.target.checked })}
            />
            Fondo negro opaco
          </label>
          <div className="cueExample">
            <span
              style={{
                fontSize: form.cueSize + "%",
                color: form.yellow ? "#ffe35c" : "white",
                background: form.solid ? "black" : "#0007",
              }}
            >
              Así se verán los subtítulos.
            </span>
          </div>
        </div>
        <h3>Reproducción y pantalla</h3>
        <label>
          <input
            type="checkbox"
            checked={form.autoplay}
            onChange={(e) => patch({ autoplay: e.target.checked })}
          />
          Reproducir el siguiente episodio
        </label>
        <label>
          <input
            type="checkbox"
            checked={form.tv}
            onChange={(e) => patch({ tv: e.target.checked })}
          />
          Modo TV · flechas y botón OK
        </label>
        <p role="alert">
          {ready ? error : "No se han cargado las preferencias."}
        </p>
        <button
          className="primary"
          disabled={!ready}
          onClick={async () => {
            const res = await fetch("/api/preferences", {
              method: "POST",
              body: JSON.stringify(form),
              headers: { "Content-Type": "application/json" },
            }).catch(() => null);
            if (!res?.ok) {
              fail("No se han guardado los cambios.");
              return;
            }
            save(form);
            ref.current?.close();
          }}
        >
          Guardar preferencias
        </button>
      </dialog>
    </>
  );
}
export type Markers = { intro?: number[]; credits?: number[] };
export function Guidance({
  age,
  markers,
  onSave,
}: {
  age: number | null;
  markers?: Markers;
  onSave: (data: object) => void;
}) {
  const [error, fail] = useState("");
  return (
    <details className="guidance">
      <summary>Edad y saltos de reproducción</summary>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const data = new FormData(e.currentTarget);
          const guidance: Markers & { age: number | null } = {
            age: data.get("age") === "" ? null : Number(data.get("age")),
          };
          for (const key of ["intro", "credits"] as const) {
            const a = data.get(key + "Start"),
              b = data.get(key + "End");
            if (!a && !b) continue;
            if (!a || !b || Number(a) >= Number(b)) {
              fail("Indica un inicio y un final posterior en segundos.");
              return;
            }
            guidance[key] = [Number(a), Number(b)];
          }
          fail("");
          onSave({ guidance });
        }}
      >
        <label>
          Edad mínima
          <input
            type="number"
            min="0"
            max="18"
            name="age"
            placeholder="Sin clasificar"
            defaultValue={age ?? ""}
          />
        </label>
        {(["intro", "credits"] as const).map((key) => (
          <fieldset key={key}>
            <legend>
              {key === "intro" ? "Introducción" : "Créditos"} · segundos
            </legend>
            {["Start", "End"].map((part, n) => (
              <label key={part}>
                {n ? "Fin" : "Inicio"}
                <input
                  name={key + part}
                  type="number"
                  min="0"
                  max="604800"
                  step="any"
                  defaultValue={markers?.[key]?.[n]}
                />
              </label>
            ))}
          </fieldset>
        ))}
        <p>
          {error ||
            "Los intervalos manuales tienen prioridad sobre los capítulos del archivo."}
        </p>
        <button>Guardar edad y saltos</button>
      </form>
    </details>
  );
}
function clock(time: number) {
  const n = Number.isFinite(time) ? Math.floor(time) : 0;
  return [Math.floor(n / 3600), Math.floor(n / 60) % 60, n % 60]
    .slice(n >= 3600 ? 0 : 1)
    .map((x) => String(x).padStart(2, "0"))
    .join(":");
}
export function Transport({
  video,
  previewId,
  initialMarks,
  upcoming,
  cancel,
  playNext,
  markers,
  duration,
}: {
  previewId?: string;
  initialMarks: number[];
  upcoming?: string;
  cancel: () => void;
  playNext: () => void;
  video: React.RefObject<HTMLVideoElement | null>;
  markers: Markers;
  duration: number;
}) {
  const [marks, replaceMarks] = useState(initialMarks);
  const [expanded, expand] = useState(false);
  const [saving, setSaving] = useState(false);
  async function changeMark(second: number, remove: boolean) {
    if (saving || !previewId) return;
    setSaving(true);
    try {
      const r = await fetch("/api/bookmarks/" + previewId, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ second, remove }),
      });
      if (!r.ok) throw Error();
      replaceMarks((await r.json()).marks);
      E("");
    } catch {
      E(
        "No se pudo actualizar el marcador. Comprueba tu conexión o vuelve a abrir el vídeo.",
      );
    } finally {
      setSaving(false);
    }
  }
  const [idle, rest] = useState(false);
  useEffect(() => {
    let timer: number;
    function wake() {
      rest(false);
      clearTimeout(timer);
      timer = window.setTimeout(() => rest(true), 3200);
    }
    const events = [
      "pointermove",
      "pointerdown",
      "keydown",
      "fullscreenchange",
      "focusin",
    ];
    events.forEach((k) => document.addEventListener(k, wake));
    wake();
    return () => {
      clearTimeout(timer);
      events.forEach((k) => document.removeEventListener(k, wake));
    };
  }, []);
  const [hover, point] = useState<number>();
  const [frame, showFrame] = useState<number>();
  const [target, aim] = useState<number>();
  const [time, T] = useState(0),
    [length, L] = useState(0),
    [paused, P] = useState(true),
    [volume, V] = useState(1),
    [error, E] = useState("");
  useEffect(() => {
    const v = video.current!;
    function sync() {
      T(v.currentTime);
      L(Number.isFinite(v.duration) ? v.duration : duration);
      P(v.paused);
      V(v.muted ? 0 : v.volume);
    }
    const events = [
      "timeupdate",
      "play",
      "pause",
      "volumechange",
      "durationchange",
      "loadedmetadata",
    ];
    sync();
    events.forEach((e) => v.addEventListener(e, sync));
    function keys(e: KeyboardEvent) {
      if (
        document.querySelector("dialog[open]") ||
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLSelectElement
      )
        return;
      if (
        e.key === "MediaPlayPause" ||
        e.keyCode === 85 ||
        e.key === "k" ||
        (e.code === "Space" && !(e.target instanceof HTMLButtonElement))
      ) {
        e.preventDefault();
        toggle();
      }
      if (["MediaTrackNext", "MediaTrackPrevious"].includes(e.key)) {
        e.preventDefault();
        const mark =
          e.key === "MediaTrackNext"
            ? marks.find((n) => n > v.currentTime + 0.5)
            : [...marks].reverse().find((n) => n < v.currentTime - 0.5);
        if (mark != null) seek(mark);
      }
      if (e.key === "MediaPlay")
        v.play().catch(() => E("No se pudo iniciar el vídeo"));
      if (e.key === "MediaPause") v.pause();
      if (
        ["MediaFastForward", "MediaRewind"].includes(e.key) ||
        [89, 90].includes(e.keyCode)
      ) {
        e.preventDefault();
        seek(
          v.currentTime +
            (e.key === "MediaRewind" || e.keyCode === 89 ? -10 : 10),
        );
        return;
      }
    }
    function toggle() {
      if (v.paused) v.play().catch(() => E("No se pudo iniciar el vídeo"));
      else v.pause();
    }
    if (
      document.body.classList.contains("tv") &&
      !v.parentElement?.contains(document.activeElement)
    )
      v.parentElement
        ?.querySelector<HTMLButtonElement>(".transport > div button")
        ?.focus();
    v.addEventListener("click", toggle);
    window.addEventListener("keydown", keys);
    return () => {
      events.forEach((e) => v.removeEventListener(e, sync));
      v.removeEventListener("click", toggle);
      window.removeEventListener("keydown", keys);
    };
  }, [duration, marks]);
  const v = () => video.current!;
  const seek = (n: number) => {
    const el = v();
    const max = el.seekable.length
      ? el.seekable.end(el.seekable.length - 1)
      : length;
    if (n > max + 0.5) {
      E("Ese tramo todavía se está convirtiendo.");
      return;
    }
    E("");
    el.currentTime = Math.max(0, Math.min(n, max));
  };
  const total = Math.max(length, duration, time);
  const position = target ?? hover;
  const second =
    position == null
      ? undefined
      : Math.floor(Math.min(position, Math.max(0, total - 0.1)));
  useEffect(() => {
    showFrame(undefined);
    if (second == null || !previewId) return;
    const timer = setTimeout(() => showFrame(second), 200);
    return () => clearTimeout(timer);
  }, [second, previewId]);
  const remaining = Math.ceil(total - time);
  const skip = (["intro", "credits"] as const).find((key) => {
    const range = markers[key];
    return range && time >= range[0] && time < range[1];
  });
  return (
    <div
      className={idle && !paused && !expanded ? "transport idle" : "transport"}
    >
      {upcoming &&
        remaining > 0 &&
        remaining <= 10 &&
        !skip &&
        position == null && (
          <aside className="upNext">
            <button className="primary" onClick={playNext}>
              En {remaining} s · {upcoming}
            </button>
            <button onClick={cancel}>Cancelar</button>
          </aside>
        )}
      {position != null && total > 0 && (
        <output
          className="preview"
          style={{
            left: "clamp(80px," + (100 * position) / total + "%,100% - 80px)",
          }}
        >
          {frame != null && frame === second && (
            <img
              key={frame}
              alt=""
              src={"/api/preview/" + previewId + "/" + frame}
              onError={(e) => (e.currentTarget.hidden = true)}
            />
          )}
          {clock(position)}
        </output>
      )}
      {skip && position == null && (
        <button
          className="skip primary"
          onClick={() => seek(markers[skip]![1])}
        >
          {skip === "intro" ? "Saltar introducción" : "Saltar créditos"}
        </button>
      )}
      <input
        type="range"
        aria-label="Posición"
        min="0"
        max={Math.max(length, duration, time)}
        step="0.1"
        value={target ?? time}
        onPointerMove={(e) => {
          if (e.pointerType !== "mouse") return;
          const rect = e.currentTarget.getBoundingClientRect();
          point(
            Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)) *
              total,
          );
        }}
        onPointerLeave={() => point(undefined)}
        onPointerUp={() => point(undefined)}
        onBlur={() => {
          aim(undefined);
          point(undefined);
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
            e.preventDefault();
            aim(
              Math.min(
                total,
                Math.max(
                  0,
                  (target ?? time) + (e.key === "ArrowRight" ? 10 : -10),
                ),
              ),
            );
          } else if (
            target != null &&
            (e.key === "Enter" || e.key === "Escape")
          ) {
            e.preventDefault();
            e.stopPropagation();
            if (e.key === "Enter") seek(target);
            aim(undefined);
            point(undefined);
          }
        }}
        onChange={(e) => {
          aim(undefined);
          point(+e.target.value);
          seek(+e.target.value);
        }}
      />
      <div>
        <button
          aria-label={paused ? "Reproducir" : "Pausar"}
          className="primary"
          onClick={() => v().click()}
        >
          {paused ? <Play /> : <Pause />}
        </button>
        <button
          aria-label="Retroceder 10 segundos"
          onClick={() => seek(time - 10)}
        >
          <RotateCcw size={18} />
          10
        </button>
        <button
          aria-label="Avanzar 10 segundos"
          onClick={() => seek(Math.min(time + 10, Math.max(length, duration)))}
        >
          <RotateCw size={18} />
          10
        </button>
        <time>
          {clock(time)} / {clock(Math.max(length, duration))}
        </time>
        <button
          aria-label={volume ? "Silenciar" : "Activar sonido"}
          onClick={() => {
            const el = v();
            el.muted = !!volume;
            if (!el.volume) el.volume = 1;
          }}
        >
          {volume ? <Volume2 /> : <VolumeX />}
        </button>
        <input
          aria-label="Volumen"
          type="range"
          min={0}
          max={1}
          step=".05"
          value={volume}
          onChange={(e) => {
            v().muted = false;
            v().volume = +e.target.value;
          }}
        />
        <select
          aria-label="Velocidad"
          defaultValue="1"
          onChange={(e) => (v().playbackRate = +e.target.value)}
        >
          {[0.5, 0.75, 1, 1.25, 1.5, 2].map((n) => (
            <option key={n} value={n}>
              {n}×
            </option>
          ))}
        </select>
        <button
          aria-label="Pantalla completa"
          onClick={async () => {
            try {
              if (document.fullscreenElement) await document.exitFullscreen();
              else if (document.fullscreenEnabled)
                await v().closest(".cinema")!.requestFullscreen();
              else (v() as any).webkitEnterFullscreen();
            } catch {
              E("Pantalla completa no disponible.");
            }
          }}
        >
          <Maximize />
        </button>
      </div>
      {previewId && (
        <section className="marks">
          <button aria-expanded={expanded} onClick={() => expand(!expanded)}>
            Marcadores · {marks.length}
          </button>
          {expanded && (
            <>
              <button
                disabled={
                  saving ||
                  marks.length >= 100 ||
                  marks.includes(Math.floor(time))
                }
                onClick={() => changeMark(Math.floor(v().currentTime), false)}
              >
                Guardar posición
              </button>
              {marks.map((n) => (
                <span key={n}>
                  <button
                    onClick={() => seek(n)}
                    aria-label={"Ir a " + clock(n)}
                  >
                    {clock(n)}
                  </button>
                  <button
                    disabled={saving}
                    aria-label={"Eliminar marcador " + clock(n)}
                    onClick={() => changeMark(n, true)}
                  >
                    ×
                  </button>
                </span>
              ))}
            </>
          )}
        </section>
      )}
      {error && <span role="status">{error}</span>}
    </div>
  );
}
