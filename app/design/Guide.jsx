"use client";
import { useLayoutEffect, useRef, useState } from "react";
import {
  ScanLine,
  Trash2,
  ArrowDownToLine,
  LayoutGrid,
  X,
  Plus,
  ChevronLeft,
  ChevronRight,
  Search,
  ImageOff,
} from "lucide-react";
import { Button, IconButton, Dialog, Notice } from "@/components/ui";
import { NavItem } from "@/components/workspace";
import { AlbumExample, RulesExample } from "./WorkspaceExamples";
import { CollectionCopy, CopyRemoval } from "@/components/collection/CollectionVisuals";
import { comparisonPrintings } from "./examples.mjs";
import { ScanGuide } from "@/components/scanner/ScanGuide";
import { ScanSettings } from "@/components/scanner/ScanSettings";
import { MeasureResults } from "@/components/scanner/MeasureResults";
import { ScanDiagnostic, ScanJournalSummary } from "../scan-journal/ScanJournal.jsx";
import "../scan-journal/scan-journal.css";
import { ConnectedPhone } from "../connect/ConnectedPhone.jsx";
import { CardPicker } from "@/components/CardPicker";
import { CollectionTile, CollectionFilters } from "@/components/collection/CollectionVisuals";
import { DexIllustration } from "@/components/pokedex/DexIllustration";
import { DexFilters, DexTile } from "@/components/pokedex/DexVisuals";
import { BinderAlbumPage, BinderNumberField } from "@/components/binder/Binder";
import { SelectField, CheckField } from "@/lib/dex/client";
const chapters = [
  ["actions", "Кнопки"],
  ["forms", "Поля и фильтры"],
  ["cards", "Карты"],
  ["scanner", "Сканер"],
  ["binder", "Альбом"],
  ["states", "Окна и состояния"],
  ["brand", "Стиль и знак"],
];
const sampleMeasurements = [
  {
    expected: { printing_id: "example/1" },
    observed: { status: "exact", printing_id: "example/1", warm: false, latency_ms: 1510 },
  },
  {
    expected: { printing_id: "example/2", painting_id: "example-art-2" },
    observed: { status: "art", painting_id: "example-art-2", warm: true, latency_ms: 710 },
  },
  {
    expected: { printing_id: "example/3" },
    observed: { status: "exact", printing_id: "example/4", warm: true, latency_ms: 880 },
  },
  { expected: null, observed: { status: "unknown", warm: true, latency_ms: 340 } },
];
const sampleScanSummary = {
  scans: { total: 9, exact: 3, art: 2, ambiguous: 1, unknown: 2, busy: 1 },
  actions: { add: 3, resolve: 1 },
  reviews: { confirmed_requests: 2, manual_choice_requests: 1, unlinked_choices: 0 },
  reasons: { no_card: 2, printing_unconfirmed: 2, choose_printing: 1, busy: 1 },
  latency_ms: { count: 8, p50: 680, p95: 1350 },
  preview: {
    empty: 30,
    settling: 12,
    presentations: 9,
    capture: { attempts: 10, manual: 1, discarded: 2, submitted: 8 },
  },
};
const isChapter = (value) => chapters.some(([id]) => id === value);
const variants = [
  ["primary", "Основная", "Сканировать", ScanLine],
  ["secondary", "Вторичная", "Добавить карту", Plus],
  ["soft", "С подложкой", "Скачать копию", ArrowDownToLine],
  ["quiet", "Без обводки", "Отменить", null],
  ["danger", "Удаление", "Убрать альбом", Trash2],
];
function Part({ title, children }) {
  return (
    <section className="guide-part">
      <h2>{title}</h2>
      {children}
    </section>
  );
}
function Actions({ choose }) {
  const [pressed, setPressed] = useState(true),
    [action, setAction] = useState("");
  const click = (label) => setAction("Выбрано действие «" + label + "».");
  return (
    <>
      <Part title="Варианты кнопок">
        <div className="button-specimens">
          {variants.map(([v, label, action, Icon]) => (
            <section key={v} className="button-specimen">
              <h3>{label}</h3>
              <div className="button-specimen-states">
                <div>
                  <small>Доступна</small>
                  <Button variant={v} onClick={() => click(action)}>
                    {Icon && <Icon aria-hidden size={17} />}
                    {action}
                  </Button>
                </div>
                <div>
                  <small>В работе</small>
                  <Button variant={v} loading>
                    {action}
                  </Button>
                </div>
                <div>
                  <small>Недоступна</small>
                  <Button variant={v} disabled>
                    {action}
                  </Button>
                </div>
              </div>
            </section>
          ))}
        </div>
      </Part>
      <Part title="Размеры и назначение">
        <div className="guide-variants">
          {[
            ["Стандартная", <Button onClick={() => click("Открыть")}>Открыть</Button>],
            [
              "Компактная",
              <Button compact onClick={() => click("Назад")}>
                Назад
              </Button>,
            ],
            [
              "С выбором",
              <Button aria-pressed={pressed} onClick={() => setPressed(!pressed)}>
                <LayoutGrid aria-hidden size={17} /> Галерея
              </Button>,
            ],
            [
              "Только значок",
              <IconButton label="Найти карту" onClick={() => choose("picker")}>
                <Search aria-hidden size={18} />
              </IconButton>,
            ],
            [
              "На всю ширину",
              <Button className="is-fullwidth" onClick={() => choose("picker")}>
                Выбрать карту
              </Button>,
            ],
          ].map(([label, button]) => (
            <div key={label}>
              <span>{label}</span>
              {button}
            </div>
          ))}
        </div>
        <p className="guide-feedback" role="status">
          {action}
        </p>
      </Part>
    </>
  );
}
function Fields() {
  const [count, setCount] = useState("20"),
    [side, setSide] = useState("2"),
    [checked, setChecked] = useState(true),
    [view, setView] = useState("grid"),
    [q, setQ] = useState(""),
    [dexQ, setDexQ] = useState(""),
    [status, setStatus] = useState("");
  const [camera, setCamera] = useState({
    settings: true,
    devices: [{ deviceId: "sample", label: "Пример камеры" }],
    device: "",
    language: "",
    duplicatePolicy: "all",
  });
  const option = (key, value) => setCamera((current) => ({ ...current, [key]: value }));
  return (
    <>
      <Part title="Поля альбома">
        <div className="guide-fields">
          <BinderNumberField
            title="Количество листов"
            name="sheet_count"
            value={count}
            change={(_, v) => setCount(v)}
            max={200}
          />
          <SelectField title="Сторон листа" value={side} onChange={setSide}>
            <option value="1">Одна</option>
            <option value="2">Две</option>
          </SelectField>
        </div>
        <CheckField title="Учитывать региональные формы" checked={checked} onChange={setChecked} />
      </Part>
      <Part title="Фильтры коллекции">
        <CollectionFilters
          {...{ view, setView, query: q, setQuery: setQ, split: checked, setSplit: setChecked }}
        />
      </Part>
      <Part title="Параметры сканера">
        <ScanSettings
          view={camera}
          changeDevice={(v) => option("device", v)}
          changeFraming={(v) => option("framing", v)}
          changeLanguage={(v) => option("language", v)}
          changeDuplicates={(v) => option("duplicatePolicy", v)}
        />
      </Part>
      <Part title="Правила покедекса и тематические группы">
        <RulesExample />
      </Part>
      <Part title="Поиск в покедексе">
        <DexFilters query={dexQ} setQuery={setDexQ} status={status} setStatus={setStatus} />
      </Part>
    </>
  );
}
function GuideCards({ cards, loadError, onInspect }) {
  const [selected, setSelected] = useState("");
  const sameArt = comparisonPrintings.map(([id]) => cards.find((card) => card.printing_id === id));
  const first = cards[0];
  const [dexOpen, setDexOpen] = useState(false);
  const [demoSelection, setDemoSelection] = useState(undefined);
  const chosen = demoSelection === undefined ? first : demoSelection;
  const [removing, setRemoving] = useState(false);
  const sampleCopy = first && { id: "sample", printing_id: first.printing_id, card: first };
  const target = first
    ? {
        ...first,
        name: first.speciesName,
        species_id: first.dex_number,
        id: String(first.dex_number),
        preferred_print_id: chosen?.printing_id,
        preferred_print: chosen,
        owned_prints: [first],
        known_card: true,
        collected: true,
      }
    : null;
  return (
    <>
      {sameArt.every(Boolean) && (
        <Part title="Подбор выпуска для иллюстрации">
          <CardPicker
            painting={sameArt[0].painting_id}
            leads={sameArt}
            compactArt
            selected={selected}
            onPick={(card) => setSelected(card.printing_id)}
          />
        </Part>
      )}
      <Part title="Выбор выпуска">
        {cards.length ? (
          <CardPicker
            choices={cards}
            selected={selected}
            onPick={(c) => setSelected(c.printing_id)}
          />
        ) : (
          <p role="status">{loadError || "Чтобы увидеть эталоны, подготовь локальный каталог."}</p>
        )}
      </Part>
      {first && (
        <Part title="Коллекция и покедекс">
          <div className="guide-tiles">
            <CollectionTile card={first} count={2} printing onOpen={() => onInspect(first.name)} />
            <DexTile target={target} onOpen={() => setDexOpen(true)} />
          </div>
        </Part>
      )}
      {dexOpen && target && (
        <DexIllustration
          target={target}
          catalogChoices={cards.filter((card) => card.dex_number === first.dex_number)}
          onSave={(card) => {
            setDemoSelection(card);
            setDexOpen(false);
          }}
          onReset={() => {
            setDemoSelection(null);
            setDexOpen(false);
          }}
          onClose={() => setDexOpen(false)}
        />
      )}
      {sampleCopy && (
        <Part title="Экземпляр в коллекции">
          <ul className="collection-copy-list">
            <CollectionCopy
              copy={sampleCopy}
              onRefine={() => onInspect(first.name)}
              onDelete={() => setRemoving(true)}
            />
          </ul>
          {removing && (
            <CopyRemoval
              copy={sampleCopy}
              onClose={() => setRemoving(false)}
              onDelete={() => {
                setRemoving(false);
                onInspect("Экземпляр удалён из примера.");
              }}
            />
          )}
        </Part>
      )}
      <Part title="Карманы альбома">
        <div className="guide-book binder-workspace">
          <BinderAlbumPage
            album={{ name: "Образец" }}
            page={{
              number: 1,
              sheet: 1,
              cols: 3,
              slots: [
                { row: 1, col: 1, target },
                { row: 1, col: 2, reserved: true },
                { row: 1, col: 3 },
              ],
            }}
            inspect={({ slot }) =>
              onInspect(
                "Ряд " +
                  slot.row +
                  ", карман " +
                  slot.col +
                  " · " +
                  (slot.target?.name || (slot.reserved ? "Зарезервировано" : "Свободно")),
              )
            }
          />
        </div>
      </Part>
    </>
  );
}
function States({ choose }) {
  const [page, setPage] = useState(1);
  return (
    <>
      <Part title="Окна">
        <div className="button-row">
          <Button onClick={() => choose("picker")}>Выбрать из каталога</Button>
          <Button onClick={() => choose("confirm")}>Окно подтверждения</Button>
        </div>
      </Part>
      <Part title="Сообщения">
        <div className="guide-stack">
          <Notice tone="success">Экземпляр добавлен.</Notice>
          <Notice>Иллюстрация добавлена. Выпуск можно уточнить позже.</Notice>
          <Notice tone="error">Камера недоступна. Разреши доступ в настройках браузера.</Notice>
        </div>
      </Part>
      <Part title="Подключение телефона">
        <p className="example-note">
          Пример состояния после подключения. Ссылка ведёт на вкладку сканера в справочнике.
        </p>
        <ConnectedPhone heading="h3" scannerHref="#scanner" />
      </Part>
      <Part title="Навигация и раскрытие">
        <div className="guide-nav">
          <NavItem href="/scan" name="Сканер" icon={ScanLine} />
          <NavItem href="/collection" name="Коллекция" icon={LayoutGrid} />
        </div>
        <details className="card-desk-panel">
          <summary>Настройки раскладки</summary>
          <div className="card-desk-panel-body">Порядок карточек и размеры альбома.</div>
        </details>
        <div className="card-desk-pagination">
          <IconButton
            label="Предыдущая страница"
            disabled={page === 1}
            onClick={() => setPage(page - 1)}
          >
            <ChevronLeft size={18} />
          </IconButton>
          <span aria-live="polite">Страница {page} из 3</span>
          <IconButton
            label="Следующая страница"
            disabled={page === 3}
            onClick={() => setPage(page + 1)}
          >
            <ChevronRight size={18} />
          </IconButton>
        </div>
      </Part>
      <Part title="Пустое состояние и прогресс">
        <div className="empty-state">
          <ImageOff aria-hidden size={24} />
          <h3>По запросу нет карт</h3>
          <p>Попробуй имя или номер другого выпуска.</p>
        </div>
        <progress
          className="progress guide-progress"
          value="2"
          max="3"
          aria-label="Две из трёх карт"
        />
      </Part>
    </>
  );
}
function Brand() {
  return (
    <>
      <Part title="Знак и название">
        <div className="brand-specimen">
          <img src="/brand/wordmark.svg" width="270" height="67" alt="Картотека" />
        </div>
        <div className="button-row">
          <a href="/brand/mark.svg" className="button" download>
            <ArrowDownToLine size={16} /> Знак SVG
          </a>
          <a href="/brand/wordmark.svg" className="button" download>
            Название со знаком
          </a>
        </div>
      </Part>
      <Part title="Типографика">
        <div className="type-sheet">
          <dl className="type-roles">
            {[
              ["Заголовок страницы", "h1", "Коллекция"],
              ["Заголовок раздела", "h2", "Любимые иллюстрации"],
              ["Основной текст", "body", "Карты из моей коллекции"],
              ["Действие", "control", "Выбрать выпуск"],
              ["Подпись", "caption", "Иллюстратор · Mitsuhiro Arita"],
            ].map(([label, token, example]) => (
              <div key={token}>
                <dt>{label}</dt>
                <dd
                  style={{
                    fontSize: "var(--k-" + token + ")",
                    fontWeight: token.startsWith("h")
                      ? "var(--k-weight-heading)"
                      : token === "control"
                        ? "var(--k-weight-label)"
                        : 400,
                  }}
                >
                  {example}
                </dd>
              </div>
            ))}
          </dl>
          <p>
            Rubik · <span lang="ja">ピカチュウV-UNION</span> ·{" "}
            <span lang="zh-Hans">皮卡丘V-UNION</span>
          </p>
          <code>№ 0025　111/S-P</code>
        </div>
      </Part>
      <Part title="Цвет">
        <div className="swatches">
          {[
            ["Бумага", "paper"],
            ["Чернила", "ink"],
            ["Подпись", "muted"],
            ["Граница", "line"],
            ["Основное действие", "primary"],
            ["Выбор", "selection"],
            ["Закладка", "gold"],
            ["Фокус", "focus"],
            ["Успех", "success"],
            ["Ошибка", "error"],
          ].map(([label, id]) => (
            <div key={id}>
              <i style={{ background: "var(--k-" + id + ")" }} />
              <span>{label}</span>
            </div>
          ))}
        </div>
      </Part>
    </>
  );
}
export default function Guide({ cards, loadError, section }) {
  const [tab, setTab] = useState(isChapter(section) ? section : null),
    [modal, setModal] = useState(""),
    [inspected, setInspected] = useState("");
  const tabs = useRef(null);
  useLayoutEffect(() => {
    const pick = () => {
      const id = location.hash.slice(1);
      const query = new URLSearchParams(location.search).get("section");
      setTab(isChapter(id) ? id : isChapter(query) ? query : "actions");
    };
    pick();
    window.addEventListener("hashchange", pick);
    return () => window.removeEventListener("hashchange", pick);
  }, []);
  const activate = (id) => {
    setTab(id);
    const url = new URL(location.href);
    url.searchParams.set("section", id);
    url.hash = id;
    history.replaceState(history.state, "", url);
  };
  const inspect = (text) => {
    setInspected(text);
    setModal("inspect");
  };
  return (
    <article className="design-page">
      <header className="page-heading">
        <h1 className="page-title">Дизайн-система</h1>
      </header>
      <div className="guide-layout">
        <nav className="guide-tabs menu" aria-label="Справочник компонентов">
          <div role="tablist" aria-label="Компоненты" ref={tabs}>
            {chapters.map(([id, text], i) => (
              <button
                type="button"
                role="tab"
                id={"tab-" + id}
                aria-controls={"panel-" + id}
                aria-selected={tab === id}
                tabIndex={tab === id ? 0 : -1}
                key={id}
                onClick={() => activate(id)}
                onKeyDown={(e) => {
                  const n = chapters.length,
                    next = {
                      ArrowLeft: (i + n - 1) % n,
                      ArrowUp: (i + n - 1) % n,
                      ArrowDown: (i + 1) % n,
                      ArrowRight: (i + 1) % n,
                      Home: 0,
                      End: n - 1,
                    }[e.key];
                  if (next === undefined) return;
                  e.preventDefault();
                  activate(chapters[next][0]);
                  tabs.current.children[next].focus();
                }}
              >
                {text}
              </button>
            ))}
          </div>
        </nav>
        {!tab && (
          <p className="guide-loading" role="status">
            Открываем справочник…
          </p>
        )}
        {chapters.map(([id]) => (
          <div
            role="tabpanel"
            key={id}
            hidden={tab !== id}
            id={"panel-" + id}
            aria-labelledby={"tab-" + id}
            tabIndex={0}
          >
            {tab === id &&
              (id === "actions" ? (
                <Actions choose={setModal} />
              ) : id === "forms" ? (
                <Fields />
              ) : id === "cards" ? (
                <GuideCards cards={cards} loadError={loadError} onInspect={inspect} />
              ) : id === "scanner" ? (
                <>
                  <ScanGuide />
                  <Part title="Результаты замера">
                    <p className="example-note">Пример на вымышленных наблюдениях.</p>
                    <MeasureResults heading="h3" rows={sampleMeasurements} />
                  </Part>
                  <Part title="Сводка сеанса">
                    <p className="example-note">Пример завершённого сеанса с ручным выбором.</p>
                    <div className="scan-journal">
                      <ScanJournalSummary summary={sampleScanSummary} />
                      <ScanDiagnostic
                        diagnostic={{
                          observed_language: "zh-Hans",
                          language_confidence: 0.94,
                          visual_similarity: 0.86,
                          corner_number: "11/151",
                          corner_votes: 14,
                          general_number: "41/151",
                          general_votes: 9,
                        }}
                      />
                    </div>
                  </Part>
                </>
              ) : id === "binder" ? (
                <Part title="Редактор и предпросмотр альбома">
                  <p className="example-note">
                    Настройки этого альбома действуют только в примере.
                  </p>
                  <AlbumExample />
                </Part>
              ) : id === "states" ? (
                <States choose={setModal} />
              ) : (
                <Brand />
              ))}
          </div>
        ))}
      </div>
      {modal && (
        <Dialog
          title={
            modal === "picker"
              ? "Выбор из каталога"
              : modal === "confirm"
                ? "Убрать альбом?"
                : inspected
          }
          wide={modal === "picker"}
          initialFocus={modal === "picker" ? "input" : undefined}
          onClose={() => setModal("")}
          footer={
            modal === "confirm" ? (
              <>
                <Button onClick={() => setModal("")}>Отмена</Button>
                <Button variant="danger" onClick={() => setModal("")}>
                  Убрать
                </Button>
              </>
            ) : null
          }
        >
          {modal === "picker" ? (
            <CardPicker initial="Pikachu" onPick={(c) => inspect(c.name + " · " + c.number)} />
          ) : modal === "confirm" ? (
            <p>В этом примере можно закрыть окно любой из кнопок.</p>
          ) : (
            <p>Образец в дизайн-системе.</p>
          )}
        </Dialog>
      )}
    </article>
  );
}
