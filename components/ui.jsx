"use client";
import { useEffect, useId, useRef, useState } from "react";
import { X, Search, Image as ImageIcon } from "lucide-react";
import { api, langName } from "@/lib/client.mjs";
export function Dialog({ title, onClose, children }) {
  const ref = useRef(null);
  const label = useId();
  useEffect(() => {
    const d = ref.current,
      previous = document.activeElement;
    d.showModal();
    return () => {
      d.close();
      previous?.focus?.();
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className="k-dialog"
      aria-labelledby={label}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === ref.current) onClose();
      }}
    >
      <section className="dialog-inner">
        <header>
          <h2 id={label}>{title}</h2>
          <button className="button mini-icon" type="button" aria-label="Закрыть" onClick={onClose}>
            <X size={18} />
          </button>
        </header>
        {children}
      </section>
    </dialog>
  );
}
export function ArtImage({ card, alt = "", className = "" }) {
  const url =
    typeof card?.image_url === "string" && card.image_url.startsWith("/api/catalog/image?")
      ? card.image_url
      : null;
  const [failed, setFailed] = useState(null);
  if (!url || url === failed)
    return (
      <span className={"art-fallback " + className} aria-label="Нет эталонного изображения">
        <ImageIcon size={28} />
      </span>
    );
  return (
    <img
      className={className}
      src={url}
      alt={alt}
      loading="lazy"
      decoding="async"
      onError={() => setFailed(url)}
    />
  );
}
export function CatalogSearch({
  onChoose,
  painting,
  initial = "",
  language = "",
  label = "Имя или номер карты",
}) {
  const [q, setQ] = useState(initial),
    [rows, setRows] = useState([]),
    [working, setWorking] = useState(false),
    [message, setMessage] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    setMessage("");
    if (!q.trim() && !painting) {
      setRows([]);
      setWorking(false);
      return;
    }
    setWorking(true);
    const timer = setTimeout(async () => {
      try {
        const params = new URLSearchParams({ q, language, limit: "12" });
        if (painting) params.set("painting", painting);
        const cards = await api(
          (painting ? "/api/art/printings?" : "/api/catalog?") + params,
          null,
          { signal: controller.signal },
        );
        if (!controller.signal.aborted) setRows(cards);
      } catch (e) {
        if (!controller.signal.aborted) setMessage(e.message);
      } finally {
        if (!controller.signal.aborted) setWorking(false);
      }
    }, 150);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [q, painting, language]);
  return (
    <div>
      <label className="search-field">
        <Search size={17} />
        <input
          autoComplete="off"
          className="input"
          placeholder={label}
          aria-label={label}
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
      </label>
      {message && (
        <p role="alert" className="issue">
          {message}
        </p>
      )}
      <div aria-live="polite" className="result-list">
        {working ? (
          <p className="muted">Ищем…</p>
        ) : (
          rows.map((c) => (
            <button
              type="button"
              className="result-row"
              key={c.printing_id}
              onClick={() => onChoose(c)}
            >
              <ArtImage card={c} />
              <span>
                <b>{c.name}</b>
                <small>
                  {langName(c.language)} · {c.set_name} · {c.number}
                </small>
              </span>
            </button>
          ))
        )}
        {!working && (q || painting) && !rows.length && !message && (
          <p className="muted">Подходящих карт нет.</p>
        )}
      </div>
    </div>
  );
}
