"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  Plus,
  ScanLine,
  Search,
  LayoutGrid,
  List,
  FolderOpen,
} from "lucide-react";
import { api, langName, plural } from "@/lib/client.mjs";
import { Dialog, ArtImage, CatalogSearch } from "@/components/ui";
import "./collection.css";
const copyWord = (n) => plural(n, ["экземпляр", "экземпляра", "экземпляров"]),
  artWord = (n) => plural(n, ["иллюстрация", "иллюстрации", "иллюстраций"]);
export default function Collection() {
  const [copies, setCopies] = useState(null),
    [split, setSplit] = useState(false),
    [view, setView] = useState("grid"),
    [q, setQ] = useState(""),
    [modal, setModal] = useState(null),
    [current, setCurrent] = useState(null),
    [editing, setEditing] = useState(null),
    [group, setGroup] = useState(""),
    [restore, setRestore] = useState(null),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [busy, setBusy] = useState(false);
  const picker = useRef(null);
  async function reload() {
    const [rows, prefs] = await Promise.all([api("/api/copies"), api("/api/preferences")]);
    setCopies(rows);
    setSplit(!!prefs.split_languages);
  }
  useEffect(() => {
    reload().catch((e) => setError(e.message));
  }, []);
  async function act(fn) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await fn();
      await reload();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  const stacks = useMemo(() => {
    const groups = new Map();
    for (const c of copies || []) {
      const key = c.painting_id + (split ? "|" + (c.language || "?") : "");
      if (!groups.has(key)) groups.set(key, { key, rows: [], card: c.card });
      groups.get(key).rows.push(c);
    }
    return [...groups.values()];
  }, [copies, split]);
  const filtered = stacks.filter((s) =>
    s.rows.some(({ card }) =>
      [card.name, card.english_name, card.number, card.set_name, card.illustrator, card.printing_id]
        .join(" ")
        .toLocaleLowerCase()
        .includes(q.trim().toLocaleLowerCase()),
    ),
  );
  const selected = stacks.find((s) => s.key === current);
  const arts = new Set((copies || []).map((c) => c.painting_id)).size;
  function close() {
    setModal(null);
    setCurrent(null);
    setEditing(null);
    setRestore(null);
  }
  function openStack(s) {
    setCurrent(s.key);
    setEditing(null);
    setModal("stack");
  }
  async function file(e) {
    const f = e.target.files?.[0];
    e.target.value = "";
    if (!f) return;
    try {
      if (f.size > 64 * 1024 * 1024) throw Error("Файл больше 64 МБ.");
      const d = JSON.parse(await f.text());
      if (d.format !== "pokelocal" || d.version !== 1 || !Array.isArray(d.copies))
        throw Error("Выбери JSON-экспорт Картотеки.");
      setRestore(d);
      setModal("restore");
    } catch (e) {
      setError(e.message);
    }
  }
  return (
    <article className="collection-page">
      <div className="collection-banner">
        <div>
          <h1 className="page-title">Коллекция</h1>
          <p className="collection-count">
            {copies === null
              ? "Загрузка коллекции…"
              : `${copies.length} ${copyWord(copies.length)} · ${arts} ${artWord(arts)}`}
          </p>
          <div className="button-row">
            <Link className="button is-primary" href="/scan">
              <ScanLine size={17} /> Сканировать
            </Link>
            <button className="button" onClick={() => setModal("add")}>
              <Plus size={16} />
              Из каталога
            </button>
          </div>
        </div>
        <img className="collection-spot" src="/card-spot.webp" width="260" height="173" alt="" />
      </div>
      {error && (
        <p role="alert" className="issue">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="muted">
          {notice}
        </p>
      )}
      <div className="collection-toolbar">
        <div className="display-options" aria-label="Вид коллекции">
          {[
            [true, LayoutGrid, "Галерея"],
            [false, List, "Список"],
          ].map(([isGrid, Icon, name]) => (
            <button
              key={name}
              onClick={() => setView(isGrid ? "grid" : "list")}
              className={"button " + ((view === "grid") === isGrid ? "chosen" : "")}
              aria-pressed={(view === "grid") === isGrid}
            >
              <Icon size={16} />
              {name}
            </button>
          ))}
        </div>
        <div className="collection-filters">
          <label className="search-field">
            <Search size={16} />
            <input
              aria-label="Поиск по коллекции"
              className="input"
              placeholder="Имя, номер или художник"
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
          </label>
          <label className="checkbox">
            <input
              type="checkbox"
              checked={split}
              disabled={busy}
              onChange={(e) =>
                act(() => api("/api/preferences", { split_languages: e.target.checked }))
              }
            />{" "}
            По языкам
          </label>
        </div>
      </div>
      {copies === null ? (
        <div className="k-skeleton" role="status">
          {error ? "Коллекция недоступна" : "Открываем коллекцию…"}
        </div>
      ) : !stacks.length ? (
        <div className="empty-state">
          <FolderOpen size={30} />
          <h2>Пока нет карт</h2>
          <p>Открой камеру или выбери первое издание из каталога.</p>
        </div>
      ) : !filtered.length ? (
        <p className="empty-state">По этому запросу карт нет.</p>
      ) : (
        <div className={view === "grid" ? "art-grid" : "art-list"}>
          {filtered.map((s) => (
            <button className="collection-card" key={s.key} onClick={() => openStack(s)}>
              <span className="card-cover">
                <ArtImage card={s.card} alt={s.card.name} />
                <span className="copy-badge">×{s.rows.length}</span>
              </span>
              <span className="card-description">
                <span className="card-number">
                  {s.card.number}
                  {split && " · " + langName(s.rows[0].language)}
                </span>
                <strong>{s.card.name}</strong>
                <span className="artist">{s.card.illustrator || "Художник не указан"}</span>
              </span>
            </button>
          ))}
        </div>
      )}
      <div className="backup-line">
        <button className="button is-light" onClick={() => setModal("backup")}>
          <ArrowDownToLine size={16} /> Резервная копия
        </button>
        <input ref={picker} type="file" accept=".json,application/json" hidden onChange={file} />
      </div>
      {modal && (
        <Dialog
          title={
            {
              add: "Добавить из каталога",
              stack: selected?.card.name || "Стопка",
              backup: "Резервная копия",
              restore: "Восстановить коллекцию?",
            }[modal]
          }
          onClose={close}
        >
          {modal === "add" && (
            <CatalogSearch
              onChoose={(c) =>
                act(async () => {
                  await api("/api/copies", {
                    printing_id: c.printing_id,
                    request_id: crypto.randomUUID(),
                    art_only: false,
                  });
                  close();
                  setNotice("Экземпляр добавлен.");
                })
              }
            />
          )}
          {modal === "backup" && (
            <>
              <p>
                В файл входят экземпляры, поправки, правила покедекса и сохранённые места в
                альбомах.
              </p>
              <div className="button-row dialog-actions">
                <a className="button is-primary" href="/api/export" download>
                  <ArrowDownToLine size={16} />
                  Скачать JSON
                </a>
                <button className="button" onClick={() => picker.current?.click()}>
                  <ArrowUpFromLine size={16} />
                  Восстановить из файла
                </button>
              </div>
            </>
          )}
          {modal === "restore" && restore && (
            <>
              <p>
                Текущая коллекция содержит {copies?.length || 0} экз. Файл содержит{" "}
                {restore.copies.length} экз. Восстановление заменит экземпляры, настройки и
                раскладку.
              </p>
              <div className="button-row dialog-actions">
                <button
                  className="button is-primary"
                  disabled={busy}
                  onClick={() =>
                    act(async () => {
                      await api("/api/restore", restore);
                      close();
                      setNotice("Коллекция восстановлена.");
                    })
                  }
                >
                  Восстановить
                </button>
                <button className="button" onClick={close}>
                  Отмена
                </button>
              </div>
            </>
          )}
          {modal === "stack" && selected && (
            <>
              <div className="stack-summary">
                <ArtImage card={selected.card} />
                <div>
                  <b>
                    {selected.rows.length} {copyWord(selected.rows.length)}
                  </b>
                  <p>{selected.card.illustrator}</p>
                </div>
              </div>
              {selected.rows.map((c) => (
                <section className="copy-row" key={c.id}>
                  <strong>
                    {c.printing_id
                      ? langName(c.language) + " · " + c.card.number
                      : "Иллюстрация · выпуск уточняется"}
                  </strong>
                  <p>{c.card.set_name}</p>
                  {c.address && <p>{c.address}</p>}
                  <div className="button-row">
                    <button
                      className="button is-small"
                      onClick={() => setEditing({ id: c.id, type: "card" })}
                    >
                      Уточнить выпуск
                    </button>
                    <button
                      className="button is-small"
                      onClick={() => {
                        setEditing({ id: c.id, type: "group" });
                        setGroup(c.painting_id);
                      }}
                    >
                      Изменить стопку
                    </button>
                  </div>
                  {editing?.id === c.id &&
                    (editing.type === "card" ? (
                      <CatalogSearch
                        initial={c.card.english_name || c.card.name}
                        onChoose={(chosen) =>
                          act(async () => {
                            await api("/api/copies/edit", {
                              id: c.id,
                              printing_id: chosen.printing_id,
                            });
                            close();
                            setNotice("Издание исправлено.");
                          })
                        }
                      />
                    ) : (
                      <form
                        className="group-form"
                        onSubmit={(e) => {
                          e.preventDefault();
                          act(async () => {
                            await api("/api/copies/edit", { id: c.id, painting_id: group });
                            close();
                          });
                        }}
                      >
                        <label>
                          Идентификатор стопки
                          <input
                            className="input"
                            value={group}
                            onChange={(e) => setGroup(e.target.value)}
                            list="art-groups"
                            required
                            maxLength={300}
                          />
                        </label>
                        <datalist id="art-groups">
                          {[...new Set(copies.map((c) => c.painting_id))].map((g) => (
                            <option key={g} value={g} />
                          ))}
                        </datalist>
                        <button className="button is-primary" disabled={busy}>
                          Сохранить
                        </button>
                      </form>
                    ))}
                </section>
              ))}
            </>
          )}
          {error && (
            <p role="alert" className="issue">
              {error}
            </p>
          )}
        </Dialog>
      )}
    </article>
  );
}
