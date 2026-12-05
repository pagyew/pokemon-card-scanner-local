"use client";

import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, ImageOff, ZoomIn } from "lucide-react";
import { api, langName } from "@/lib/client.mjs";
import { Button, Dialog, IconButton, ArtImage } from "@/components/ui";
import "./card-picker.css";

export const languages = [
  ["en", "Английский"],
  ["ja", "Японский"],
  ["zh-Hans", "Китайский (упр.)"],
];
export { langName };

const empty = [];
const localImage = "/api/catalog/image?";

export function cardImageUrl(card) {
  if (typeof card?.image_url === "string" && card.image_url.startsWith(localImage)) {
    return card.image_url;
  }
  return card?.printing_id
    ? localImage + new URLSearchParams({ printing_id: card.printing_id })
    : null;
}

export function CardThumb({ card }) {
  const src = cardImageUrl(card);
  const [unavailable, setUnavailable] = useState(null);
  return (
    <span className="card-picker-thumb scanner-card-thumb" aria-hidden="true">
      {src && src !== unavailable ? (
        <img
          src={src}
          alt=""
          width="46"
          height="64"
          loading="lazy"
          decoding="async"
          onError={() => setUnavailable(src)}
        />
      ) : (
        <ImageOff size={17} />
      )}
    </span>
  );
}

export function CardDescription({ card, detail }) {
  return (
    <span className="card-picker-description">
      <strong
        lang={
          card.language === "en" ||
          /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(card.name || "")
            ? card.language
            : undefined
        }
      >
        {card.name || "Карта без названия"}
      </strong>
      <small className="card-picker-meta">
        {card.number && <bdi className="card-picker-number">{card.number}</bdi>}
        <span>{langName(card.language)}</span>
      </small>
      {(card.set_name || card.set_code) && <small>{card.set_name || card.set_code}</small>}
      {detail && <small className="card-picker-detail">{detail}</small>}
    </span>
  );
}

export function ChoiceCard({ card, onPick, detail, selected, disabled }) {
  return (
    <Button
      className="card-picker-option"
      data-card-choice
      aria-pressed={typeof selected === "boolean" ? selected : undefined}
      disabled={disabled}
      onClick={() => onPick(card)}
    >
      <CardThumb card={card} />
      <CardDescription
        card={card}
        detail={selected ? ["Выбрана", detail].filter(Boolean).join(" · ") : detail}
      />
    </Button>
  );
}

function focusChoice(event) {
  const { key, target, currentTarget: list } = event;
  if (
    event.defaultPrevented ||
    event.nativeEvent.isComposing ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey ||
    !["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight", "Home", "End"].includes(key)
  )
    return;
  const control = target.closest("[data-card-choice], .card-zoom");
  if (!control || control.closest(".card-picker-results") !== list) return;
  const selector = control.matches(".card-zoom") ? ".card-zoom" : "[data-card-choice]";
  const tiles = Array.from(list.children).flatMap((tile) => {
    const button = tile.querySelector(selector);
    if (!button || button.disabled || !button.getClientRects().length) return [];
    const { top, left, width } = tile.getBoundingClientRect();
    return [{ button, top, x: left + width / 2 }];
  });
  const current = tiles.find((tile) => tile.button === control);
  if (!current) return;

  let next;
  if (key === "Home" || key === "End") {
    next = key === "Home" ? tiles[0] : tiles.at(-1);
  } else {
    const vertical = key === "ArrowDown" || key === "ArrowUp";
    const direction = key === "ArrowDown" || key === "ArrowRight" ? 1 : -1;
    const sameRow = (tile) => Math.abs(tile.top - current.top) < 1;
    const candidates = tiles.filter((tile) =>
      vertical
        ? !sameRow(tile) && direction * (tile.top - current.top) > 0
        : sameRow(tile) && direction * (tile.x - current.x) > 0,
    );
    next = candidates.sort(
      (a, b) =>
        (vertical ? direction * (a.top - b.top) : 0) ||
        Math.abs(a.x - current.x) - Math.abs(b.x - current.x),
    )[0];
  }
  event.preventDefault();
  next?.button.focus();
}

export function CardPicker({
  painting,
  target,
  language = "",
  skip,
  leads = empty,
  choices,
  detailFor,
  selected,
  initial = "",
  label = painting ? "Номер или название выпуска" : "Название или номер карты",
  onPick,
  disabled,
  autoFocus = false,
}) {
  const [query, setQuery] = useState(initial);
  const [page, setPage] = useState(0);
  const [filter, setFilter] = useState("");
  const [preview, setPreview] = useState(null);
  const effectiveLanguage = language || filter;
  const [result, setResult] = useState(null);
  const input = useRef(null);
  const pageSize = target ? 40 : 12;
  const term = query.trim();
  const search = !choices;
  const canSearch = search;
  const scope = JSON.stringify([painting, target, term, effectiveLanguage, page]);
  const current = result?.scope === scope ? result : null;

  useEffect(() => {
    if (!autoFocus) return;
    const frame = requestAnimationFrame(() => input.current?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, [autoFocus]);
  useEffect(() => {
    if (!canSearch) return;
    const controller = new AbortController();
    const timer = setTimeout(
      async () => {
        const params = new URLSearchParams({
          q: term,
          limit: String(pageSize),
          offset: String(page * pageSize),
        });
        if (effectiveLanguage) params.set("language", effectiveLanguage);
        if (!term && !target && !painting) params.set("browse", "1");
        if (painting) params.set("painting", painting);
        if (target) params.set("target", target);
        const path = target
          ? "/api/pokedex/printings"
          : painting
            ? "/api/art/printings"
            : "/api/catalog";
        try {
          const cards = await api(path + "?" + params, undefined, { signal: controller.signal });
          if (!controller.signal.aborted) setResult({ scope, cards });
        } catch (error) {
          if (!controller.signal.aborted) setResult({ scope, error: error.message });
        }
      },
      term ? 160 : 0,
    );
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [canSearch, painting, target, term, effectiveLanguage, page, pageSize, scope]);

  const eligible = (card) =>
    Boolean(card?.printing_id) &&
    card.printing_id !== skip &&
    (!painting || card.painting_id === painting) &&
    (!effectiveLanguage || card.language === effectiveLanguage);
  const fallback = !page && !term ? leads : empty;
  const cards = (choices || current?.cards || fallback).filter(eligible);
  const results = [...new Map(cards.map((card) => [card.printing_id, card])).values()];
  const previewIndex = preview
    ? results.findIndex((card) => card.printing_id === preview.printing_id)
    : -1;
  const status = !canSearch
    ? search
      ? "Введи название или номер карты"
      : ""
    : current?.error
      ? current.error
      : !current
        ? "Ищем карты…"
        : results.length
          ? `Найдено на странице: ${results.length}`
          : "Подходящих карт нет";
  function changePage(next) {
    setResult(null);
    setPage(next);
    input.current?.focus();
  }
  return (
    <div className="card-picker">
      {search && (
        <div className="card-picker-tools">
          <label className="field card-picker-field">
            <span className="label">{label}</span>
            <input
              ref={input}
              className="input"
              name="card-search"
              type="search"
              autoComplete="off"
              value={query}
              onChange={(event) => {
                const value = event.target.value;
                setQuery(value);
                if (value.trim() !== term) setPage(0);
              }}
            />
          </label>
          {!language && (
            <label className="field card-picker-field">
              <span className="label">Язык карты</span>
              <span className="select is-fullwidth">
                <select
                  value={filter}
                  onChange={(e) => {
                    setFilter(e.target.value);
                    setPage(0);
                  }}
                >
                  <option value="">Все языки</option>
                  {languages.map(([id, text]) => (
                    <option key={id} value={id}>
                      {text}
                    </option>
                  ))}
                </select>
              </span>
            </label>
          )}
        </div>
      )}
      <p className="card-picker-status" role="status">
        {status}
      </p>
      <ul className="card-picker-results" aria-label="Карточки" onKeyDown={focusChoice}>
        {results.map((card) => (
          <li key={card.printing_id}>
            <ChoiceCard
              card={card}
              onPick={onPick}
              selected={card.printing_id === selected}
              detail={detailFor?.(card)}
              disabled={disabled}
            />
            <IconButton
              className="card-zoom"
              label={"Рассмотреть " + card.name + " · " + card.number}
              onClick={(event) => {
                event.currentTarget.focus({ preventScroll: true });
                setPreview(card);
              }}
            >
              <ZoomIn aria-hidden size={17} />
            </IconButton>
          </li>
        ))}
      </ul>
      {preview && (
        <Dialog
          title={preview.name}
          focusScope="enlargement"
          onClose={() => setPreview(null)}
          description={[langName(preview.language), preview.set_name, preview.number]
            .filter(Boolean)
            .join(" · ")}
          footer={
            <div className="card-preview-actions">
              {previewIndex !== -1 && results.length > 1 && (
                <div
                  className="card-preview-navigation"
                  role="group"
                  aria-label="Просмотр выпусков"
                >
                  <IconButton
                    label="Предыдущий выпуск"
                    disabled={previewIndex === 0}
                    onClick={() => setPreview(results[previewIndex - 1])}
                  >
                    <ChevronLeft size={20} aria-hidden />
                  </IconButton>
                  <span aria-live="polite">
                    {previewIndex + 1} из {results.length}
                  </span>
                  <IconButton
                    label="Следующий выпуск"
                    disabled={previewIndex === results.length - 1}
                    onClick={() => setPreview(results[previewIndex + 1])}
                  >
                    <ChevronRight size={20} aria-hidden />
                  </IconButton>
                </div>
              )}
              <Button
                variant="primary"
                disabled={disabled}
                onClick={() => {
                  setPreview(null);
                  onPick(preview);
                }}
              >
                Выбрать карту
              </Button>
            </div>
          }
        >
          <div className="card-enlargement">
            <ArtImage card={preview} alt={preview.name} />
          </div>
        </Dialog>
      )}
      {!!(page || current?.cards?.length === pageSize) && (
        <nav className="buttons card-picker-pages" aria-label="Страницы карточек">
          <Button disabled={!page || disabled} onClick={() => changePage(page - 1)}>
            Назад
          </Button>
          <span>Страница {page + 1}</span>
          <Button
            disabled={current?.cards?.length !== pageSize || disabled}
            onClick={() => changePage(page + 1)}
          >
            Дальше
          </Button>
        </nav>
      )}
    </div>
  );
}

export function ScanPrintingChoices({ painting, language = "", leads, disabled, onPick }) {
  const [expanded, setExpanded] = useState(false);
  const candidates = leads.filter(
    (c) => c.painting_id === painting && (!language || c.language === language),
  );
  const representatives = [
    ...new Map(candidates.toReversed().map((c) => [c.language, c])).values(),
  ];
  const shortlist = [
    ...new Map(
      [candidates[0], ...representatives, ...candidates]
        .filter(Boolean)
        .map((c) => [c.printing_id, c]),
    ).values(),
  ].slice(0, 3);
  return (
    <div className="card-picker">
      <CardPicker choices={shortlist} onPick={onPick} disabled={disabled} />
      <Button variant="quiet" onClick={() => setExpanded(true)}>
        Все выпуски иллюстрации
      </Button>
      {expanded && (
        <Dialog
          wide
          title="Выпуски иллюстрации"
          initialFocus="input"
          onClose={() => setExpanded(false)}
        >
          <CardPicker
            painting={painting}
            language={language}
            disabled={disabled}
            onPick={(c) => {
              setExpanded(false);
              onPick(c);
            }}
          />
        </Dialog>
      )}
    </div>
  );
}

export function SearchDialog({ title, open, onClose, language, onPick, disabled }) {
  if (!open) return null;
  return (
    <Dialog wide title={title} onClose={onClose} initialFocus="[name='card-search']">
      <CardPicker language={language} onPick={onPick} disabled={disabled} />
    </Dialog>
  );
}
