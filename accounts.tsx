import { Invite } from "./security";
import { Operations } from "./operations";
import { Avatar } from "./experience";
import React, { useState, useEffect, useRef } from "react";
import { LogOut, Settings, Upload, ArrowRight, X } from "lucide-react";
type Account = {
  photo?: string;
  kids: boolean;
  avatar: number;
  pin: boolean;
  mfa: boolean;
  limit: number | null;
  id: number;
  name: string;
  folder: string | null;
  enabled: boolean;
};
type Session = {
  keyRequired: boolean;
  current: number | null;
  setup: boolean;
  profiles: Account[];
};
type Stats = {
  tmdb: boolean;
  libraries: {
    root: string;
    label: string;
    kind: string;
    locale: string;
    provider: string;
    count: number;
  }[];
  uploads: boolean;
  scanning: boolean;
  last: number;
  errors: number;
  encoder: string;
  recent: {
    client: string;
    mode: string;
    paused: boolean;
    height: number;
    name: string;
    path: string;
    seconds: number;
  }[];
  folders: string[];
  total: number;
  ready: number;
  busy: boolean;
};
async function request(path: string, body?: unknown) {
  const res = await fetch(
    "/api/" + path,
    body === undefined
      ? {}
      : {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        },
  );
  if (res.status === 401 && path !== "login") location.reload();
  if (!res.ok)
    throw Error(
      (
        {
          401: "Comprueba la contraseña, el PIN y el segundo factor.",
          403: "Comprueba la clave inicial en /config/setup-key.",
          409: "El nombre ya está en uso.",
          429: "Espera un minuto antes de reintentar.",
          400: "Revisa los datos del formulario.",
        } as Record<number, string>
      )[res.status] || "No se pudo completar la operación.",
    );
  return res;
}
function Password({ optional = false, login = false }) {
  return (
    <label>
      {optional ? "Nueva contraseña (opcional)" : "Contraseña"}
      <input
        name="password"
        required={!optional}
        minLength={10}
        maxLength={128}
        type="password"
        autoComplete={login ? "current-password" : "new-password"}
        placeholder="Mínimo 10 caracteres"
      />
    </label>
  );
}
function Admin({
  profiles,
  update,
  close,
}: {
  profiles: Account[];
  update: () => Promise<void>;
  close: () => void;
}) {
  const [stats, S] = useState<Stats>(),
    [id, I] = useState(0),
    [message, M] = useState(""),
    [saving, B] = useState(false),
    [uploading, U] = useState(false),
    [report, R] = useState<string[]>([]);
  const dialog = useRef<HTMLDialogElement>(null);
  const user = profiles.find((p) => p.id === id);
  async function refresh() {
    try {
      S(await (await request("admin")).json());
    } catch (e) {
      M(String(e));
    }
  }
  useEffect(() => {
    dialog.current?.showModal();
    refresh();
    const t = setInterval(() => {
      if (!document.hidden) refresh();
    }, 5000);
    return () => clearInterval(t);
  }, []);
  async function save(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    B(true);
    try {
      const data = Object.fromEntries(new FormData(form));
      if (data.folder === "!")
        return M("Elige una carpeta o toda la biblioteca.");
      await request("admin", {
        id,
        ...data,
        limit: data.limit === "" ? null : Number(data.limit),
        clearPin: data.clearPin === "on",
        folder: data.folder === "*" ? "" : String(data.folder).slice(1),
      });
      await update();
      I(0);
      form.reset();
      M("Cambios guardados.");
    } catch (e) {
      M(String(e));
    } finally {
      B(false);
    }
  }
  async function upload(files: File[]) {
    if (!files.length) return;
    U(true);
    R([]);
    for (const file of files) {
      let result = "Sin conexión";
      try {
        const response = await fetch(
          "/api/upload/" + encodeURIComponent(file.name),
          { method: "POST", headers: { "X-Cineorbe": "upload" }, body: file },
        );
        result = response.ok
          ? "Importado"
          : response.status === 409
            ? "Ya existe"
            : response.status === 413
              ? "Supera 32 GiB"
              : response.status === 400
                ? "Vídeo no válido"
                : "Comprueba la sesión y los permisos de escritura";
      } catch {}
      R((old) => [...old, file.name + " · " + result]);
    }
    U(false);
    refresh();
  }
  return (
    <dialog
      className="panel"
      ref={dialog}
      onCancel={(e) => {
        if (uploading) e.preventDefault();
      }}
      onClose={close}
    >
      <button
        className="close"
        aria-label="Cerrar panel"
        disabled={uploading}
        onClick={() => dialog.current?.close()}
      >
        <X />
      </button>
      <small>Administración</small>
      <h2>Tu servidor</h2>
      {stats && (
        <details className="detect">
          <summary>Asistente de configuración</summary>
          <ol>
            <li>
              <b>Carpetas de Unraid</b>
              <p>
                {stats.folders.length
                  ? stats.folders.join(" · ")
                  : "Revisa los montajes de /media y los permisos de lectura de 99:100."}
              </p>
            </li>
            <li>
              <b>Biblioteca</b>
              <p>
                {stats.total
                  ? stats.ready +
                    " de " +
                    stats.total +
                    " archivos analizados. Comprueba el tipo de cada biblioteca."
                  : "Añade contenido a las carpetas montadas y actualiza la biblioteca."}
              </p>
            </li>
            <li>
              <b>Reproducción</b>
              <p>
                {stats.encoder === "libx264"
                  ? "Codificación por CPU. Si esperabas una GPU, comprueba el dispositivo asignado en Docker."
                  : "Codificador detectado · " + stats.encoder}
              </p>
            </li>
            <li>
              <b>Acceso</b>
              <p>
                {profiles.length > 1
                  ? "Ya tienes perfiles. Revisa sus límites de edad."
                  : "Crea un perfil o una invitación para cada persona."}
              </p>
            </li>
          </ol>
        </details>
      )}
      {stats && (
        <section className="detect">
          <h3>Carátulas</h3>
          <p>
            Abre una biblioteca y elige proveedor y país. Automático busca en
            Apple y después en Cinemeta, sin claves. Cinemeta ofrece imágenes
            internacionales.
          </p>
          <button
            onClick={() =>
              dialog.current
                ?.querySelector("#providerLibraries")
                ?.scrollIntoView({ block: "start" })
            }
          >
            Elegir proveedor y país
          </button>
          {stats.tmdb && (
            <p>
              TMDB disponible. Este producto utiliza la API de TMDB, pero TMDB
              no lo respalda ni certifica.
            </p>
          )}
        </section>
      )}
      <Operations />
      {stats && <Invite folders={stats.folders} />}
      {stats && (
        <div className="stats">
          <div>
            <b>{stats.total}</b>Archivos
          </div>
          <div>
            <b>{stats.ready}</b>Analizados
          </div>
          <div>
            <b>{stats.busy ? "En uso" : "Libre"}</b>Conversión
          </div>
        </div>
      )}
      <p>
        {stats?.scanning
          ? "Indexando…"
          : stats?.last
            ? "Último análisis · " +
              new Date(stats.last * 1000).toLocaleString()
            : "Preparando catálogo"}{" "}
        · {stats?.errors || 0} errores
      </p>
      {stats && (
        <>
          <h2>Reproducción · {stats.recent.length}</h2>
          <p>
            Codificador preferido ·{" "}
            {stats.encoder === "libx264" ? "CPU" : stats.encoder}
          </p>
          {stats.recent.map((r) => (
            <div className="live-session" key={r.client + r.name}>
              <b>
                {r.name} · {r.paused ? "En pausa" : "Reproduciendo"}
              </b>
              <p>{r.path}</p>
              {r.mode} {r.height ? "· " + r.height + "p" : ""} ·{" "}
              {Math.floor(r.seconds / 60)} min {Math.floor(r.seconds % 60)} s
            </div>
          ))}
        </>
      )}
      <h2 id="providerLibraries">Bibliotecas</h2>
      <p>
        Monta cada colección en una subcarpeta de /media. Los cambios de nombre
        afectan solo al catálogo.
      </p>
      <p>
        Cada ruta pertenece a una biblioteca. Seleccionarla la mueve aquí.
        Quitar una biblioteca conserva sus archivos y permisos.
      </p>
      {stats &&
        [
          ...new Set(
            stats.libraries
              .filter((l) => l.kind !== "disabled")
              .map((l) => l.label),
          ),
          "",
        ].map((previous) => {
          const group = stats.libraries.filter(
            (l) => l.kind !== "disabled" && l.label === previous,
          );
          const lib = group[0];
          async function submit(data: object) {
            try {
              await request("libraries", data);
              await refresh();
              R([previous ? "Biblioteca actualizada." : "Biblioteca creada."]);
            } catch (err) {
              R([String(err)]);
            }
          }
          return (
            <details key={previous + JSON.stringify(group.map((l) => l.root))}>
              <summary>{previous || "+ Crear biblioteca"}</summary>
              <form
                className="mount"
                onSubmit={async (e) => {
                  e.preventDefault();
                  const f = new FormData(e.currentTarget);
                  const roots = f.getAll("paths");
                  if (!roots.length) {
                    R(["Selecciona al menos una carpeta."]);
                    return;
                  }
                  await submit({
                    ...Object.fromEntries(f),
                    previous: previous || undefined,
                    roots,
                  });
                }}
              >
                <input
                  name="label"
                  aria-label="Nombre de biblioteca"
                  defaultValue={previous}
                  maxLength={60}
                  required
                  placeholder="Nombre de biblioteca"
                />
                <select
                  name="kind"
                  aria-label="Contenido"
                  defaultValue={lib?.kind}
                >
                  {Object.entries({
                    auto: "Automática",
                    movie: "Películas",
                    series: "Series",
                    anime: "Anime",
                    documentary: "Documentales",
                    personal: "Personal",
                  }).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
                <div className="providerFields">
                  <label>
                    Proveedor de carátulas
                    <select
                      name="provider"
                      defaultValue={
                        lib?.provider === "legacy"
                          ? stats.tmdb
                            ? "tmdb"
                            : "local"
                          : lib?.provider || "auto"
                      }
                    >
                      <option value="auto">
                        Automático · Apple y Cinemeta
                      </option>
                      <option value="apple">Apple · catálogo regional</option>
                      <option value="cinemeta">Cinemeta · ID de IMDb</option>
                      {stats.tmdb && <option value="tmdb">TMDB</option>}
                      <option value="local">Solo archivos locales</option>
                    </select>
                  </label>
                  <label>
                    País de las carátulas
                    <select name="locale" defaultValue={lib?.locale || "es-ES"}>
                      {[
                        ...new Set([
                          "es-AR",
                          "es-BO",
                          "es-CL",
                          "es-CO",
                          "es-CR",
                          "es-CU",
                          "es-EC",
                          "es-SV",
                          "es-ES",
                          "es-US",
                          "es-GT",
                          "es-HN",
                          "es-MX",
                          "es-NI",
                          "es-PA",
                          "es-PY",
                          "es-PE",
                          "es-PR",
                          "es-DO",
                          "es-UY",
                          "es-VE",
                          "pt-BR",
                          "en-CA",
                          "en-US",
                          "en-GB",
                          "fr-FR",
                          "de-DE",
                          "it-IT",
                          "ja-JP",
                          "pt-PT",
                          lib?.locale || "es-ES",
                        ]),
                      ].map((code) => (
                        <option key={code} value={code}>
                          {new Intl.DisplayNames(["es"], { type: "region" }).of(
                            code.slice(-2),
                          )}{" "}
                          ·{" "}
                          {new Intl.DisplayNames(["es"], {
                            type: "language",
                          }).of(code.slice(0, 2))}
                        </option>
                      ))}
                    </select>
                  </label>
                  <small>
                    Al guardar se analizan los títulos de esta biblioteca. Los
                    proveedores en línea reciben títulos o identificadores. Las
                    bibliotecas personales siempre son locales.
                  </small>
                </div>
                {stats.libraries.map((l) => (
                  <label key={l.root}>
                    <input
                      type="checkbox"
                      name="paths"
                      value={l.root}
                      defaultChecked={group.includes(l)}
                    />{" "}
                    /media/{l.root} · {l.count} ·{" "}
                    {l.kind === "disabled" ? "Disponible" : l.label}
                  </label>
                ))}
                <button>Guardar</button>
                {previous && (
                  <button
                    type="button"
                    onClick={() => {
                      if (
                        confirm(
                          "¿Quitar " +
                            previous +
                            " del catálogo? Se conservarán los archivos.",
                        )
                      )
                        submit({ previous, roots: [] });
                    }}
                  >
                    Quitar
                  </button>
                )}
              </form>
            </details>
          );
        })}
      {stats?.uploads && (
        <label className="upload">
          <Upload size={18} />
          {uploading ? "Importando…" : "Importar vídeos"}
          <input
            type="file"
            accept=".mp4,.webm,.mkv,.m4v,.mov,.avi"
            multiple
            disabled={uploading}
            onChange={(e) => {
              upload(Array.from(e.target.files || []));
              e.target.value = "";
            }}
          />
        </label>
      )}
      <button
        onClick={() =>
          request("scan", {})
            .then(() => R(["Análisis solicitado."]))
            .catch((e) => R([String(e)]))
        }
      >
        Analizar ahora
      </button>
      <button
        onClick={() =>
          request("scan", { metadata: true })
            .then(() => R(["Actualizando fichas y carátulas."]))
            .catch((e) => R([String(e)]))
        }
      >
        Actualizar fichas
      </button>
      <button
        disabled={stats?.scanning}
        onClick={() =>
          request("scan", { retry: true })
            .then(() =>
              R([
                "Revisando solo las identificaciones pendientes y los archivos nuevos o modificados.",
              ]),
            )
            .catch((e) => R([String(e)]))
        }
      >
        Reintentar carátulas pendientes
      </button>
      <div role="status">
        {report.map((r, i) => (
          <p key={i}>{r}</p>
        ))}
      </div>
      <hr />
      <h2>Cuentas y permisos</h2>
      <label>
        Cuenta
        <select
          value={id}
          onChange={(e) => {
            I(+e.target.value);
            M("");
          }}
        >
          <option value={0}>Crear cuenta</option>
          {profiles
            .filter((p) => p.id !== 1)
            .map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
                {p.enabled ? "" : " · Pendiente de activación"}
              </option>
            ))}
        </select>
      </label>
      <form key={id + String(!!stats)} onSubmit={save}>
        <label>
          Nombre
          <input
            name="name"
            required
            maxLength={32}
            defaultValue={user?.name}
          />
        </label>
        <Password optional={user?.enabled} />
        <label>
          PIN adicional {user?.pin ? "· activo" : "· opcional"}
          <input
            type="password"
            name="pin"
            inputMode="numeric"
            autoComplete="new-password"
            pattern="[0-9]{4,8}"
            placeholder={user?.pin ? "Vacío conserva el PIN" : "4 a 8 cifras"}
          />
        </label>
        {user?.pin && (
          <label className="clearPin">
            <input type="checkbox" name="clearPin" /> Quitar PIN
          </label>
        )}
        <label>
          Control parental · edad máxima
          <input
            name="limit"
            type="number"
            min="0"
            max="18"
            defaultValue={user?.limit ?? ""}
            placeholder="Sin límite"
          />
        </label>
        <p>
          Al fijar un límite se ocultan los archivos sin clasificar. Asigna la
          edad mínima en cada ficha o episodio.
        </p>
        <label>
          Acceso a vídeos
          <select
            name="folder"
            required
            defaultValue={
              user?.folder == null ? "!" : user.folder ? "/" + user.folder : "*"
            }
          >
            <option disabled value="!">
              Selecciona el acceso
            </option>
            <option value="*">Toda la biblioteca</option>
            {stats?.folders.map((f) => (
              <option key={f} value={"/" + f}>
                Solo {f}
              </option>
            ))}
          </select>
        </label>
        <p>
          Los perfiles con edad máxima de 12 años o menos usan Cineorbe Kids.
          Las cuentas limitadas solo ven esa carpeta y sus subcarpetas. Editar
          una cuenta cierra sus sesiones.
        </p>
        <button type="submit" disabled={saving || !stats}>
          {id ? "Guardar cambios" : "Crear cuenta"}
        </button>
        <div role="status">{message}</div>
      </form>
    </dialog>
  );
}
export function Access({
  children,
}: {
  children: (
    id: number,
    controls: React.ReactNode,
    open: () => void,
    kidName: string,
  ) => React.ReactNode;
}) {
  const [joining, join] = useState(false);
  const [selected, choose] = useState(1);
  const [session, S] = useState<Session>(),
    [admin, A] = useState(false),
    [error, E] = useState(""),
    [busy, B] = useState(false),
    [version, V] = useState(0);
  async function update() {
    S(await (await request("session")).json());
  }
  useEffect(() => {
    update().catch(() => E("No se pudo conectar al servidor."));
    const changed = (e: StorageEvent) => {
      if (e.key === "cineorbe.auth") location.reload();
    };
    window.addEventListener("storage", changed);
    return () => window.removeEventListener("storage", changed);
  }, []);
  async function authenticate(path: string, data: unknown) {
    B(true);
    E("");
    try {
      if (path === "redeem") {
        const id = await (await request(path, data)).json();
        await update();
        choose(id);
        join(false);
        E("Cuenta creada. Ingresa tu contraseña.");
        return;
      }
      await request(path, data);
      localStorage.setItem("cineorbe.auth", String(Date.now()));
      await update();
    } catch (e) {
      E(String(e));
    } finally {
      B(false);
    }
  }
  if (!session) return <main>{error || "Cargando…"}</main>;
  const { current, profiles, setup } = session;
  const account = profiles.find((p) => p.id === selected);
  if (!current)
    return (
      <main>
        <article className="welcome">
          <strong>
            <img src="/icon.svg" alt="" />
            cineorbe
          </strong>
          <form
            className={setup ? "signin" : "signin picker"}
            onSubmit={(e) => {
              e.preventDefault();
              const data = Object.fromEntries(new FormData(e.currentTarget));
              authenticate(setup ? "setup" : joining ? "redeem" : "login", {
                ...data,
                id: Number(data.id),
              });
            }}
          >
            <small>{setup ? "Primer inicio" : "Tu biblioteca"}</small>
            <h2>{setup ? "Configura Cineorbe" : "¿Quién va a ver?"}</h2>
            {joining ? (
              <>
                <label>
                  Código de invitación
                  <input required name="code" autoComplete="off" />
                </label>
                <label>
                  Tu nombre
                  <input required name="name" maxLength={32} />
                </label>
              </>
            ) : setup ? (
              <>
                <p>
                  Crea la cuenta administradora. Después podrás organizar
                  bibliotecas y configurar el acceso de tu familia.
                </p>
                <label>
                  Nombre
                  <input
                    name="name"
                    required
                    autoComplete="username"
                    maxLength={32}
                    defaultValue="Principal"
                  />
                </label>
              </>
            ) : (
              <div className="people" role="radiogroup" aria-label="Cuenta">
                {profiles
                  .filter((p) => p.enabled)
                  .map((p) => (
                    <label key={p.id} className="person">
                      <input
                        type="radio"
                        name="id"
                        value={p.id}
                        checked={p.id === selected}
                        onChange={() => {
                          choose(p.id);
                          E("");
                        }}
                      />
                      <span>
                        <Avatar n={p.avatar} photo={p.photo} />
                      </span>
                      <b>{p.name}</b>
                      {p.pin && <em>PIN</em>}
                    </label>
                  ))}
              </div>
            )}
            {setup && session.keyRequired && (
              <label>
                Clave inicial de /config/setup-key
                <input name="key" type="password" required autoComplete="off" />
              </label>
            )}
            <Password
              key={joining ? "new" : selected}
              login={!setup && !joining}
            />
            {!joining && !setup && account?.mfa && (
              <label>
                Segundo factor o recuperación
                <input
                  key={selected}
                  name="otp"
                  type="password"
                  required
                  autoComplete="one-time-code"
                  maxLength={32}
                />
              </label>
            )}
            {!joining && !setup && account?.pin && (
              <label>
                PIN de perfil
                <input
                  key={selected}
                  name="pin"
                  type="password"
                  required
                  inputMode="numeric"
                  pattern="[0-9]{4,8}"
                  autoComplete="off"
                />
              </label>
            )}
            <div role="alert">{error}</div>
            <button type="submit" disabled={busy}>
              {busy
                ? "Un momento…"
                : setup
                  ? "Crear administrador"
                  : joining
                    ? "Aceptar invitación"
                    : "Entrar"}
              <ArrowRight size={18} />
            </button>
            {!setup && (
              <button
                type="button"
                onClick={() => {
                  join(!joining);
                  E("");
                }}
              >
                {joining
                  ? "Volver al inicio de sesión"
                  : "Tengo una invitación"}
              </button>
            )}
          </form>
        </article>
      </main>
    );
  const open = () => A(true);
  const controls = (
    <div className="profiles">
      {current === 1 && (
        <button
          onClick={open}
          aria-label="Administración"
          title="Administración"
        >
          <Settings size={18} />
        </button>
      )}
      <button
        aria-label="Salir"
        title={"Salir · " + profiles.find((p) => p.id === current)?.name}
        onClick={() => authenticate("logout", {})}
      >
        <span>{profiles.find((p) => p.id === current)?.name}</span>
        <LogOut size={17} />
      </button>
    </div>
  );
  return (
    <>
      {error && <div role="alert">{error}</div>}
      <React.Fragment key={version}>
        {children(
          current,
          controls,
          open,
          profiles.find((p) => p.id === current && p.kids)?.name || "",
        )}
      </React.Fragment>
      {admin && (
        <Admin
          profiles={profiles}
          update={update}
          close={() => {
            A(false);
            V((v) => v + 1);
          }}
        />
      )}
    </>
  );
}
