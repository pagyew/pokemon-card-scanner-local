"use client";

import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/client.mjs";

export const languages = [
  ["en", "Английский"],
  ["ja", "Японский"],
  ["zh-Hans", "Китайский (упр.)"],
];
export const langName = (code) => languages.find(([key]) => key === code)?.[1] || code || "—";
const languagesFor = (selected) => (selected ? [selected] : languages.map(([code]) => code));
const distinct = (cards) => [...new Map(cards.map((card) => [card.printing_id, card])).values()];
const noCards = [];

export function CardThumb({ card }) {
  const [unavailable, setUnavailable] = useState(false);
  const fallback = card?.printing_id
    ? "/api/catalog/image?printing_id=" + encodeURIComponent(card.printing_id)
    : null;
  const src = card?.image_url || fallback;
  return (
    <span className="scanner-card-thumb" aria-hidden="true">
      {!unavailable && src && (
        <img src={src} alt="" loading="lazy" onError={() => setUnavailable(true)} />
      )}
    </span>
  );
}

export function ChoiceCard({ card, onPick, artOnly, disabled }) {
  return (
    <button
      type="button"
      className="button scanner-card-option"
      disabled={disabled}
      onClick={() => onPick(card)}
    >
      <CardThumb card={card} key={card.printing_id} />
      <span>
        <strong>{card.name}</strong>
        {!artOnly && (
          <small>
            {langName(card.language)} · {card.set_name} {card.number}
          </small>
        )}
      </span>
    </button>
  );
}

export function CardPicker({
  painting,
  language = "",
  skip,
  leads = noCards,
  onPick,
  disabled,
  autoFocus = false,
}) {
  const [query, setQuery] = useState("");
  const [items, setItems] = useState([]);
  const [status, setStatus] = useState("");
  const input = useRef(null);
  useEffect(() => {
    if (autoFocus) input.current?.focus();
  }, [autoFocus]);
  useEffect(() => {
    const controller = new AbortController();
    const eligible = (card) =>
      card.printing_id !== skip &&
      (!painting || card.painting_id === painting) &&
      (!language || card.language === language);
    if (!painting && !query.trim()) {
      setItems([]);
      setStatus("Введи название или номер карты");
      return () => controller.abort();
    }
    const timer = setTimeout(
      async () => {
        const term = query.trim();
        const preferred = term ? [] : leads.filter(eligible);
        setStatus("Ищем карты…");
        try {
          if (painting) {
            const grouped = await Promise.all(
              languagesFor(language).map(async (code) => {
                const params = new URLSearchParams({ painting, language: code, limit: 3 });
                if (term) params.set("q", term);
                const results = await api("/api/art/printings?" + params, undefined, {
                  signal: controller.signal,
                });
                return distinct([
                  ...preferred.filter((card) => card.language === code),
                  ...results.filter(eligible),
                ]);
              }),
            );
            if (controller.signal.aborted) return;
            const matches = distinct([
              ...grouped.map((group) => group[0]).filter(Boolean),
              ...grouped.flat(),
            ]).slice(0, 3);
            setItems(matches);
            setStatus(matches.length ? "" : "Подходящих изданий этой иллюстрации нет");
          } else {
            const params = new URLSearchParams({ q: term, limit: 12 });
            if (language) params.set("language", language);
            const matches = await api("/api/catalog?" + params, undefined, {
              signal: controller.signal,
            });
            if (controller.signal.aborted) return;
            setItems(matches.filter(eligible));
            setStatus(matches.length ? "" : "Карты не найдены");
          }
        } catch (error) {
          if (controller.signal.aborted) return;
          setItems(preferred.slice(0, 3));
          setStatus(preferred.length ? "" : error.message);
        }
      },
      query ? 180 : 0,
    );
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [painting, query, language, skip, leads]);

  return (
    <div className="scanner-card-picker">
      <label className="field">
        <span className="label">
          {painting ? "Номер или название набора" : "Название или номер карты"}
        </span>
        <input
          ref={input}
          className="input"
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </label>
      <p className="scanner-small" role="status">
        {status}
      </p>
      <div className="scanner-card-choices">
        {items
          .filter(
            (card) =>
              (!language || card.language === language) &&
              (!painting || card.painting_id === painting) &&
              card.printing_id !== skip,
          )
          .map((card) => (
            <ChoiceCard key={card.printing_id} card={card} onPick={onPick} disabled={disabled} />
          ))}
      </div>
    </div>
  );
}

export function SearchDialog({ title, open, onClose, language, onPick, disabled }) {
  const ref = useRef(null);
  useEffect(() => {
    const dialog = ref.current;
    if (open && !dialog.open) {
      dialog.showModal();
      dialog.querySelector("input")?.focus();
    } else if (!open && dialog.open) dialog.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      className="scanner-dialog"
      onClose={onClose}
      aria-label={title}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }
      }}
    >
      <header>
        <h2>{title}</h2>
        <button type="button" className="button" onClick={onClose}>
          Закрыть
        </button>
      </header>
      {open && <CardPicker language={language} onPick={onPick} disabled={disabled} autoFocus />}
    </dialog>
  );
}
