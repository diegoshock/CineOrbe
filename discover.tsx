import React from "react";
import type { Item } from "./main";
export const roles = {
  cast: "Reparto",
  directors: "Dirección",
  studios: "Productora",
};
export type Role = keyof typeof roles;
export type Field = Role | "all" | "title";
export const fields = { all: "Todo", title: "Título", ...roles };
const keys = Object.keys(roles) as Role[];
const fold = (s: string) =>
  s.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("es").trim();
const words = (s: string) => fold(s).split(/\s+/).filter(Boolean);

export function matches(query: string, field: Field, exact: boolean) {
  const tokens = words(query);
  const name = fold(query);
  return (i: Item) => {
    if (!tokens.length) return true;
    const m = i.meta;
    const title = [i.title, m?.series];
    if (field !== "all" && field !== "title" && exact)
      return m?.[field]?.some((v) => fold(v) === name) ?? false;
    const data =
      field === "title"
        ? title
        : field !== "all"
          ? m?.[field] || []
          : [
              ...title,
              i.folder,
              i.filename,
              i.library,
              m?.artist,
              m?.album,
              m?.saga,
              m?.year,
              m?.identity,
              m?.overview,
              m?.showPlot,
              ...i.lists,
              ...(m?.genres || []),
              ...keys.flatMap((k) => m?.[k] || []),
            ];
    const haystack = fold(data.join(" "));
    return tokens.every((word) => haystack.includes(word));
  };
}

export function Credits({
  item,
  explore,
}: {
  item: Item;
  explore: (k: Role, v: string) => void;
}) {
  return (
    <div className="credits">
      {keys.map((k) => {
        const names = [...new Set(item.meta?.[k] || [])];
        return names.length ? (
          <div key={k}>
            <b>{roles[k]}</b>
            <div>
              {names.map((v) => (
                <button key={v} onClick={() => explore(k, v)}>
                  {v}
                  {k === "cast" &&
                    Object.hasOwn(item.meta?.characters || {}, v) && (
                      <small> · {item.meta?.characters?.[v]}</small>
                    )}
                </button>
              ))}
            </div>
          </div>
        ) : null;
      })}
    </div>
  );
}

export function Suggestions({
  items,
  query,
  field,
  explore,
}: {
  items: Item[];
  query: string;
  field: Field;
  explore: (k: Role, v: string) => void;
}) {
  const tokens = words(query);
  if (!tokens.length || field === "title") return null;
  const hits = keys
    .filter((k) => field === "all" || k === field)
    .flatMap((k) => {
      const found = new Set<string>();
      for (const i of items) {
        for (const v of i.meta?.[k] || []) {
          const s = fold(v);
          if (tokens.every((w) => s.includes(w))) found.add(v);
        }
        if (found.size >= 5) break;
      }
      return [...found].slice(0, 5).map((v) => (
        <button key={k + v} onClick={() => explore(k, v)}>
          <span>{roles[k]}</span>
          {v}
        </button>
      ));
    });
  return hits.length ? <div className="suggestions">{hits}</div> : null;
}

function signals(i: Item) {
  const m = i.meta;
  return [
    ...(m?.genres || []).map((v) => ["genre:" + v, 3] as const),
    ...(m?.directors || []).map((v) => ["director:" + v, 5] as const),
    ...(m?.cast || []).map((v) => ["actor:" + v, 2] as const),
    ...(m?.studios || []).map((v) => ["studio:" + v, 1] as const),
    ...(m?.saga ? [["saga:" + m.saga, 8] as const] : []),
    ...(m?.artist ? [["artist:" + m.artist, 6] as const] : []),
  ];
}
export function ranked(
  entries: Item[],
  seeds: Item[],
  key: (i: Item) => string,
  personal: boolean,
) {
  const excluded = new Set(seeds.map(key));
  const scores = new Map<string, number>();
  seeds.slice(0, 24).forEach((i, n) => {
    const duration = i.meta?.seconds || 0;
    const progress = duration ? Math.min(1, i.time / duration) : 0;
    const interest = !personal
      ? 1
      : i.favorite
        ? 2
        : !i.time
          ? 1.4
          : 0.25 + progress;
    const weight = interest / (1 + n * 0.15);
    for (const [label, value] of signals(i))
      scores.set(label, (scores.get(label) || 0) + value * weight);
  });
  if (!scores.size) return [];
  return entries
    .filter((i) => !excluded.has(key(i)) && (!personal || !i.updated))
    .map((i) => ({
      i,
      score: signals(i).reduce(
        (sum, [label]) => sum + (scores.get(label) || 0),
        0,
      ),
    }))
    .filter((v) => v.score > 0)
    .sort((a, b) => b.score - a.score || b.i.added - a.i.added)
    .slice(0, 16)
    .map((v) => v.i);
}

export function Trailer({ id }: { id: string }) {
  const [open, setOpen] = React.useState(false);
  if (!/^[\w-]{11}$/.test(id)) return null;
  return (
    <div className="previewFilm">
      <button aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? "Cerrar tráiler" : "Ver tráiler"}
      </button>
      <a
        className="trailer"
        href={"https://www.youtube.com/watch?v=" + id}
        target="_blank"
        rel="noreferrer"
      >
        YouTube ↗
      </a>
      {open && (
        <iframe
          title="Tráiler de YouTube"
          allowFullScreen
          allow="autoplay; encrypted-media; picture-in-picture"
          referrerPolicy="strict-origin-when-cross-origin"
          src={"https://www.youtube-nocookie.com/embed/" + id + "?autoplay=1"}
        />
      )}
    </div>
  );
}

export function Filmography({
  titles,
  name,
  open,
}: {
  titles: Item[];
  name: string;
  open: (i: Item) => void;
}) {
  const dates = titles
    .map((i) => Number(i.meta?.year))
    .filter((y) => y > 0)
    .sort((a, b) => a - b);
  const genres = new Map<string, number>();
  for (const i of titles)
    for (const g of i.meta?.genres || [])
      genres.set(g, (genres.get(g) || 0) + 1);
  const latest = titles
    .slice()
    .sort((a, b) => Number(b.meta?.year || 0) - Number(a.meta?.year || 0))[0];
  if (!latest) return null;
  return (
    <section className="filmography" aria-label={"Filmografía de " + name}>
      <strong aria-hidden>
        {name
          .trim()
          .split(/\s+/)
          .slice(0, 2)
          .map((s) => s[0])
          .join("")}
      </strong>
      <div>
        <b>
          {titles.length === 1 ? "1 título" : titles.length + " títulos"} en tu
          biblioteca
        </b>
        <p>
          {[...new Set([dates[0], dates.at(-1)])].filter(Boolean).join(" – ")}{" "}
          {Array.from(genres)
            .sort((a, b) => b[1] - a[1])
            .slice(0, 3)
            .map(([g]) => " · " + g)}
        </p>
        <button onClick={() => open(latest)}>
          {latest.meta?.series || latest.title} →
        </button>
      </div>
    </section>
  );
}
