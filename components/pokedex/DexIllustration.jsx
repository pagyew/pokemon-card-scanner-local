"use client";

import { useEffect, useRef, useState } from "react";
import { Star } from "lucide-react";
import { CardDescription, CardPicker, CardThumb } from "@/components/CardPicker.jsx";
import { Button, Dialog } from "@/components/ui";
import { CardArt, dexApi, dexNumber, statusLabels } from "@/lib/dex/client.jsx";
import { dexTargetName } from "./DexVisuals.jsx";
import "./dex-illustration.css";

const empty = [];

export function DexIllustration({
  target,
  catalogChoices,
  onSave,
  onReset,
  onFavorite,
  onClose,
  busy,
  error,
}) {
  const owned = target.owned_prints || empty;
  const [inventory, setInventory] = useState(() => owned.length > 0);
  const [preview, setPreview] = useState(null);
  const [savedCard, setSavedCard] = useState(null);
  const previewPanel = useRef(null);
  const previewHeading = useRef(null);
  const preferred = target.preferred_print_id;

  useEffect(() => {
    if (!preferred || target.preferred_print) return;
    const controller = new AbortController();
    const params = new URLSearchParams({ q: preferred, limit: "1" });
    dexApi("/api/catalog?" + params, undefined, controller.signal)
      .then(([card]) => {
        if (!controller.signal.aborted && card?.printing_id === preferred) setSavedCard(card);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [preferred, target.preferred_print]);

  const selected = preview?.printing_id ?? preferred;
  const details =
    preview || target.preferred_print || (savedCard?.printing_id === preferred ? savedCard : null);

  function inspect(card) {
    setPreview(card);
    requestAnimationFrame(() => {
      previewHeading.current?.focus({ preventScroll: true });
      if (window.matchMedia("(max-width: 720px)").matches)
        previewPanel.current?.scrollIntoView({ block: "start" });
    });
  }

  return (
    <Dialog
      wide
      title={dexTargetName(target)}
      description={["№ " + dexNumber(target), statusLabels[target.status]]
        .filter(Boolean)
        .join(" · ")}
      onClose={onClose}
    >
      <div className="dex-illustration">
        <section className="dex-illustration-preview" ref={previewPanel}>
          <h3 ref={previewHeading} tabIndex={-1}>
            {preview ? "Предпросмотр" : preferred ? "Текущая иллюстрация" : "Игровой образ"}
          </h3>
          <div className="dex-illustration-art">
            {preview ? (
              <CardThumb card={preview} large />
            ) : (
              <CardArt target={target} eager exactForm />
            )}
          </div>
          {details && <CardDescription card={details} showArtist />}
          <div className="dex-illustration-actions">
            <Button
              variant="primary"
              disabled={!preview || selected === preferred || busy}
              onClick={() => onSave(preview)}
            >
              Показывать в покедексе
            </Button>
            {preferred && onReset && (
              <Button variant="quiet" disabled={busy} onClick={onReset}>
                Вернуть игровой образ
              </Button>
            )}
            {onFavorite && (
              <Button
                variant="quiet"
                aria-pressed={Boolean(target.favorite)}
                disabled={busy}
                onClick={() => onFavorite(!target.favorite)}
              >
                <Star size={17} fill={target.favorite ? "currentColor" : "none"} aria-hidden />
                Избранное
              </Button>
            )}
          </div>
          {error && (
            <p className="issue" role="alert">
              {error}
            </p>
          )}
        </section>
        <section className="dex-illustration-gallery" aria-label="Выбор иллюстрации">
          <div className="dex-illustration-sources" role="group" aria-label="Источник карты">
            <Button aria-pressed={inventory} onClick={() => setInventory(true)}>
              Коллекция
            </Button>
            <Button aria-pressed={!inventory} onClick={() => setInventory(false)}>
              Каталог
            </Button>
          </div>
          {inventory && !owned.length ? (
            <p role="status" className="card-desk-muted">
              В коллекции пока нет карт этой позиции. Выбери иллюстрацию из каталога.
            </p>
          ) : (
            <CardPicker
              key={inventory ? "inventory" : "catalog"}
              choices={inventory ? owned : catalogChoices}
              target={target.id}
              label="Имя, номер или набор"
              selected={selected}
              onPreview={inspect}
              compactArt
            />
          )}
        </section>
      </div>
    </Dialog>
  );
}
