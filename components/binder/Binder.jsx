"use client";

import { useEffect, useId, useRef, useState } from "react";
import {
  BookOpen,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  LockKeyhole,
  MapPin,
  Plus,
  Trash2,
} from "lucide-react";
import { Button, IconButton } from "../ui.jsx";
import { DexRules } from "../pokedex/DexRules.jsx";
import {
  CardArt,
  DeskDialog,
  SelectField,
  dexApi,
  dexNumber,
  numberFormat,
  printingLabel,
  statusLabels,
  targetPrinting,
} from "../../lib/dex/client.jsx";
import {
  defaultFormat as defaults,
  formatLimits,
  maxCapacity,
} from "../../lib/dex/album-format.mjs";
import { pocketWord, targetGenitive, targetWord } from "../../lib/dex/binder-copy.mjs";
import "../../app/pocket-workspace.css";
import "./binder.css";

const states = { ...statusLabels, uncollected: "Карта ещё не собрана" };
const overflowReasons = {
  line_geometry: "Группа не помещается ни в один ряд или столбец.",
  line_space: "Не осталось достаточно соседних карманов на одной линии.",
  dex_order_conflict:
    "Номера этой линии перемежаются с другими видами. Выбери порядок по эволюциям, чтобы поставить их рядом.",
  capacity: "Не осталось свободных карманов.",
};

function formatInteger(value, max) {
  const text = String(value ?? "").trim();
  const number = Number(text);
  return /^\d+$/.test(text) && number >= 1 && number <= max ? number : null;
}

function albumFormat(album) {
  const rows = formatInteger(album.rows, formatLimits.rows);
  const cols = formatInteger(album.cols, formatLimits.cols);
  const sheets = formatInteger(album.sheet_count, formatLimits.sheet_count);
  const sides = formatInteger(album.sides, formatLimits.sides);
  const perPage = rows && cols ? rows * cols : null;
  return {
    rows,
    cols,
    perPage,
    capacity: perPage && sheets && sides ? perPage * sheets * sides : null,
  };
}
const format = (count) => numberFormat.format(count);
const targetName = (target) =>
  [target.name, target.form_name || target.form].filter(Boolean).join(" · ");
const targetState = (target) =>
  states[target.status]
    ? target.status
    : target.collected
      ? "collected"
      : target.known_card === false
        ? "unconfirmed"
        : target.favorite
          ? "wanted"
          : "uncollected";

export function BinderNumberField({ title, name, value, max, change, disabled, showErrors }) {
  const id = useId();
  const description = id + "-error";
  const [touched, setTouched] = useState(false);
  const invalid = (touched || showErrors) && formatInteger(value, max) === null;
  return (
    <div className="field binder-field binder-number-field">
      <label className="label" htmlFor={id}>
        {title}
      </label>
      <div className="control">
        <input
          id={id}
          className="input"
          type="number"
          inputMode="numeric"
          value={value}
          name={name}
          min={1}
          max={max}
          step={1}
          required
          disabled={disabled}
          aria-invalid={invalid || undefined}
          aria-describedby={invalid ? description : undefined}
          onBlur={() => setTouched(true)}
          onChange={(event) => change(name, event.target.value)}
        />
      </div>
      <p className="help binder-field-message" id={description} aria-live="polite">
        {invalid ? `Введи целое число от 1 до ${max}.` : ""}
      </p>
    </div>
  );
}

const formats = [
  [2, 2],
  [3, 3],
  [3, 4],
];

export function FormatPresets({ rows, cols, choose, disabled }) {
  return (
    <div className="field binder-presets">
      <span className="label" aria-hidden="true">
        Формат страницы
      </span>
      <div className="buttons has-addons" role="group" aria-label="Готовые форматы страницы">
        {formats.map(([r, c]) => {
          const selected =
            formatInteger(rows, formatLimits.rows) === r &&
            formatInteger(cols, formatLimits.cols) === c;
          return (
            <Button
              key={r + "-" + c}
              disabled={disabled}
              aria-pressed={selected}
              aria-label={`Формат ${r} × ${c}`}
              onClick={() => choose(r, c)}
            >
              <Check size={16} aria-hidden className="binder-format-check" />
              {r} × {c}
            </Button>
          );
        })}
      </div>
    </div>
  );
}

function AlbumEditor({
  albums,
  onChange,
  onAdd,
  onRemove,
  apply,
  busy,
  form,
  rulesId,
  rulesDirty,
}) {
  const [submitted, setSubmitted] = useState(false);
  const [interacted, setInteracted] = useState(false);
  const capacityMessage = useRef(null);
  const albumFormats = albums.map(albumFormat);
  const hasInvalid = albumFormats.some(({ capacity }) => capacity === null);
  const capacityTooLarge =
    !hasInvalid && albumFormats.reduce((total, { capacity }) => total + capacity, 0) > maxCapacity;

  function submit(event) {
    event.preventDefault();
    if (busy || rulesDirty) return;
    if (hasInvalid || capacityTooLarge) {
      setSubmitted(true);
      requestAnimationFrame(() => {
        if (hasInvalid) form.current?.querySelector('[aria-invalid="true"]')?.focus();
        else capacityMessage.current?.focus();
      });
      return;
    }
    setSubmitted(false);
    apply(false);
  }

  return (
    <form
      className="binder-editor"
      ref={form}
      aria-busy={busy}
      noValidate
      onChange={() => setInteracted(true)}
      onSubmit={submit}
    >
      <div className="binder-configs">
        {albums.map((album, index) => {
          const field = (name, value) => onChange(album.id, { [name]: value });
          const title = `Альбом ${index + 1}`;
          const currentFormat = albumFormats[index];
          return (
            <fieldset className="binder-config" key={album.id}>
              <legend>
                <BookOpen size={18} aria-hidden /> {title}
              </legend>
              <div className="binder-config-body">
                <label className="field binder-field">
                  <span className="label">Название альбома</span>
                  <span className="control">
                    <textarea
                      className="textarea binder-album-name"
                      name="name"
                      data-album-name
                      disabled={busy}
                      value={album.name}
                      rows={1}
                      maxLength={100}
                      onChange={(event) =>
                        field("name", event.target.value.replace(/[\r\n]+/g, " "))
                      }
                    />
                  </span>
                </label>
                <div className="binder-format">
                  <div className="binder-format-fields">
                    <FormatPresets
                      rows={album.rows}
                      cols={album.cols}
                      disabled={busy}
                      choose={(rows, cols) => {
                        setInteracted(true);
                        onChange(album.id, { rows, cols });
                      }}
                    />
                    <div className="binder-dimensions">
                      <div>
                        <div className="binder-paired-fields">
                          <BinderNumberField
                            title="Число листов"
                            name="sheet_count"
                            value={album.sheet_count}
                            max={formatLimits.sheet_count}
                            disabled={busy}
                            showErrors={submitted}
                            change={field}
                          />
                          <SelectField
                            title="Стороны листа"
                            value={album.sides}
                            disabled={busy}
                            onChange={(value) => field("sides", value)}
                          >
                            <option value={2}>Обе</option>
                            <option value={1}>Одна</option>
                          </SelectField>
                        </div>
                      </div>
                      <div>
                        <div className="binder-paired-fields">
                          <BinderNumberField
                            title="Ряды"
                            name="rows"
                            value={album.rows}
                            max={formatLimits.rows}
                            disabled={busy}
                            showErrors={submitted}
                            change={field}
                          />
                          <BinderNumberField
                            title="Колонки"
                            name="cols"
                            value={album.cols}
                            max={formatLimits.cols}
                            disabled={busy}
                            showErrors={submitted}
                            change={field}
                          />
                        </div>
                      </div>
                    </div>
                  </div>
                  <AlbumFormat {...currentFormat} />
                </div>
                <div className="binder-config-footer">
                  <Button
                    variant="danger"
                    disabled={busy}
                    aria-label={`Убрать из раскладки ${album.name || title}`}
                    onClick={() => onRemove(album.id, index)}
                  >
                    <Trash2 size={16} aria-hidden="true" />
                    Убрать альбом
                  </Button>
                </div>
              </div>
            </fieldset>
          );
        })}
      </div>
      {rulesId && (
        <p className="binder-order-help">
          {rulesDirty ? "Перед предпросмотром сохрани изменения в " : "Порядок и формы задаются в "}
          <a href={`#${rulesId}`}>правилах коллекции</a>.
        </p>
      )}
      <p ref={capacityMessage} className="help binder-capacity-message" role="status" tabIndex={-1}>
        {(interacted || submitted) && capacityTooLarge
          ? `В одной раскладке может быть до ${format(maxCapacity)} карманов. Уменьши число листов, рядов или колонок.`
          : ""}
      </p>
      <div className="binder-editor-actions">
        <Button
          data-add-album
          variant="secondary"
          onClick={() => {
            setInteracted(true);
            onAdd();
          }}
          disabled={busy}
        >
          <Plus size={18} aria-hidden="true" />
          Добавить альбом
        </Button>
        <Button type="submit" variant="primary" disabled={busy || rulesDirty || !albums.length}>
          Открыть предпросмотр
        </Button>
      </div>
    </form>
  );
}

function AlbumFormat({ rows, cols, capacity, perPage }) {
  return (
    <div className="binder-format-summary">
      {perPage !== null && (
        <div
          className="binder-format-sheet"
          style={{ "--format-rows": rows, "--format-cols": cols }}
          aria-hidden="true"
        />
      )}
      <p>
        {capacity === null ? (
          "Вместимость пока не рассчитана"
        ) : (
          <>
            <strong>{format(capacity)}</strong> {pocketWord(capacity)} в альбоме
          </>
        )}
        {perPage !== null && <small>{format(perPage)} на странице</small>}
      </p>
    </div>
  );
}

function FirstAlbum({ configure, action }) {
  return (
    <section className="album-welcome">
      <div>
        <h2 className="title is-4">Первый альбом</h2>
        <p>Укажи число листов, рядов и колонок. Покедекс распределит карты по карманам.</p>
        <Button variant="primary" ref={action} onClick={configure}>
          Задать размеры
        </Button>
      </div>
      <figure className="album-sample">
        <div className="album-sample-sheet" aria-hidden="true">
          {Array.from({ length: 9 }, (_, index) => (
            <span key={index}>{index === 4 && <MapPin size={20} aria-hidden />}</span>
          ))}
        </div>
        <figcaption>
          <strong>Страница 3 × 3</strong>
          <span>Ряд 2 · карман 2</span>
        </figcaption>
      </figure>
    </section>
  );
}

export function BinderPocket({ slot, open }) {
  const target = slot.target;
  const label = `Ряд ${slot.row}, карман ${slot.col}`;
  if (!target) {
    const state = slot.reserved ? "Зарезервировано" : "Свободно";
    return (
      <li
        className={`album-pocket album-pocket-empty${slot.reserved ? " album-pocket-reserved" : ""}`}
      >
        <button type="button" aria-label={`${label}, ${state.toLowerCase()}`} onClick={open}>
          <span className="binder-empty-label">{slot.reserved ? "Резерв" : state}</span>
          {slot.reserved && (
            <LockKeyhole className="binder-compact-reserve" size={16} aria-hidden="true" />
          )}
        </button>
      </li>
    );
  }
  const state = targetState(target);
  const name = targetName(target);
  return (
    <li className={"album-pocket album-pocket-" + state}>
      <button
        type="button"
        title={name}
        aria-label={`${label}. № ${dexNumber(target)}. ${name}. ${states[state]}`}
        onClick={open}
      >
        <span className="album-pocket-art">
          <CardArt target={target} />
        </span>
        <span className="album-pocket-index" aria-hidden="true">
          {dexNumber(target)}
        </span>
        <span className="album-pocket-label">
          <small>№ {dexNumber(target)} </small>
          <strong>{name} </strong>
          <small>{states[state]}</small>
        </span>
      </button>
    </li>
  );
}

export function BinderAlbumPage({ album, page, inspect }) {
  return (
    <section className="album-page" aria-label={`Страница ${page.number}`}>
      <header>
        <h2>Страница {page.number}</h2>
        <span>Лист {page.sheet}</span>
      </header>
      <div className="album-pocket-scroll">
        <ol className="album-pockets" role="list" style={{ "--columns": page.cols }}>
          {page.slots.map((slot) => (
            <BinderPocket
              key={`${slot.row}-${slot.col}`}
              slot={slot}
              open={() => inspect({ album, page, slot })}
            />
          ))}
        </ol>
      </div>
    </section>
  );
}

function PocketDetails({ pocket, onClose }) {
  const target = pocket.slot.target;
  const id = targetPrinting(target);
  const [printing, setPrinting] = useState(null);
  useEffect(() => {
    if (!id) return;
    const request = new AbortController();
    dexApi("/api/catalog?q=" + encodeURIComponent(id) + "&limit=1", undefined, request.signal)
      .then((cards) => setPrinting(cards.find((card) => card.printing_id === id) || null))
      .catch(() => {});
    return () => request.abort();
  }, [id]);
  return (
    <DeskDialog
      title={
        target
          ? targetName(target)
          : pocket.slot.reserved
            ? "Зарезервированный карман"
            : "Свободный карман"
      }
      onClose={onClose}
    >
      <p className="card-desk-muted binder-pocket-address">
        {pocket.album.name} · страница {pocket.page.number} · ряд {pocket.slot.row}, карман{" "}
        {pocket.slot.col}
      </p>
      {pocket.slot.reserved && (
        <p>Этот карман оставлен пустым, чтобы карты одной линии стояли рядом и по порядку.</p>
      )}
      {target && (
        <>
          <CardArt target={target} className="album-dialog-art" />
          {printing && <p className="album-print-name">{printingLabel(printing)}</p>}
          <p>{states[targetState(target)]}</p>
        </>
      )}
    </DeskDialog>
  );
}

function AlbumToolbar({
  layout,
  heading,
  preview,
  canSave,
  save,
  selectedAlbum,
  selectedSpread,
  zoom,
  changeAlbum,
  go,
  setZoom,
}) {
  const album = layout.albums[selectedAlbum] || layout.albums[0];
  const spread = album.spreads[selectedSpread] || album.spreads[0];
  const choices = useRef(null);
  const albumTrigger = useRef(null);
  const spreadSelect = useRef(null);
  function closeChoices() {
    choices.current.open = false;
    albumTrigger.current.focus();
  }
  function step(next) {
    go(next);
    if (next === 0 || next === album.spreads.length - 1) spreadSelect.current.focus();
  }

  return (
    <div className="album-toolbar">
      <div className="album-toolbar-heading">
        <div className="album-book-heading">
          <h2 tabIndex={-1} ref={heading}>
            {preview ? "Предпросмотр" : "Сохранённая раскладка"}
          </h2>
          <p>
            {format(layout.counts.placed)} из {format(layout.counts.targets)}{" "}
            {targetGenitive(layout.counts.targets)} · {format(layout.counts.capacity)}{" "}
            {pocketWord(layout.counts.capacity)}
            {layout.reserved > 0 &&
              ` · в резерве ${format(layout.reserved)} ${pocketWord(layout.reserved)}`}
          </p>
        </div>
        {preview && (
          <Button variant="primary" disabled={!canSave} onClick={save}>
            Сохранить раскладку
          </Button>
        )}
      </div>
      <div className="album-toolbar-controls">
        <div className="album-identity">
          <h3>{album.name}</h3>
          {layout.albums.length > 1 && (
            <details
              className="album-chooser"
              ref={choices}
              onKeyDown={(event) => {
                if (event.key !== "Escape" || !choices.current.open) return;
                event.preventDefault();
                closeChoices();
              }}
            >
              <summary ref={albumTrigger}>
                Выбрать альбом
                <ChevronDown size={16} aria-hidden="true" />
              </summary>
              <ul>
                {layout.albums.map((item, index) => (
                  <li key={item.id}>
                    <Button
                      variant="quiet"
                      aria-current={index === selectedAlbum || undefined}
                      onClick={() => {
                        changeAlbum(index);
                        closeChoices();
                      }}
                    >
                      {item.name}
                    </Button>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
        <nav className="album-page-controls" aria-label="Страницы альбома">
          <label className="album-view-field">
            <span>Страницы</span>
            <span className="select is-fullwidth">
              <select
                ref={spreadSelect}
                value={selectedSpread}
                aria-label="Открытые страницы"
                disabled={album.spreads.length === 1}
                onChange={(event) => go(Number(event.target.value))}
              >
                {album.spreads.map((item, index) => (
                  <option value={index} key={index}>
                    {item.pages.join("–")}
                  </option>
                ))}
              </select>
            </span>
          </label>
          <IconButton
            label="Предыдущие страницы"
            variant="secondary"
            disabled={selectedSpread === 0}
            onClick={() => step(selectedSpread - 1)}
          >
            <ChevronLeft size={20} aria-hidden="true" />
          </IconButton>
          <IconButton
            label="Следующие страницы"
            variant="secondary"
            disabled={selectedSpread === album.spreads.length - 1}
            onClick={() => step(selectedSpread + 1)}
          >
            <ChevronRight size={20} aria-hidden="true" />
          </IconButton>
        </nav>
        <label className="album-view-field">
          <span>Вид</span>
          <span className="select is-fullwidth">
            <select
              value={zoom ?? ""}
              aria-label="Вид"
              disabled={spread.pages.length === 1}
              onChange={(event) => setZoom(event.target.value ? Number(event.target.value) : null)}
            >
              {spread.pages.length === 1 ? (
                <option value="">Одна страница</option>
              ) : (
                <>
                  <option value="">Разворот</option>
                  {spread.pages.map((number) => (
                    <option value={number} key={number}>
                      Страница {number}
                    </option>
                  ))}
                </>
              )}
            </select>
          </span>
        </label>
      </div>
    </div>
  );
}

function firstFilledSpread(album) {
  return Math.max(
    0,
    album.spreads.findIndex((spread) =>
      spread.pages.some((page) => album.pages[page - 1].slots.some((slot) => slot.target)),
    ),
  );
}

function Book({ layout, preview, heading, save, canSave }) {
  const [selectedAlbum, setSelectedAlbum] = useState(0);
  const [selectedSpread, setSelectedSpread] = useState(() => firstFilledSpread(layout.albums[0]));
  const [zoom, setZoom] = useState(null);
  const [pocket, inspect] = useState(null);
  const album = layout.albums[selectedAlbum] || layout.albums[0];
  const spread = album.spreads[selectedSpread] || album.spreads[0];
  const displayed = zoom == null ? spread.pages : [zoom];
  const scrollport = useRef(null);
  const scrollHint = useId();
  const [canScroll, setCanScroll] = useState(false);
  useEffect(() => {
    const node = scrollport.current;
    const measure = () => setCanScroll(node.scrollWidth > node.clientWidth + 1);
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    observer.observe(node.firstElementChild);
    measure();
    return () => observer.disconnect();
  }, []);
  function go(value) {
    setSelectedSpread(value);
    setZoom(null);
  }
  return (
    <div className="album-book">
      <AlbumToolbar
        layout={layout}
        preview={preview}
        heading={heading}
        save={save}
        canSave={canSave}
        selectedAlbum={selectedAlbum}
        selectedSpread={selectedSpread}
        zoom={zoom}
        go={go}
        setZoom={setZoom}
        changeAlbum={(index) => {
          setSelectedAlbum(index);
          go(firstFilledSpread(layout.albums[index]));
        }}
      />
      {layout.reserved > 0 && (
        <p className="binder-layout-help">
          Резерв — пустые места, которые сохраняют порядок и соседство эволюций на странице или
          развороте. Свободные карманы можно заполнить при новой раскладке.
        </p>
      )}
      {canScroll && (
        <p id={scrollHint} className="binder-spread-hint">
          {displayed.length === 2
            ? "Прокрути вбок или открой одну страницу в меню «Вид»."
            : "Прокрути вбок, чтобы увидеть остальные карманы."}
        </p>
      )}
      <div
        ref={scrollport}
        className="binder-spread-scroll"
        role={canScroll ? "region" : undefined}
        aria-label={canScroll ? "Страницы альбома" : undefined}
        aria-describedby={canScroll ? scrollHint : undefined}
        tabIndex={canScroll ? 0 : undefined}
      >
        <div
          style={{ "--spread-columns": album.cols * displayed.length, "--sheet-rows": album.rows }}
          className={"album-spread" + (displayed.length === 2 ? " album-facing" : "")}
        >
          {displayed.map((number) => (
            <BinderAlbumPage
              page={album.pages[number - 1]}
              album={album}
              inspect={inspect}
              key={number}
            />
          ))}
        </div>
      </div>
      {layout.theme_warnings?.length > 0 && (
        <details className="card-desk-panel">
          <summary>
            Темы, разделённые по семействам · {format(layout.theme_warnings.length)}
          </summary>
          <ul className="card-desk-panel-body album-overflow">
            {layout.theme_warnings.map((warning) => (
              <li key={warning.group_ids.join("|")}>
                {warning.group_names.join(", ")} · {format(warning.target_count)}{" "}
                {targetWord(warning.target_count)}
                <small>Тема не помещается на одной линии. Семейства размещены целиком.</small>
              </li>
            ))}
          </ul>
        </details>
      )}
      {layout.overflow.length > 0 && (
        <details className="card-desk-panel">
          <summary>
            Не поместилось · {format(layout.overflow.length)} {targetWord(layout.overflow.length)}
          </summary>
          <ul className="card-desk-panel-body album-overflow">
            {layout.overflow.map((target) => (
              <li key={target.id}>
                № {dexNumber(target)} · {targetName(target)}
                {overflowReasons[target.overflow_reason] && (
                  <small>{overflowReasons[target.overflow_reason]}</small>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
      {pocket && <PocketDetails pocket={pocket} onClose={() => inspect(null)} />}
    </div>
  );
}

const localAlbums = {
  load: (signal) => dexApi("/api/album", undefined, signal),
  loadRules: (signal) => dexApi("/api/pokedex", undefined, signal),
  saveRules: (settingsPatch) => dexApi("/api/pokedex", { settings_patch: settingsPatch }),
  preview: (options) => dexApi("/api/album/preview", options),
  save: (options) => dexApi("/api/album/save", options),
};

export default function BinderPage({ source = localAlbums, embedded = false }) {
  const [loaded, setLoaded] = useState(false);
  const [attempt, retry] = useState(0);
  const [albums, setAlbums] = useState([]);
  const [loadedOrder, setLoadedOrder] = useState(null);
  const [dex, setDex] = useState(null);
  const [rulesError, setRulesError] = useState("");
  const [rulesAttempt, retryRules] = useState(0);
  const [rulesDirty, setRulesDirty] = useState(false);
  const [savingRules, setSavingRules] = useState(false);
  const [result, setResult] = useState(null);
  const [previewKey, setPreviewKey] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const details = useRef(null);
  const form = useRef(null);
  const bookHeading = useRef(null);
  const configureAction = useRef(null);
  const nextId = useRef(1);
  const layoutId = useRef(0);
  const rulesId = useId();
  useEffect(() => {
    const controller = new AbortController();
    source
      .load(controller.signal)
      .then((saved) => {
        if (controller.signal.aborted) return;
        setAlbums(saved.albums);
        setLoadedOrder({ mode: saved.mode, thematic_enabled: saved.thematic_enabled });
        if (saved.layout)
          setResult({ layout: saved.layout, id: ++layoutId.current, preview: false });
        setLoaded(true);
      })
      .catch((error) => {
        if (!controller.signal.aborted) setError(error.message);
      });
    return () => controller.abort();
  }, [attempt, source]);
  useEffect(() => {
    if (!source.loadRules) return;
    const controller = new AbortController();
    source
      .loadRules(controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setDex(result);
      })
      .catch((error) => {
        if (!controller.signal.aborted) setRulesError(error.message);
      });
    return () => controller.abort();
  }, [rulesAttempt, source]);

  async function saveRules(change, keys) {
    if (busy || savingRules) return false;
    const settings = structuredClone(dex.settings);
    change(settings);
    const patch = Object.fromEntries(keys.map((key) => [key, settings[key]]));
    setSavingRules(true);
    setRulesError("");
    try {
      setDex(await source.saveRules(patch));
      dirty();
      return true;
    } catch (error) {
      setRulesError(error.message);
      return false;
    } finally {
      setSavingRules(false);
    }
  }
  function dirty() {
    setPreviewKey(null);
    setError("");
    if (result?.preview)
      setNotice("Параметры изменились. Открой новый предпросмотр перед сохранением.");
  }
  function addAlbum() {
    dirty();
    let id;
    do {
      id = `album-${nextId.current++}`;
    } while (albums.some((album) => album.id === id));
    setAlbums([...albums, { ...defaults, id, name: `Альбом ${albums.length + 1}` }]);
    requestAnimationFrame(() =>
      Array.from(form.current?.querySelectorAll("[data-album-name]") ?? [])
        .at(-1)
        ?.focus(),
    );
  }
  async function apply(keep) {
    if (busy || savingRules || rulesDirty || (keep && !previewKey)) return;
    const configs = albums.map((item) => ({
      ...item,
      sheet_count: Number(item.sheet_count),
      sides: Number(item.sides),
      rows: Number(item.rows),
      cols: Number(item.cols),
    }));
    setBusy(true);
    setError("");
    setNotice(keep ? "Сохраняем раскладку…" : "Считаем раскладку…");
    if (!keep) setPreviewKey(null);
    try {
      const generated = await source[keep ? "save" : "preview"]({
        albums: configs,
        ...(embedded
          ? {
              mode: dex?.settings.display_order ?? loadedOrder?.mode,
              thematic_enabled: dex?.settings.thematic_enabled ?? loadedOrder?.thematic_enabled,
            }
          : {}),
        ...(keep ? { preview_key: previewKey } : {}),
      });
      // Saving the current preview keeps the same album, pages and viewing mode.
      setResult({
        layout: generated.layout,
        id: keep ? result.id : ++layoutId.current,
        preview: !keep,
      });
      setPreviewKey(keep ? null : generated.preview_key);
      setNotice("");
      if (details.current) details.current.open = false;
      requestAnimationFrame(() => bookHeading.current?.focus());
    } catch (error) {
      if (error.status === 409) setPreviewKey(null);
      setError(error.message);
      setNotice("");
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="card-desk binder-workspace">
      {!embedded && (
        <header className="card-desk-heading">
          <h1 className="page-title">Альбомы</h1>
          {dex?.ready && (
            <a className="binder-rules-link" href={`#${rulesId}`}>
              Правила коллекции
            </a>
          )}
        </header>
      )}
      {error && (
        <p role="alert" className="has-text-danger">
          {error}
        </p>
      )}
      <p className="binder-notice" role="status">
        {notice}
      </p>
      {!loaded ? (
        error ? (
          <Button
            onClick={() => {
              setError("");
              retry(attempt + 1);
            }}
          >
            Повторить
          </Button>
        ) : (
          <p role="status">Открываем альбомы…</p>
        )
      ) : (
        <>
          {(albums.length > 0 || result) && (
            <details ref={details} className="binder-settings" open={!result}>
              <summary>
                <span>Настройки раскладки</span>
                <ChevronDown size={18} aria-hidden="true" />
              </summary>
              <p className="binder-layout-example binder-layout-help">
                Обычные и региональные эволюции идут параллельно. Например, Раттата → Ратикейт в
                одном ряду, а Раттата Алолы → Ратикейт Алолы в соседнем.
              </p>
              <AlbumEditor
                albums={albums}
                busy={busy || savingRules}
                apply={apply}
                form={form}
                rulesId={dex?.ready ? rulesId : null}
                rulesDirty={rulesDirty}
                onAdd={addAlbum}
                onChange={(id, patch) => {
                  dirty();
                  setAlbums((current) =>
                    current.map((album) => (album.id === id ? { ...album, ...patch } : album)),
                  );
                }}
                onRemove={(id, index) => {
                  dirty();
                  setAlbums(albums.filter((album) => album.id !== id));
                  requestAnimationFrame(() => {
                    if (!result && albums.length === 1) {
                      configureAction.current?.focus();
                      return;
                    }
                    const fields = form.current?.querySelectorAll("[data-album-name]");
                    const target =
                      fields?.[index] ||
                      fields?.[index - 1] ||
                      form.current?.querySelector("[data-add-album]");
                    target?.focus();
                  });
                }}
              />
            </details>
          )}
          {result ? (
            <Book
              key={result.id}
              layout={result.layout}
              preview={result.preview}
              heading={bookHeading}
              save={() => apply(true)}
              canSave={Boolean(previewKey) && !busy && !savingRules && !rulesDirty}
            />
          ) : (
            !albums.length && <FirstAlbum configure={addAlbum} action={configureAction} />
          )}
        </>
      )}
      {source.loadRules && (
        <div className="binder-rules" id={rulesId} tabIndex={-1}>
          {rulesError && (
            <p role="alert" className="has-text-danger">
              {rulesError}
            </p>
          )}
          {dex?.ready ? (
            <DexRules
              dex={dex}
              byId={new Map(dex.species.map((species) => [species.species_id, species]))}
              save={saveRules}
              busy={busy || savingRules}
              onDirtyChange={setRulesDirty}
            />
          ) : !dex && rulesError ? (
            <Button
              onClick={() => {
                setRulesError("");
                retryRules(rulesAttempt + 1);
              }}
            >
              Повторить загрузку правил
            </Button>
          ) : !dex ? (
            <p role="status">Загружаем правила коллекции…</p>
          ) : (
            <p className="card-desk-muted">
              Чтобы изменить правила коллекции, подготовь данные Покедекса на компьютере.
            </p>
          )}
        </div>
      )}
    </section>
  );
}
