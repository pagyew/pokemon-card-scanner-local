"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  Plus,
  ScanLine,
  FolderOpen,
  ListOrdered,
} from "lucide-react";
import { api, copyWriteOptions, plural } from "@/lib/client.mjs";
import { isSinglePokemonCard } from "@/lib/dex/card-eligibility.mjs";
import { Button, Dialog, ArtImage, Notice } from "@/components/ui";
import { SessionCardsDialog } from "@/components/scanner/SessionCards.jsx";
import { CardPicker } from "@/components/CardPicker.jsx";
import {
  CollectionCopy,
  CollectionFilters,
  CollectionTile,
  CopyRemoval,
} from "@/components/collection/CollectionVisuals.jsx";
const copyWord = (n) => plural(n, ["экземпляр", "экземпляра", "экземпляров"]),
  artWord = (n) => plural(n, ["иллюстрация", "иллюстрации", "иллюстраций"]);
const artKey = (copy) => copy.card.painting_id || copy.painting_id;
const groupKey = (copy, split) => artKey(copy) + (split ? "|" + (copy.language || "?") : "");
export default function Collection() {
  const [copies, setCopies] = useState(null),
    [split, setSplit] = useState(false),
    [view, setView] = useState("grid"),
    [q, setQ] = useState(""),
    [modal, setModal] = useState(null),
    [addedCounts, setAddedCounts] = useState(() => new Map()),
    [current, setCurrent] = useState(null),
    [editing, setEditing] = useState(null),
    [deleting, setDeleting] = useState(null),
    [focusCopyId, setFocusCopyId] = useState(null),
    [refinedId, setRefinedId] = useState(null),
    [restore, setRestore] = useState(null),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [busy, setBusy] = useState(false);
  const picker = useRef(null),
    collection = useRef(null),
    pending = useRef(false),
    addRequests = useRef(new Map()),
    openGroup = useRef(null);
  async function reload() {
    const [rows, preferences] = await Promise.all([api("/api/copies"), api("/api/preferences")]);
    setCopies(rows);
    setSplit(Boolean(preferences.split_languages));
  }
  useEffect(() => {
    reload().catch((e) => setError(e.message));
  }, []);
  async function act(fn) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await fn();
    } catch (e) {
      setError(e.message);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  const illustrations = useMemo(() => {
    const groups = new Map();
    for (const c of copies || []) {
      const key = groupKey(c, split);
      if (!groups.has(key)) groups.set(key, { key, rows: [], card: c.card });
      groups.get(key).rows.push(c);
    }
    return [...groups.values()];
  }, [copies, split]);
  const filtered = illustrations.filter((illustration) =>
    illustration.rows.some(({ card }) =>
      [card.name, card.english_name, card.number, card.set_name, card.illustrator]
        .join(" ")
        .toLocaleLowerCase()
        .includes(q.trim().toLocaleLowerCase()),
    ),
  );
  const selected = illustrations.find((illustration) => illustration.key === current);
  const refining = selected?.rows.find((copy) => copy.id === editing?.id);
  const originalArt =
    typeof refining?.card?.painting_id === "string" ? refining.card.painting_id.trim() : "";
  const canRefineArt = Boolean(originalArt && !originalArt.startsWith("print:"));
  const wholeCatalog = !canRefineArt || Boolean(editing?.wholeCatalog);
  const arts = new Set((copies || []).map(artKey)).size;
  useEffect(() => {
    if (!focusCopyId || editing || deleting || modal !== "illustration") return;
    const frame = requestAnimationFrame(() => {
      collection.current?.querySelector(`[data-refine-copy="${CSS.escape(focusCopyId)}"]`)?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [focusCopyId, editing, deleting, modal]);
  function close() {
    openGroup.current = null;
    setModal(null);
    setCurrent(null);
    setEditing(null);
    setDeleting(null);
    setFocusCopyId(null);
    setRefinedId(null);
    setRestore(null);
    setError("");
    if (modal === "illustration") {
      requestAnimationFrame(() => {
        const page = collection.current;
        if (page && !page.contains(document.activeElement)) {
          page.querySelector('input[name="collection-search"]')?.focus({ preventScroll: true });
        }
      });
    }
  }
  function openIllustration(illustration) {
    setRefinedId(null);
    setFocusCopyId(null);
    setCurrent(illustration.key);
    openGroup.current = illustration.key;
    setEditing(null);
    setModal("illustration");
    setError("");
  }
  function openCatalog() {
    setAddedCounts(new Map());
    setNotice("");
    setError("");
    setModal("add");
  }
  function addCopy(card) {
    return act(async () => {
      const key = card.printing_id;
      const requestId = addRequests.current.get(key) || crypto.randomUUID();
      addRequests.current.set(key, requestId);
      const copy = await api(
        "/api/copies",
        { printing_id: key, request_id: requestId },
        copyWriteOptions(),
      ).catch((error) => {
        if (error instanceof TypeError || ["AbortError", "TimeoutError"].includes(error.name))
          throw Error("Нет ответа на добавление. Нажми кнопку ещё раз.");
        throw error;
      });
      addRequests.current.delete(key);
      if (!copy) throw Error("Экземпляр уже был удалён. Повтори добавление.");
      setCopies((rows) =>
        rows?.some(({ id }) => id === copy.id) ? rows : [copy, ...(rows || [])],
      );
      setAddedCounts((counts) => new Map(counts).set(key, (counts.get(key) || 0) + 1));
      setNotice(`Добавлена карта «${card.name}».`);
    });
  }
  function deleteCopy(copy) {
    return act(async () => {
      const { removed } = await api("/api/copies/remove", { id: copy.id });
      setDeleting((candidate) => (candidate?.id === copy.id ? null : candidate));
      setCopies((rows) => rows.filter(({ id }) => id !== copy.id));
      if (openGroup.current === selected.key) {
        const remaining =
          selected.rows.find(({ id }) => id !== copy.id) ||
          copies.find((item) => item.id !== copy.id && artKey(item) === artKey(copy));
        if (remaining) {
          openGroup.current = groupKey(remaining, split);
          setCurrent(openGroup.current);
          setFocusCopyId(remaining.id);
        } else {
          close();
        }
      }
      setNotice(removed ? "Экземпляр удалён." : "Экземпляр уже был удалён.");
    });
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
    <article className="collection-page" ref={collection}>
      <div className="collection-banner">
        <div>
          <div className="collection-heading">
            <h1 className="page-title">Коллекция</h1>
            <Button variant="quiet" disabled={busy} onClick={() => setModal("sessions")}>
              <ListOrdered size={17} aria-hidden /> Сеансы
            </Button>
          </div>
          <p className="collection-count">
            {copies === null
              ? "Загрузка коллекции…"
              : `${copies.length} ${copyWord(copies.length)} · ${arts} ${artWord(arts)}`}
          </p>
        </div>
        <div className="button-row collection-actions">
          <Link className="button is-primary" href="/scan">
            <ScanLine size={17} aria-hidden /> Сканировать
          </Link>
          <Button disabled={busy || copies === null} onClick={openCatalog}>
            <Plus size={16} aria-hidden />
            Из каталога
          </Button>
        </div>
        <img className="collection-spot" src="/card-spot.webp" width="260" height="173" alt="" />
      </div>
      <p role="alert" className={error && !modal ? "issue" : "is-sr-only"}>
        {!modal && error}
      </p>
      <p role="status" className={notice && !modal ? "muted" : "is-sr-only"}>
        {!modal && notice}
      </p>
      <CollectionFilters
        view={view}
        setView={setView}
        query={q}
        setQuery={setQ}
        split={split}
        disabled={busy || copies === null}
        setSplit={(value) =>
          act(async () => {
            setSplit(value);
            try {
              const preferences = await api("/api/preferences", { split_languages: value });
              setSplit(Boolean(preferences.split_languages));
            } catch (error) {
              setSplit(split);
              throw error;
            }
          })
        }
      />
      {copies === null ? (
        <div className="k-skeleton" role="status">
          {error ? "Коллекция недоступна" : "Открываем коллекцию…"}
        </div>
      ) : !illustrations.length ? (
        <div className="empty-state">
          <FolderOpen size={30} />
          <h2>Пока нет карт</h2>
          <p>Открой камеру или выбери первое издание из каталога.</p>
        </div>
      ) : !filtered.length ? (
        <p className="empty-state">По этому запросу карт нет.</p>
      ) : (
        <div className={view === "grid" ? "art-grid" : "art-list"}>
          {filtered.map((illustration) => (
            <CollectionTile
              key={illustration.key}
              card={illustration.card}
              count={illustration.rows.length}
              printing={Boolean(illustration.rows[0].printing_id)}
              multiplePrintings={
                new Set(illustration.rows.map(({ printing_id }) => printing_id)).size > 1
              }
              onOpen={() => openIllustration(illustration)}
            />
          ))}
        </div>
      )}
      <div className="backup-line">
        <Button variant="soft" onClick={() => setModal("backup")}>
          <ArrowDownToLine size={16} /> Резервная копия
        </Button>
        <input ref={picker} type="file" accept=".json,application/json" hidden onChange={file} />
      </div>
      {modal === "sessions" && <SessionCardsDialog onClose={close} />}
      {modal && modal !== "sessions" && (
        <Dialog
          wide={modal === "add" || modal === "illustration"}
          title={
            {
              add: "Добавить из каталога",
              illustration: selected?.card.name || "Экземпляры",
              backup: "Резервная копия",
              restore: "Восстановить коллекцию?",
            }[modal]
          }
          onClose={close}
          footer={
            modal === "add" &&
            (error ? (
              <Notice tone="error">{error}</Notice>
            ) : (
              notice && <Notice tone="success">{notice}</Notice>
            ))
          }
        >
          {modal === "add" && (
            <CardPicker
              disabled={busy}
              autoFocus
              onPick={addCopy}
              actionLabel="Добавить"
              addedCounts={addedCounts}
              keepPreviewOnPick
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
                <Button onClick={() => picker.current?.click()}>
                  <ArrowUpFromLine size={16} />
                  Восстановить из файла
                </Button>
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
                <Button
                  variant="primary"
                  disabled={busy}
                  onClick={() =>
                    act(async () => {
                      await api("/api/restore", restore);
                      await reload();
                      close();
                      setNotice("Коллекция восстановлена.");
                    })
                  }
                >
                  Восстановить
                </Button>
                <Button onClick={close}>Отмена</Button>
              </div>
            </>
          )}
          {modal === "illustration" && selected && (
            <>
              <div className="illustration-summary">
                <ArtImage card={selected.card} />
                <div>
                  <b>
                    {selected.rows.length} {copyWord(selected.rows.length)}
                  </b>
                  <p>{selected.card.illustrator}</p>
                </div>
              </div>
              <ul className="collection-copy-list" aria-label="Экземпляры">
                {selected.rows.map((copy) => (
                  <CollectionCopy
                    key={copy.id}
                    copy={copy}
                    refined={copy.id === refinedId}
                    disabled={busy}
                    dexHref={
                      copy.printing_id && isSinglePokemonCard(copy.card)
                        ? `/pokedex?copy=${encodeURIComponent(copy.id)}`
                        : undefined
                    }
                    onRefine={() => {
                      setFocusCopyId(null);
                      setEditing({ id: copy.id });
                    }}
                    onDelete={() => {
                      setError("");
                      setFocusCopyId(null);
                      setDeleting(copy);
                    }}
                  />
                ))}
              </ul>
            </>
          )}
          {modal !== "add" && (
            <>
              <p role="alert" className={error && !refining && !deleting ? "issue" : "is-sr-only"}>
                {!refining && !deleting && error}
              </p>
              <p role="status" className={notice ? "muted" : "is-sr-only"}>
                {notice}
              </p>
            </>
          )}
        </Dialog>
      )}
      {modal === "illustration" && deleting && (
        <CopyRemoval
          copy={deleting}
          busy={busy}
          error={error}
          onClose={() => {
            setDeleting(null);
            setError("");
          }}
          onDelete={() => deleteCopy(deleting)}
        />
      )}
      {modal === "illustration" && refining && (
        <Dialog
          title="Уточнить выпуск"
          description={refining.card.name}
          wide
          initialFocus={canRefineArt ? undefined : "input"}
          onClose={() => {
            setEditing(null);
            setError("");
          }}
        >
          {canRefineArt && (
            <div
              className="display-options refinement-scope"
              role="group"
              aria-label="Область поиска"
            >
              <Button
                variant="quiet"
                className={!wholeCatalog ? "chosen" : undefined}
                aria-pressed={!wholeCatalog}
                disabled={busy}
                onClick={() => setEditing({ ...editing, wholeCatalog: false })}
              >
                Эта иллюстрация
              </Button>
              <Button
                variant="quiet"
                className={wholeCatalog ? "chosen" : undefined}
                aria-pressed={wholeCatalog}
                disabled={busy}
                onClick={() => setEditing({ ...editing, wholeCatalog: true })}
              >
                Весь каталог
              </Button>
            </div>
          )}
          <CardPicker
            key={wholeCatalog ? "catalog" : originalArt}
            painting={wholeCatalog ? undefined : originalArt}
            compactArt={!wholeCatalog}
            initial={wholeCatalog ? refining.card.english_name || refining.card.name : ""}
            selected={refining.printing_id}
            disabled={busy}
            onPick={(chosen) =>
              act(async () => {
                const updated = await api("/api/copies/edit", {
                  id: refining.id,
                  printing_id: chosen.printing_id,
                });
                setCopies((rows) => rows.map((copy) => (copy.id === updated.id ? updated : copy)));
                if (openGroup.current === groupKey(refining, split)) {
                  openGroup.current = groupKey(updated, split);
                  setCurrent(openGroup.current);
                  setEditing(null);
                  setRefinedId(updated.id);
                  setFocusCopyId(updated.id);
                }
              })
            }
          />
          <p role="alert" className={error ? "issue" : "is-sr-only"}>
            {error}
          </p>
        </Dialog>
      )}
    </article>
  );
}
