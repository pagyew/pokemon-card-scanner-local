"use client";

import { useEffect, useRef, useState } from "react";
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
import "../pocket-workspace.css";

const modes = {
  family: "По эволюциям",
  dex: "По номеру Покедекса",
  thematic: "По тематическим группам",
};
const states = { ...statusLabels, uncollected: "Зарезервировано" };
const defaults = { sheet_count: 20, sides: 2, rows: 3, cols: 3 };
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
const spreadName = (spread) =>
  spread.pages.length === 1 ? `Страница ${spread.pages[0]}` : `Страницы ${spread.pages.join("–")}`;

function NumberField({ title, name, value, max, change, disabled }) {
  return (
    <label className="card-desk-field">
      <span>{title}</span>
      <input
        className="input"
        type="number"
        value={value}
        name={name}
        min={1}
        max={max}
        required
        disabled={disabled}
        onChange={(event) => change(name, event.target.value)}
      />
    </label>
  );
}

function AlbumEditor({ albums, mode, onChange, onMode, onAdd, onRemove, apply, busy, form }) {
  return (
    <form
      className="card-desk-panel-body"
      ref={form}
      onSubmit={(event) => {
        event.preventDefault();
        apply(false);
      }}
    >
      <SelectField title="Порядок карточек" value={mode} disabled={busy} onChange={onMode}>
        {Object.entries(modes).map(([id, label]) => (
          <option value={id} key={id}>
            {label}
          </option>
        ))}
      </SelectField>
      {albums.map((album, index) => {
        const field = (name, value) => onChange(album.id, name, value);
        const title = `Альбом ${index + 1}`;
        return (
          <fieldset className="album-config-row" key={album.id}>
            <legend>{title}</legend>
            <label className="card-desk-field album-name">
              <span>Название</span>
              <input
                className="input"
                type="text"
                name="name"
                disabled={busy}
                value={album.name}
                maxLength={100}
                onChange={(event) => field("name", event.target.value)}
              />
            </label>
            <NumberField
              title="Листов"
              name="sheet_count"
              value={album.sheet_count}
              max={200}
              disabled={busy}
              change={field}
            />
            <SelectField
              title="Сторон листа"
              value={album.sides}
              disabled={busy}
              onChange={(value) => field("sides", value)}
            >
              <option value={2}>Две</option>
              <option value={1}>Одна</option>
            </SelectField>
            <NumberField
              title="Рядов"
              name="rows"
              value={album.rows}
              max={10}
              disabled={busy}
              change={field}
            />
            <NumberField
              title="Колонок"
              name="cols"
              value={album.cols}
              max={10}
              disabled={busy}
              change={field}
            />
            <button
              type="button"
              className="button is-small album-remove"
              disabled={busy}
              aria-label={`Убрать из раскладки: ${album.name || title}`}
              onClick={() => onRemove(album.id)}
            >
              Убрать из раскладки
            </button>
          </fieldset>
        );
      })}
      <div className="buttons">
        <button type="button" className="button is-small" onClick={onAdd} disabled={busy}>
          Добавить альбом
        </button>
        <button className="button is-primary" disabled={busy || !albums.length}>
          Открыть предпросмотр
        </button>
      </div>
    </form>
  );
}

function FirstAlbum({ configure, action }) {
  return (
    <section className="album-welcome">
      <div>
        <h2 className="title is-4">Первый альбом</h2>
        <p>Укажи число листов, рядов и колонок. Покедекс распределит карты по карманам.</p>
        <button type="button" className="button is-primary" ref={action} onClick={configure}>
          Задать размеры альбома
        </button>
      </div>
      <figure className="album-sample">
        <div className="album-sample-sheet" aria-hidden="true">
          {Array.from({ length: 9 }, (_, index) => (
            <span key={index}>{index === 4 ? "2, 2" : null}</span>
          ))}
        </div>
        <figcaption>Страница 3 × 3. В центре ряд 2, карман 2.</figcaption>
      </figure>
    </section>
  );
}

function Pocket({ slot, open }) {
  const target = slot.target;
  const label = `Ряд ${slot.row}, карман ${slot.col}`;
  if (!target)
    return (
      <li className="album-pocket album-pocket-empty">
        <button type="button" aria-label={label + ", свободно"} onClick={open}>
          Свободно
        </button>
      </li>
    );
  const state = targetState(target);
  const name = targetName(target);
  return (
    <li className={"album-pocket album-pocket-" + state}>
      <button
        type="button"
        title={name}
        aria-label={[label, name, states[state]].join(", ")}
        onClick={open}
      >
        <span className="album-pocket-art">
          <CardArt target={target} />
        </span>
        <span className="album-pocket-label">
          <small>№ {dexNumber(target)}</small>
          <strong>{name}</strong>
          <small>{states[state]}</small>
        </span>
      </button>
    </li>
  );
}

function AlbumPage({ album, page, inspect }) {
  return (
    <section className="album-page" aria-label={`Страница ${page.number}`}>
      <header>
        <h2>Страница {page.number}</h2>
        <span>Лист {page.sheet}</span>
      </header>
      <div
        className="album-pocket-scroll"
        tabIndex={page.cols > 4 ? 0 : undefined}
        role={page.cols > 4 ? "region" : undefined}
        aria-label={
          page.cols > 4 ? `Карманов в ряду: ${page.cols}. Область можно прокрутить.` : undefined
        }
      >
        <ol className="album-pockets" role="list" style={{ "--columns": page.cols }}>
          {page.slots.map((slot) => (
            <Pocket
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
    <DeskDialog title={target ? targetName(target) : "Свободный карман"} onClose={onClose}>
      <p className="card-desk-muted">
        {pocket.album.name} · страница {pocket.page.number} · ряд {pocket.slot.row}, карман{" "}
        {pocket.slot.col}
      </p>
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

function Book({ layout, preview, heading, save, canSave }) {
  const [selectedAlbum, setSelectedAlbum] = useState(0);
  const [selectedSpread, setSelectedSpread] = useState(0);
  const [zoom, setZoom] = useState(null);
  const [pocket, inspect] = useState(null);
  const selectRef = useRef(null);
  const album = layout.albums[selectedAlbum] || layout.albums[0];
  const spread = album.spreads[selectedSpread] || album.spreads[0];
  const displayed = zoom == null ? spread.pages : [zoom];
  function go(value, button) {
    setSelectedSpread(value);
    setZoom(null);
    if (button && (value === 0 || value === album.spreads.length - 1)) selectRef.current.focus();
  }
  return (
    <div className="album-book">
      <div className="album-toolbar">
        <div className="album-book-heading">
          <h2 tabIndex={-1} ref={heading}>
            {preview ? "Предпросмотр" : "Сохранённая раскладка"}
          </h2>
          <p>
            {format(layout.counts.placed)} из {format(layout.counts.targets)} целей ·{" "}
            {format(layout.counts.capacity)} карманов
          </p>
        </div>
        <SelectField
          title="Альбом"
          value={selectedAlbum}
          onChange={(value) => {
            setSelectedAlbum(Number(value));
            go(0);
          }}
        >
          {layout.albums.map((item, index) => (
            <option key={item.id} value={index}>
              {item.name}
            </option>
          ))}
        </SelectField>
        {preview && (
          <button className="button is-primary" type="button" disabled={!canSave} onClick={save}>
            Сохранить раскладку
          </button>
        )}
      </div>
      <div className="album-turnbar">
        <nav className="card-desk-pagination" aria-label="Страницы альбома">
          <button
            type="button"
            className="button is-small"
            disabled={selectedSpread === 0}
            onClick={() => go(selectedSpread - 1, true)}
          >
            Назад
          </button>
          <div className="select is-small">
            <select
              ref={selectRef}
              value={selectedSpread}
              aria-label="Открытые страницы"
              onChange={(event) => go(Number(event.target.value))}
            >
              {album.spreads.map((item, index) => (
                <option value={index} key={index}>
                  {spreadName(item)}
                </option>
              ))}
            </select>
          </div>
          <button
            type="button"
            className="button is-small"
            disabled={selectedSpread === album.spreads.length - 1}
            onClick={() => go(selectedSpread + 1, true)}
          >
            Дальше
          </button>
        </nav>
        {spread.pages.length === 2 && (
          <div className="buttons" role="group" aria-label="Масштаб страниц">
            {[null, ...spread.pages].map((number) => (
              <button
                key={number ?? "overview"}
                type="button"
                className={"button is-small" + (zoom === number ? " is-light" : "")}
                aria-pressed={zoom === number}
                onClick={() => setZoom(number)}
              >
                {number ? `Стр. ${number}` : "Разворот"}
              </button>
            ))}
          </div>
        )}
      </div>
      <div className={"album-spread" + (displayed.length === 2 ? " album-facing" : "")}>
        {displayed.map((number) => (
          <AlbumPage page={album.pages[number - 1]} album={album} inspect={inspect} key={number} />
        ))}
      </div>
      {layout.overflow.length > 0 && (
        <details className="card-desk-panel">
          <summary>Не поместилось · {format(layout.overflow.length)}</summary>
          <ul className="card-desk-panel-body">
            {layout.overflow.map((target) => (
              <li key={target.id}>
                № {dexNumber(target)} · {targetName(target)}
              </li>
            ))}
          </ul>
        </details>
      )}
      {pocket && <PocketDetails pocket={pocket} onClose={() => inspect(null)} />}
    </div>
  );
}

export default function BinderPage() {
  const [loaded, setLoaded] = useState(false);
  const [attempt, retry] = useState(0);
  const [albums, setAlbums] = useState([]);
  const [mode, setMode] = useState("family");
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
  useEffect(() => {
    const controller = new AbortController();
    dexApi("/api/album", undefined, controller.signal)
      .then((saved) => {
        if (controller.signal.aborted) return;
        setAlbums(saved.albums);
        setMode(saved.mode);
        if (saved.layout)
          setResult({ layout: saved.layout, id: ++layoutId.current, preview: false });
        setLoaded(true);
      })
      .catch((error) => {
        if (!controller.signal.aborted) setError(error.message);
      });
    return () => controller.abort();
  }, [attempt]);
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
      form.current?.querySelector("fieldset:last-of-type input")?.focus(),
    );
  }
  async function apply(keep) {
    if (busy || (keep && !previewKey)) return;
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
      const generated = await dexApi("/api/album/" + (keep ? "save" : "preview"), {
        albums: configs,
        mode,
        ...(keep ? { preview_key: previewKey } : {}),
      });
      setResult({ layout: generated.layout, id: ++layoutId.current, preview: !keep });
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
    <section className="card-desk">
      <header className="card-desk-heading">
        <h1 className="page-title">Альбомы</h1>
      </header>
      {error && (
        <p role="alert" className="has-text-danger">
          {error}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      {!loaded ? (
        error ? (
          <button
            className="button"
            onClick={() => {
              setError("");
              retry(attempt + 1);
            }}
          >
            Повторить
          </button>
        ) : (
          <p role="status">Открываем альбомы…</p>
        )
      ) : (
        <>
          {(albums.length > 0 || result) && (
            <details ref={details} className="card-desk-panel" open={!result}>
              <summary>Настройки раскладки</summary>
              <AlbumEditor
                albums={albums}
                mode={mode}
                busy={busy}
                apply={apply}
                form={form}
                onMode={(value) => {
                  dirty();
                  setMode(value);
                }}
                onAdd={addAlbum}
                onChange={(id, name, value) => {
                  dirty();
                  setAlbums(
                    albums.map((album) => (album.id === id ? { ...album, [name]: value } : album)),
                  );
                }}
                onRemove={(id) => {
                  dirty();
                  setAlbums(albums.filter((album) => album.id !== id));
                  if (!result && albums.length === 1)
                    requestAnimationFrame(() => configureAction.current?.focus());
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
              canSave={Boolean(previewKey) && !busy}
            />
          ) : (
            !albums.length && <FirstAlbum configure={addAlbum} action={configureAction} />
          )}
        </>
      )}
    </section>
  );
}
