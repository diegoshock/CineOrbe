import React, { useState, useEffect } from "react";
import { Cast, X } from "lucide-react";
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
