import React, { useState } from "react";
import type { Item } from "./main";

const slots = { poster: "Carátula", wide: "Fondo", logo: "Logotipo" };
type Slot = keyof typeof slots;
export function imageUrl(item: Item, slot: Slot) {
  const rev = item.art?.[slot];
  if (rev) return "/api/art/" + item.id + "/" + slot + "?v=" + rev;
  return (
    "/assets-media/" +
    item.id +
    { poster: ".jpg", wide: ".wide.jpg", logo: ".logo.png" }[slot] +
    (item.meta?.posterRevision ? "?v=" + item.meta.posterRevision : "")
  );
}
async function resize(file: File, slot: Slot) {
  if (
    file.size > 24_000_000 ||
    !["image/jpeg", "image/png", "image/webp"].includes(file.type)
  )
    throw Error("Usa JPEG, PNG o WebP de hasta 24 MB.");
  const img = await createImageBitmap(file);
  const canvas = document.createElement("canvas");
  const max = { poster: 1100, wide: 1920, logo: 720 }[slot];
  const scale = Math.min(1, max / Math.max(img.width, img.height));
  canvas.width = Math.max(1, Math.round(img.width * scale));
  canvas.height = Math.max(1, Math.round(img.height * scale));
  canvas.getContext("2d")!.drawImage(img, 0, 0, canvas.width, canvas.height);
  img.close();
  return new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(
      (b) =>
        b && b.size <= 2097152
          ? resolve(b)
          : reject(Error("Prueba una imagen de menor tamaño.")),
      slot === "logo" ? "image/png" : "image/jpeg",
      0.87,
    ),
  );
}
type Hit = {
  title: string;
  id: number | string;
  source?: string;
  year: string;
  overview: string;
};
export function Editor({
  item,
  update,
  edit,
}: {
  item: Item;
  update: () => Promise<void>;
  edit: (i: Item, data: object) => Promise<boolean>;
}) {
  const [hits, results] = useState<Hit[]>([]);
  const [status, say] = useState("");
  const [busy, wait] = useState(false);
  const fields = {
    title: "Título",
    year: "Año",
    saga: "Saga",
    overview: "Sinopsis",
    trailer: "Tráiler de YouTube",
  };
  const changes = item.edits || {};
  async function run(work: () => Promise<string>) {
    wait(true);
    say("Procesando…");
    try {
      say(await work());
    } catch (e) {
      say(e instanceof Error ? e.message : "No se pudo guardar.");
    } finally {
      wait(false);
    }
  }
  function art(slot: Slot, file?: File) {
    run(async () => {
      const r = await fetch("/api/art/" + item.id + "/" + slot, {
        method: "POST",
        body: file ? await resize(file, slot) : null,
      });
      if (!r.ok) throw Error("No se pudo actualizar la imagen.");
      await update();
      return file ? "Imagen guardada" : "Imagen automática restaurada";
    });
  }
  return (
    <details className="editor">
      <summary>Editar ficha e imágenes</summary>
      <fieldset disabled={busy}>
        <legend>Identificar título</legend>
        <p>
          {item.meta?.series
            ? "Elige la serie para este episodio"
            : "Busca la película por título"}
          {item.external && " · ID manual " + item.external}
        </p>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const query = new FormData(e.currentTarget).get("query");
            results([]);
            run(async () => {
              const r = await fetch("/api/candidates/" + item.id, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ query }),
              });
              if (!r.ok)
                throw Error(
                  r.status === 503
                    ? "Selecciona un proveedor en Administración → Bibliotecas."
                    : "No se pudo consultar el proveedor.",
                );
              const data = await r.json();
              results(data);
              return data.length
                ? "Elige la coincidencia correcta."
                : "Sin coincidencias.";
            });
          }}
        >
          <input
            required
            name="query"
            aria-label="Título para buscar"
            maxLength={120}
            defaultValue={item.meta?.series || item.title}
          />
          <button>Buscar coincidencias</button>
        </form>
        {hits.map((h) => (
          <button
            className="hit"
            key={h.id}
            onClick={() =>
              run(async () => {
                if (
                  !(await edit(item, {
                    external: typeof h.id === "number" ? "tmdb:" + h.id : h.id,
                  }))
                )
                  throw Error("No se pudo identificar.");
                results([]);
                return "Identificación guardada. El análisis actualizará los campos automáticos.";
              })
            }
          >
            <b>
              {h.title} · {h.year} · {h.source || "TMDB"} · {h.id}
            </b>
            {h.overview}
          </button>
        ))}
      </fieldset>
      <fieldset disabled={busy}>
        <legend>Correcciones locales</legend>
        <p>
          Se aplican a este archivo en todos los perfiles. Deja un campo vacío
          para usar el dato automático.
        </p>
        <form
          className="localFields"
          key={JSON.stringify(changes)}
          onSubmit={(e) => {
            e.preventDefault();
            const edits: Record<string, string> = {};
            new FormData(e.currentTarget).forEach((v, k) => {
              if (String(v).trim()) edits[k] = String(v).trim();
            });
            if (edits.trailer) {
              const match = edits.trailer.match(
                /^(?:https?:\/\/(?:www\.)?(?:youtu\.be\/|youtube\.com\/(?:watch\?v=|shorts\/)))?([\w-]{11})(?:[?&].*)?$/,
              );
              if (!match) {
                say("Introduce un enlace o ID válido de YouTube.");
                return;
              }
              edits.trailer = match[1];
            }
            run(async () =>
              (await edit(item, { edits }))
                ? "Ficha guardada"
                : "No se pudo guardar. Revisa los campos.",
            );
          }}
        >
          {Object.entries(fields).map(([name, label]) => {
            const props = {
              name,
              defaultValue: changes[name] || "",
              placeholder:
                name === "title"
                  ? item.title
                  : name === "trailer"
                    ? "URL o ID"
                    : String(
                        item.meta?.[name as keyof NonNullable<Item["meta"]>] ||
                          "Automático",
                      ),
            };
            return (
              <label key={name}>
                {label}
                {name === "overview" ? (
                  <textarea {...props} rows={3} maxLength={4000} />
                ) : (
                  <input
                    {...props}
                    maxLength={name === "year" ? 4 : 160}
                    pattern={name === "year" ? "[0-9]{4}" : undefined}
                  />
                )}
              </label>
            );
          })}
          <button>Guardar ficha</button>
        </form>
      </fieldset>
      <fieldset disabled={busy} className="artwork">
        <legend>Imágenes</legend>
        {(Object.keys(slots) as Slot[]).map((slot) => (
          <div key={slot}>
            {(slot === "poster"
              ? item.poster
              : slot === "logo"
                ? item.meta?.logo
                : item.meta?.backdrop) && (
              <img src={imageUrl(item, slot)} alt="" />
            )}
            <label>
              {slots[slot]}
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) art(slot, f);
                  e.target.value = "";
                }}
              />
            </label>
            {item.art?.[slot] && (
              <button onClick={() => art(slot)}>
                Restaurar {slots[slot].toLowerCase()}
              </button>
            )}
          </div>
        ))}
      </fieldset>
      <p role="status">{status}</p>
    </details>
  );
}
export function Sagas({
  items,
  open,
}: {
  items: Item[];
  open: (name: string) => void;
}) {
  const groups = new Map<string, Item[]>();
  for (const i of items) {
    const name = i.meta?.saga;
    if (!name || i.meta?.series || i.meta?.music) continue;
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name)!.push(i);
  }
  const sagas = [...groups].filter(([, list]) => list.length > 1);
  if (!sagas.length) return null;
  return (
    <section>
      <h2 className="heading">Sagas</h2>
      <div className="sagas">
        {sagas.map(([name, list]) => (
          <button key={name} onClick={() => open(name)}>
            <span>
              {list
                .filter((i) => i.poster)
                .slice(0, 3)
                .map((i) => (
                  <img
                    key={i.id}
                    src={imageUrl(i, "poster")}
                    alt=""
                    loading="lazy"
                  />
                ))}
            </span>
            <b>{name}</b>
            {list.length} películas
          </button>
        ))}
      </div>
    </section>
  );
}

export function VerifyCopy({ left, right }: { left: string; right: string }) {
  const [status, update] = useState("");
  const busy = status === "Comparando…";
  return (
    <div>
      <button
        disabled={busy}
        onClick={async () => {
          update("Comparando…");
          try {
            const r = await fetch("/api/compare/" + left + "/" + right, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: "{}",
            });
            if (r.status === 429) {
              update("Ya hay una comparación en curso");
              return;
            }
            if (!r.ok) throw Error();
            update(
              (await r.json()) ? "Archivos idénticos" : "Contenido distinto",
            );
          } catch {
            update(
              "No se pudo comparar. Actualiza la biblioteca e inténtalo de nuevo.",
            );
          }
        }}
      >
        Comparar archivos completos
      </button>{" "}
      <span role="status">{status}</span>
    </div>
  );
}

export function Review({
  items,
  inspect,
}: {
  items: Item[];
  inspect: (id: string) => void;
}) {
  const groups = React.useMemo(() => {
    const counts = new Map<string, number>();
    const fingerprint = (i: Item) => i.meta?.sample + ":" + i.meta?.size;
    for (const i of items)
      if (i.meta?.sample)
        counts.set(fingerprint(i), (counts.get(fingerprint(i)) || 0) + 1);
    const films = items.filter(
      (i) => i.meta && !i.meta.music && i.kind !== "personal",
    );
    return [
      {
        label: "Posibles duplicados",
        rows: items.filter((i) => (counts.get(fingerprint(i)) || 0) > 1),
      },
      {
        label: "Revisar identificación",
        rows: films.filter((i) => i.meta?.matched === false && !i.meta.retryAt),
      },
      {
        label: "Proveedor no disponible",
        rows: films.filter((i) => i.meta?.retryAt),
      },
      {
        label: "Vídeo ilegible",
        rows: films.filter((i) => i.meta?.probeFailed),
      },
      { label: "Sin carátula", rows: films.filter((i) => !i.poster) },
      { label: "Sin fondo", rows: films.filter((i) => !i.meta?.backdrop) },
      { label: "Sin logotipo", rows: films.filter((i) => !i.meta?.logo) },
      { label: "Vídeo HDR", rows: films.filter((i) => i.meta?.hdr) },
    ];
  }, [items]);
  const [active, select] = useState(0);
  const [limit, more] = useState(12);
  const [expanded, toggle] = useState(false);
  const group = groups[active];
  return (
    <details className="audit" onToggle={(e) => toggle(e.currentTarget.open)}>
      <summary>Revisar biblioteca</summary>
      {expanded && (
        <>
          <div>
            {groups.map(({ label, rows }, n) => (
              <button
                key={label}
                aria-pressed={active === n}
                onClick={() => {
                  select(n);
                  more(12);
                }}
              >
                {label} · {rows.length}
              </button>
            ))}
          </div>
          {active === 0 && (
            <p>
              Coinciden el tamaño y las muestras de ambos extremos. Abre una
              ficha para comparar los archivos completos.
            </p>
          )}
          {!group.rows.length && <p>Sin archivos en esta categoría.</p>}
          {group.rows.slice(0, limit).map((i) => (
            <button
              className="auditFile"
              key={i.id}
              onClick={() => inspect(i.id)}
            >
              <b>
                {i.title} {i.meta?.hdr}
              </b>
              <span>
                {i.folder}/{i.filename}
              </span>
            </button>
          ))}
          {limit < group.rows.length && (
            <button onClick={() => more(limit + 24)}>Ver más archivos</button>
          )}
        </>
      )}
    </details>
  );
}
