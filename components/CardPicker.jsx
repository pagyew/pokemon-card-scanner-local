"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { ChevronDown, ChevronLeft, ChevronRight, ImageOff, ZoomIn } from "lucide-react";
import { api, langName } from "@/lib/client.mjs";
import { Button, Dialog, IconButton } from "@/components/ui";
import "./card-picker.css";

export const languages = [
  ["en", "Английский"],
  ["ja", "Японский"],
  ["zh-Hans", "Китайский (упр.)"],
];
export { langName };

const empty = [];
const localImage = "/api/catalog/image?";

export function cardImageUrl(card, reference = false) {
  if (!card?.printing_id && !(reference && card?.painting_id)) return null;
  const params = new URLSearchParams(
    card.printing_id ? { printing_id: card.printing_id } : { painting_id: card.painting_id },
  );
  if (typeof card.image_url === "string" && card.image_url.startsWith(localImage)) {
    const supplied = new URLSearchParams(card.image_url.slice(localImage.length));
    const variant = supplied.get("variant_id");
    if (
      variant &&
      supplied.get("printing_id") === card.printing_id &&
      card.variants?.some(({ id }) => id === variant)
    )
      params.set("variant_id", variant);
  }
  if (reference) params.set("reference", "art");
  return localImage + params;
}

export function CardThumb({ card, large = false, reference = false }) {
  const src = cardImageUrl(card, reference);
  const [unavailable, setUnavailable] = useState(null);
  const hasImage = src && (reference || card.image_status !== "unavailable") && src !== unavailable;
  const missingLabel = reference
    ? "Эталон рисунка недоступен"
    : card?.image_status === "unavailable"
      ? "Нет локального изображения"
      : "Эталон издания недоступен";
  return (
    <span
      className={large ? "card-enlargement" : "card-picker-thumb scanner-card-thumb"}
      data-reference-unavailable={!hasImage || undefined}
      title={
        !hasImage
          ? missingLabel
          : reference
            ? "Эталон рисунка. Возможно другое издание."
            : undefined
      }
    >
      {hasImage ? (
        <img
          src={src}
          alt={large ? (reference ? `Эталон рисунка · ${card.name ?? "Карта"}` : card.name) : ""}
          width={large ? 286 : 46}
          height={large ? 400 : 64}
          loading={large ? "eager" : "lazy"}
          decoding="async"
          onError={() => setUnavailable(src)}
        />
      ) : (
        <span className="card-picker-missing">
          <ImageOff size={large ? 25 : 17} aria-hidden />
          <span>{missingLabel}</span>
        </span>
      )}
    </span>
  );
}

export function CardDescription({ card, detail, showArtist = false, artworkOnly = false }) {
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
      {!artworkOnly && (
        <small className="card-picker-meta">
          {card.number && <bdi className="card-picker-number">{card.number}</bdi>}
          <span>{langName(card.language)}</span>
        </small>
      )}
      {!artworkOnly && (card.set_name || card.set_code) && (
        <small>{card.set_name || card.set_code}</small>
      )}
      {showArtist && card.illustrator && <small>Худ. {card.illustrator}</small>}
      {detail && <small className="card-picker-detail">{detail}</small>}
    </span>
  );
}

export function ChoiceCard({
  card,
  onPick,
  detail,
  selected,
  disabled,
  compact = false,
  reference = false,
  artworkOnly = false,
}) {
  return (
    <Button
      className="card-picker-option"
      data-card-choice
      aria-pressed={typeof selected === "boolean" ? selected : undefined}
      disabled={disabled}
      onClick={() => onPick(card)}
    >
      <CardThumb card={card} reference={reference} />
      <CardDescription
        card={card}
        artworkOnly={artworkOnly}
        showArtist={!compact}
        detail={selected ? ["Выбрана", detail].filter(Boolean).join(" · ") : detail}
      />
    </Button>
  );
}

export function ComparePrintings({ original, other, alternatives, onChange, onPick, disabled }) {
  const sharedCredit =
    original.illustrator && original.illustrator === other.illustrator
      ? original.illustrator
      : null;
  return (
    <div className="print-comparison">
      {alternatives.length > 1 && (
        <label className="field">
          <span className="label">С чем сравнить</span>
          <span className="select is-fullwidth">
            <select value={other.printing_id} onChange={(event) => onChange(event.target.value)}>
              {alternatives.map((card) => (
                <option key={card.printing_id} value={card.printing_id}>
                  {[card.name, card.number, langName(card.language), card.set_name || card.set_code]
                    .filter(Boolean)
                    .join(" · ")}
                </option>
              ))}
            </select>
          </span>
        </label>
      )}
      <div className="print-comparison-pair">
        {[original, other].map((card) => (
          <section
            className="print-specimen"
            key={card.printing_id}
            aria-label={[card.name, card.number, langName(card.language)]
              .filter(Boolean)
              .join(" · ")}
          >
            <CardThumb card={card} large />
            <CardDescription card={card} showArtist={!sharedCredit} />
            <Button
              disabled={disabled}
              onClick={() => onPick(card)}
              aria-label={[
                "Выбрать",
                card.name,
                card.number,
                langName(card.language),
                card.set_name || card.set_code,
              ]
                .filter(Boolean)
                .join(" ")}
            >
              Выбрать
            </Button>
          </section>
        ))}
      </div>
      {sharedCredit && <p className="print-comparison-credit">Худ. {sharedCredit}</p>}
    </div>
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
  compactArt = false,
  reference = false,
  artworkOnly = false,
}) {
  const [query, setQuery] = useState(initial);
  const [page, setPage] = useState(0);
  const [filter, setFilter] = useState("");
  const [localOnly, setLocalOnly] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const filtersId = useId();
  const [preview, setPreview] = useState(null);
  const [comparisonId, setComparisonId] = useState(null);
  const comparisonToggle = useRef(null);
  const returnToGallery = useRef(null);
  const previewRef = useRef(null);
  const previewHeading = useRef(null);
  const previewTitleId = useId();
  const viewing = Boolean(preview);
  const effectiveLanguage = language || filter;
  const [result, setResult] = useState(null);
  const input = useRef(null);
  const resultsHeading = useRef(null);
  const pageSize = target ? 40 : 12;
  const term = query.trim();
  const search = !choices;
  const canSearch = search;
  const activeFilters = [
    term && "«" + term + "»",
    filter && langName(filter),
    localOnly && "Локальные изображения",
  ].filter(Boolean);
  const scope = JSON.stringify([painting, target, term, effectiveLanguage, localOnly, page]);
  const current = result?.scope === scope ? result : null;

  useEffect(() => {
    if (!autoFocus) return;
    const frame = requestAnimationFrame(() => {
      const field = input.current;
      const focus = window.matchMedia("(pointer: coarse)").matches
        ? field?.closest("dialog")?.querySelector(".modal-card-title")
        : field;
      focus?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [autoFocus]);
  useEffect(() => {
    if (!canSearch) return;
    const controller = new AbortController();
    const timer = setTimeout(
      async () => {
        const params = new URLSearchParams({
          q: term,
          limit: String(pageSize + 1),
          offset: String(page * pageSize),
        });
        if (effectiveLanguage) params.set("language", effectiveLanguage);
        if (localOnly) params.set("images", "local");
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
  }, [canSearch, painting, target, term, effectiveLanguage, localOnly, page, pageSize, scope]);

  useLayoutEffect(() => {
    const former = returnToGallery.current;
    if (!former) return;
    if (viewing) {
      if (former.scroller === document.scrollingElement) {
        previewRef.current?.scrollIntoView({ block: "start" });
      } else {
        former.scroller.scrollTop = 0;
      }
      previewHeading.current?.focus({ preventScroll: true });
    } else {
      former.scroller.scrollTop = former.position;
      (former.trigger.isConnected ? former.trigger : input.current)?.focus({ preventScroll: true });
      returnToGallery.current = null;
    }
  }, [viewing]);
  useEffect(() => {
    if (!viewing) return;
    function closeByKeyboard(event) {
      if (
        event.key !== "Escape" ||
        event.isComposing ||
        !previewRef.current?.contains(event.target)
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      if (comparisonId) {
        setComparisonId(null);
        comparisonToggle.current?.focus({ preventScroll: true });
      } else {
        setPreview(null);
      }
    }
    // The parent dialog also captures Escape, so handle this inner view before React's document listener.
    window.addEventListener("keydown", closeByKeyboard, true);
    return () => window.removeEventListener("keydown", closeByKeyboard, true);
  }, [viewing, comparisonId]);

  function selectPreview(card) {
    setPreview(null);
    setComparisonId(null);
    onPick(card);
  }

  function openPreview(trigger, card) {
    const scroller = trigger.closest(".modal-card-body") || document.scrollingElement;
    returnToGallery.current = { trigger, scroller, position: scroller.scrollTop };
    setComparisonId(null);
    setPreview(card);
  }

  const eligible = (card) =>
    Boolean(card?.printing_id) &&
    card.printing_id !== skip &&
    (!painting || card.painting_id === painting) &&
    (!effectiveLanguage || card.language === effectiveLanguage);
  const fallback = !page && !term && !localOnly ? leads : empty;
  const hasNext = (current?.cards?.length ?? 0) > pageSize;
  const cards = (choices || current?.cards?.slice(0, pageSize) || fallback).filter(eligible);
  const results = [...new Map(cards.map((card) => [card.printing_id, card])).values()];
  const previewIndex = preview
    ? results.findIndex((card) => card.printing_id === preview.printing_id)
    : -1;
  const alternatives = preview ? results.filter((c) => c.printing_id !== preview.printing_id) : [];
  const comparison = comparisonId && alternatives.find((c) => c.printing_id === comparisonId);
  const status = !canSearch
    ? ""
    : current?.error ||
      (!current
        ? "Ищем карты…"
        : results.length
          ? compactArt && !page && !hasNext
            ? `Выпусков: ${results.length}`
            : `Найдено на странице: ${results.length}`
          : localOnly
            ? "Локальных изображений по этому запросу нет. Сними фильтр, чтобы увидеть все выпуски."
            : "Подходящих карт нет. Попробуй другое название, номер или язык.");
  function changePage(next) {
    setResult(null);
    setPage(next);
    resultsHeading.current?.focus();
    resultsHeading.current?.scrollIntoView({ block: "start" });
  }
  return (
    <div className={compactArt ? "card-picker card-picker-refinement" : "card-picker"}>
      <div className="card-picker-gallery" hidden={viewing}>
        {compactArt && search && (
          <div className="card-picker-filter-bar">
            <Button
              variant="quiet"
              aria-expanded={filtersOpen}
              aria-controls={filtersId}
              onClick={() => setFiltersOpen(!filtersOpen)}
            >
              Фильтры <ChevronDown size={16} aria-hidden />
            </Button>
            {!!activeFilters.length && (
              <span className="card-picker-active-filters">{activeFilters.join(" · ")}</span>
            )}
          </div>
        )}
        {search && (
          <div id={filtersId} className="card-picker-tools" hidden={compactArt && !filtersOpen}>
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
            <label className="checkbox card-picker-local">
              <input
                type="checkbox"
                checked={localOnly}
                onChange={(event) => {
                  setLocalOnly(event.target.checked);
                  setPage(0);
                }}
              />
              Только с локальными изображениями
            </label>
          </div>
        )}
        <p className="card-picker-status" ref={resultsHeading} role="status" tabIndex={-1}>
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
                compact={compactArt}
                reference={reference}
                artworkOnly={artworkOnly}
              />
              <IconButton
                className="card-zoom"
                label={
                  artworkOnly
                    ? "Рассмотреть рисунок " + card.name
                    : "Рассмотреть " + card.name + " · " + card.number
                }
                onClick={(event) => openPreview(event.currentTarget, card)}
              >
                <ZoomIn aria-hidden size={17} />
              </IconButton>
            </li>
          ))}
        </ul>
        {!!(page || hasNext) && (
          <nav className="buttons card-picker-pages" aria-label="Страницы карточек">
            <Button disabled={!page || disabled} onClick={() => changePage(page - 1)}>
              Назад
            </Button>
            <span>Страница {page + 1}</span>
            <Button disabled={!hasNext || disabled} onClick={() => changePage(page + 1)}>
              Дальше
            </Button>
          </nav>
        )}
      </div>
      {preview && (
        <section className="card-picker-preview" ref={previewRef} aria-labelledby={previewTitleId}>
          <div className="card-preview-actions">
            <Button onClick={() => setPreview(null)}>
              <ChevronLeft size={18} aria-hidden />К результатам
            </Button>
            {!artworkOnly && !!alternatives.length && (
              <Button
                ref={comparisonToggle}
                aria-pressed={Boolean(comparison)}
                onClick={() =>
                  setComparisonId(
                    comparison ? null : (results[previewIndex + 1] || alternatives[0]).printing_id,
                  )
                }
              >
                Сравнить выпуски
              </Button>
            )}
            {!comparison && previewIndex !== -1 && results.length > 1 && (
              <div
                className="card-preview-navigation"
                role="group"
                aria-label={artworkOnly ? "Просмотр иллюстраций" : "Просмотр выпусков"}
              >
                <IconButton
                  label={artworkOnly ? "Предыдущая иллюстрация" : "Предыдущий выпуск"}
                  disabled={previewIndex === 0}
                  onClick={() => setPreview(results[previewIndex - 1])}
                >
                  <ChevronLeft size={20} aria-hidden />
                </IconButton>
                <span aria-live="polite">
                  {previewIndex + 1} из {results.length}
                </span>
                <IconButton
                  label={artworkOnly ? "Следующая иллюстрация" : "Следующий выпуск"}
                  disabled={previewIndex === results.length - 1}
                  onClick={() => setPreview(results[previewIndex + 1])}
                >
                  <ChevronRight size={20} aria-hidden />
                </IconButton>
              </div>
            )}
          </div>
          {comparison ? (
            <>
              <h3 id={previewTitleId} ref={previewHeading} tabIndex={-1}>
                Сравнение выпусков
              </h3>
              <ComparePrintings
                original={preview}
                other={comparison}
                alternatives={alternatives}
                onChange={setComparisonId}
                onPick={selectPreview}
                disabled={disabled}
              />
            </>
          ) : (
            <>
              <div className="card-preview-details">
                <div className="card-preview-meta" aria-live="polite">
                  <h3 id={previewTitleId} ref={previewHeading} tabIndex={-1}>
                    {preview.name}
                  </h3>
                  {!artworkOnly && (
                    <p>
                      {[
                        preview.number,
                        langName(preview.language),
                        preview.set_name || preview.set_code,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                  )}
                  {preview.illustrator && <p>Худ. {preview.illustrator}</p>}
                </div>
                <Button
                  variant="primary"
                  disabled={disabled}
                  onClick={() => selectPreview(preview)}
                >
                  {artworkOnly ? "Сохранить иллюстрацию" : "Выбрать карту"}
                </Button>
              </div>
              <CardThumb card={preview} large reference={reference} />
              {reference && <p className="is-size-7">Эталон рисунка. Возможно другое издание.</p>}
            </>
          )}
        </section>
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
    <Dialog wide title={title} onClose={onClose} initialFocus="input">
      <CardPicker language={language} onPick={onPick} disabled={disabled} />
    </Dialog>
  );
}
