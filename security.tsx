import React, { useEffect, useState } from "react";
async function change(action: string, fields: object = {}) {
  const res = await fetch("/api/security", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action, ...fields }),
  });
  if (!res.ok)
    throw Error(
      res.status === 429
        ? "Espera un minuto antes de reintentar."
        : "Revisa los datos y la vigencia del código.",
    );
  return res.json();
}
export function Security() {
  const [enabled, set] = useState<boolean>();
  const [pending, enroll] = useState<{ secret: string; recovery: string }>();
  const [status, say] = useState("");
  const [busy, lock] = useState(false);
  const [devices, list] = useState<
    { agent: string; device: string; started: number; current: boolean }[]
  >([]);
  async function refresh() {
    const res = await fetch("/api/security");
    if (res.ok) list(await res.json());
    else say("Vuelve a iniciar sesión.");
  }
  useEffect(() => {
    refresh().catch(() => say("No se pudieron consultar las sesiones."));
    fetch("/api/session")
      .then((r) => r.json())
      .then((s) =>
        set(s.profiles.find((p: { id: number }) => p.id === s.current).mfa),
      )
      .catch(() => say("Vuelve a iniciar sesión."));
  }, []);
  async function run(action: string, data: object = {}) {
    lock(true);
    say("");
    try {
      const result = await change(action, data);
      if (action === "begin") enroll(result);
      else {
        if (action === "confirm") {
          set(true);
          enroll(undefined);
        }
        await refresh();
        say(
          action === "revoke"
            ? "Dispositivo desconectado."
            : "Se cerraron las demás sesiones.",
        );
      }
    } catch (e) {
      say(String(e));
    } finally {
      lock(false);
    }
  }
  return (
    <section className="security">
      {!window.isSecureContext && (
        <p>
          Conexión HTTP. Configura HTTPS antes de compartir credenciales por una
          red externa.
        </p>
      )}
      {enabled === true && (
        <p>
          Segundo factor activo. Para desactivarlo, inicia sesión con tu
          contraseña y la clave de recuperación de un solo uso.
        </p>
      )}
      {enabled === false && (
        <form
          key={pending ? "confirm" : "begin"}
          onSubmit={(e) => {
            e.preventDefault();
            run(
              pending ? "confirm" : "begin",
              Object.fromEntries(new FormData(e.currentTarget)),
            );
          }}
        >
          {pending ? (
            <>
              <b>Aplicación de autenticación</b>
              <p>
                Añade Cineorbe con esta clave TOTP de 6 dígitos y 30 segundos.
              </p>
              <code>{pending.secret}</code>
              <b>Recuperación de un solo uso</b>
              <code>{pending.recovery}</code>
              <p>
                Guarda la recuperación por separado. No se mostrará de nuevo.
              </p>
              <label>
                Código de la aplicación
                <input
                  name="otp"
                  required
                  inputMode="numeric"
                  pattern="[0-9]{6}"
                  autoComplete="one-time-code"
                />
              </label>
              <button disabled={busy}>Confirmar en 10 minutos</button>
            </>
          ) : (
            <>
              <label>
                Contraseña actual
                <input
                  name="password"
                  type="password"
                  autoComplete="current-password"
                  required
                />
              </label>
              <button disabled={busy}>Configurar segundo factor</button>
            </>
          )}
        </form>
      )}
      <h3>Mis dispositivos</h3>
      {devices.map((d) => (
        <div className="myDevice" key={d.device}>
          <b>{d.current ? "Este dispositivo" : "Sesión activa"}</b>
          <p>
            {new Date(d.started * 1000).toLocaleString()} · {d.agent}
          </p>
          {!d.current && (
            <button
              disabled={busy}
              onClick={() => run("revoke", { device: d.device })}
            >
              Desconectar dispositivo
            </button>
          )}
        </div>
      ))}
      <button disabled={busy} onClick={() => run("others")}>
        Cerrar mis otras sesiones
      </button>
      <span role="status">{status}</span>
    </section>
  );
}
export function Invite({ folders }: { folders: string[] }) {
  const [code, set] = useState("");
  const [status, say] = useState("");
  const [busy, lock] = useState(false);
  async function issue(action: string, data: object = {}) {
    lock(true);
    say("");
    set("");
    try {
      const result = await change(action, data);
      set(result.code || "");
      if (action === "cancel") say("Invitación revocada.");
    } catch (e) {
      say(String(e));
    } finally {
      lock(false);
    }
  }
  return (
    <details
      className="security"
      onToggle={(e) => {
        if (!e.currentTarget.open) set("");
      }}
    >
      <summary>Invitar a una persona</summary>
      <p>
        Un uso durante una hora. Una nueva invitación reemplaza la anterior.
        Comparte el código de forma privada.
      </p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const values = new FormData(e.currentTarget);
          issue("invite", {
            folder: values.get("scope"),
            limit:
              values.get("ageCap") === "" ? null : Number(values.get("ageCap")),
          });
        }}
      >
        <label>
          Biblioteca permitida
          <select name="scope" required>
            <option value="">Seleccionar carpeta</option>
            {folders.map((f) => (
              <option key={f}>{f}</option>
            ))}
          </select>
        </label>
        <label>
          Edad máxima opcional
          <input name="ageCap" type="number" min="0" max="18" />
        </label>
        <button disabled={busy}>Generar invitación</button>
      </form>
      {code && <code>{code}</code>}
      <button disabled={busy} onClick={() => issue("cancel")}>
        Revocar invitación
      </button>
      <span role="status">{status}</span>
    </details>
  );
}
