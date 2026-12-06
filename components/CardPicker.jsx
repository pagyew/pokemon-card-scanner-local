"use client";

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { ChevronDown, ChevronLeft, ChevronRight, ImageOff } from "lucide-react";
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
  const missingLabel = reference ? "Нет изображения иллюстрации" : "Нет изображения карты";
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

function ChoiceCard({ card, onPreview, detail, selected, compact, reference, artworkOnly }) {
  return (
    <Button
      className="card-picker-option"
      data-card-choice
      aria-current={selected || undefined}
      onClick={(event) => onPreview(event.currentTarget, card)}
    >
      <span className="is-sr-only">Рассмотреть </span>
      <CardDescription
        card={card}
        artworkOnly={artworkOnly}
        showArtist={!compact}
        detail={selected ? ["Выбрана", detail].filter(Boolean).join(" · ") : detail}
      />
      <CardThumb card={card} reference={reference} />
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
  const control = target.closest("[data-card-choice], .card-picker-action");
  if (!control || control.closest(".card-picker-results") !== list) return;
  const selector = control.matches(".card-picker-action")
    ? ".card-picker-action"
    : "[data-card-choice]";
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

const pageSize = 30;

function useCatalogResults({ search, painting, target, term, language, viewing, input }) {
  const enabled = Boolean(search && (painting || target || term));
  const scope = JSON.stringify([painting, target, term, language]);
  const [request, setRequest] = useState(null);
  const offset = request?.scope === scope ? request.offset : 0;
  const attempt = request?.scope === scope ? request.attempt : 0;
  const [result, setResult] = useState(null);
  const current = result?.scope === scope ? result : null;
  const loading = enabled && (current?.offset !== offset || current?.attempt !== attempt);
  const list = useRef(null);
  const more = useRef(null);
  const nextFocus = useRef(null);

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const timer = setTimeout(
      async () => {
        const params = new URLSearchParams({
          q: term,
          limit: String(pageSize + 1),
          offset: String(offset),
        });
        if (language) params.set("language", language);
        if (painting) params.set("painting", painting);
        if (target) params.set("target", target);
        const path = target
          ? "/api/pokedex/printings"
          : painting
            ? "/api/art/printings"
            : "/api/catalog";
        try {
          const batch = await api(path + "?" + params, undefined, { signal: controller.signal });
          if (controller.signal.aborted) return;
          if (document.activeElement === more.current) nextFocus.current = offset;
          setResult((previous) => ({
            scope,
            offset,
            attempt,
            cards: [
              ...(offset && previous?.scope === scope ? previous.cards : empty),
              ...batch.slice(0, pageSize),
            ],
            hasMore: batch.length > pageSize,
          }));
        } catch (error) {
          if (!controller.signal.aborted)
            setResult((previous) => ({
              scope,
              offset,
              attempt,
              cards: offset && previous?.scope === scope ? previous.cards : empty,
              error: error.message,
            }));
        }
      },
      term && !offset && !attempt ? 160 : 0,
    );
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [enabled, scope, painting, target, term, language, offset, attempt]);

  const hasMore = Boolean(current?.hasMore);
  const error = loading ? "" : current?.error;
  const loadMore = useCallback(() => {
    if (loading) return;
    if (error) setRequest({ scope, offset, attempt: attempt + 1 });
    else if (hasMore) setRequest({ scope, offset: offset + pageSize, attempt: 0 });
  }, [loading, error, scope, offset, attempt, hasMore]);
  useEffect(() => {
    const button = more.current;
    if (viewing || !hasMore || loading || error || !button || !window.IntersectionObserver) return;
    const scroller = button.closest(".modal-card-body");
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) loadMore();
      },
      { root: scroller, rootMargin: "0px 0px 160px" },
    );
    observer.observe(button);
    return () => observer.disconnect();
  }, [viewing, hasMore, loading, error, loadMore]);
  useLayoutEffect(() => {
    if (nextFocus.current === null) return;
    const index = nextFocus.current;
    nextFocus.current = null;
    const results = list.current?.querySelectorAll("[data-card-choice]");
    (results?.[index] || results?.[results.length - 1] || input.current)?.focus();
  }, [current, input]);

  function reset() {
    setRequest(null);
    setResult(null);
  }
  return { enabled, current, loading, hasMore, error, list, more, loadMore, reset };
}

export function CardPicker({
  painting,
  target,
  language = "",
  leads = empty,
  choices,
  detailFor,
  selected,
  initial = "",
  label = painting ? "Номер или название выпуска" : "Название или номер карты",
  onPick,
  onPreview,
  disabled,
  autoFocus = false,
  compactArt = false,
  reference = false,
  artworkOnly = false,
  actionLabel = artworkOnly ? "Сохранить" : "Выбрать",
  addedCounts,
  keepPreviewOnPick = false,
  previewControls,
  previewLocked = false,
}) {
  const [query, setQuery] = useState(initial);
  const [filter, setFilter] = useState("");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const filtersId = useId();
  const [preview, setPreview] = useState(null);
  const returnToGallery = useRef(null);
  const previewRef = useRef(null);
  const previewHeading = useRef(null);
  const previewTitleId = useId();
  const viewing = Boolean(preview);
  const effectiveLanguage = language || filter;
  const input = useRef(null);
  const term = query.trim();
  const search = !choices;
  const activeFilters = [term && `«${term}»`, filter && langName(filter)].filter(Boolean);
  const { enabled, current, loading, hasMore, error, list, more, loadMore, reset } =
    useCatalogResults({
      search,
      painting,
      target,
      term,
      language: effectiveLanguage,
      viewing,
      input,
    });

  useEffect(() => {
    if (!autoFocus || !search) return;
    const frame = requestAnimationFrame(() => {
      const field = input.current;
      const focus = window.matchMedia("(pointer: coarse)").matches
        ? field?.closest("dialog")?.querySelector(".modal-card-title")
        : field;
      focus?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [autoFocus, search]);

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
        previewLocked ||
        !previewRef.current?.contains(event.target)
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      setPreview(null);
    }
    // Handle the preview before the enclosing dialog's Escape handler.
    window.addEventListener("keydown", closeByKeyboard, true);
    return () => window.removeEventListener("keydown", closeByKeyboard, true);
  }, [viewing, previewLocked]);

  function openPreview(trigger, card) {
    if (onPreview) {
      onPreview(card, trigger);
      return;
    }
    const scroller = trigger.closest(".modal-card-body") || document.scrollingElement;
    returnToGallery.current = { trigger, scroller, position: scroller.scrollTop };
    setPreview(card);
  }

  function pickButton(card, enlarged = false) {
    const added = addedCounts?.get(card.printing_id) || 0;
    const title = [card.name, !artworkOnly && card.number, !artworkOnly && langName(card.language)]
      .filter(Boolean)
      .join(" · ");
    const text = added ? "+1 экземпляр" : actionLabel;
    return (
      <Button
        className="card-picker-action"
        variant={enlarged ? "primary" : "secondary"}
        aria-label={`${text} ${title}`}
        aria-description={added ? `Добавлено экземпляров: ${added}` : undefined}
        aria-disabled={disabled || undefined}
        onKeyDown={(event) => {
          if (addedCounts && event.repeat && ["Enter", " "].includes(event.key))
            event.preventDefault();
        }}
        onClick={(event) => {
          if (disabled || (addedCounts && event.detail > 1)) return;
          if (enlarged && !keepPreviewOnPick) setPreview(null);
          onPick(card);
        }}
      >
        {text}
      </Button>
    );
  }

  const fallback = enabled && !term && !current ? leads : empty;
  const cards = (choices || (enabled ? current?.cards || fallback : empty)).filter(
    (card) =>
      card?.printing_id &&
      (!painting || card.painting_id === painting) &&
      (!effectiveLanguage || card.language === effectiveLanguage),
  );
  const results = [...new Map(cards.map((card) => [card.printing_id, card])).values()];
  const previewIndex = preview
    ? results.findIndex((card) => card.printing_id === preview.printing_id)
    : -1;
  const status = !search
    ? ""
    : !enabled
      ? "Введи название, номер карты или выпуск."
      : loading
        ? results.length && current?.cards.length
          ? "Загружаем ещё карты…"
          : "Ищем карты…"
        : error
          ? ""
          : results.length
            ? `Показано карт: ${results.length}`
            : "Подходящих карт нет. Попробуй другое название, номер или язык.";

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
                  if (value.trim() !== term) reset();
                }}
              />
            </label>
            {!language && (
              <label className="field card-picker-field">
                <span className="label">Язык карты</span>
                <span className="select is-fullwidth">
                  <select
                    value={filter}
                    onChange={(event) => {
                      const value = event.target.value;
                      if (value !== filter) {
                        setFilter(value);
                        reset();
                      }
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
        {search && (
          <p className="card-picker-status" role="status">
            {status}
          </p>
        )}
        {error && (
          <p className="issue" role="alert">
            {error}
          </p>
        )}
        <ul className="card-picker-results" ref={list} aria-label="Карты" onKeyDown={focusChoice}>
          {results.map((card) => (
            <li key={card.printing_id}>
              <ChoiceCard
                card={card}
                onPreview={openPreview}
                selected={card.printing_id === selected}
                detail={
                  addedCounts?.has(card.printing_id)
                    ? `Добавлено: ${addedCounts.get(card.printing_id)}`
                    : detailFor?.(card)
                }
                compact={compactArt}
                reference={reference}
                artworkOnly={artworkOnly}
              />
              {onPick && pickButton(card)}
            </li>
          ))}
        </ul>
        {enabled && (hasMore || error || (loading && current?.error)) && (
          <Button
            ref={more}
            className="card-picker-more"
            aria-disabled={loading || undefined}
            onClick={loadMore}
          >
            {error ? "Повторить загрузку" : loading ? "Загружаем…" : "Показать ещё карты"}
          </Button>
        )}
      </div>
      {preview && (
        <section className="card-picker-preview" ref={previewRef} aria-labelledby={previewTitleId}>
          <div className="card-preview-actions">
            <Button
              aria-disabled={previewLocked || undefined}
              onClick={() => !previewLocked && setPreview(null)}
            >
              <ChevronLeft size={18} aria-hidden />К результатам
            </Button>
            {previewIndex !== -1 && results.length > 1 && (
              <div
                className="card-preview-navigation"
                role="group"
                aria-label={artworkOnly ? "Просмотр иллюстраций" : "Просмотр выпусков"}
              >
                <IconButton
                  label={artworkOnly ? "Предыдущая иллюстрация" : "Предыдущий выпуск"}
                  disabled={previewIndex === 0 || previewLocked}
                  onClick={() => setPreview(results[previewIndex - 1])}
                >
                  <ChevronLeft size={20} aria-hidden />
                </IconButton>
                <span aria-live="polite">
                  {previewIndex + 1} из {results.length}
                </span>
                <IconButton
                  label={artworkOnly ? "Следующая иллюстрация" : "Следующий выпуск"}
                  disabled={previewIndex === results.length - 1 || previewLocked}
                  onClick={() => setPreview(results[previewIndex + 1])}
                >
                  <ChevronRight size={20} aria-hidden />
                </IconButton>
              </div>
            )}
          </div>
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
              {addedCounts?.has(preview.printing_id) && (
                <p>Добавлено: {addedCounts.get(preview.printing_id)}</p>
              )}
            </div>
            {onPick && pickButton(preview, true)}
            {previewControls?.(preview)}
          </div>
          <div className="card-preview-media">
            <CardThumb card={preview} large reference={reference} />
            {reference && <p className="is-size-7">Эталон рисунка. Возможно другое издание.</p>}
          </div>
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
