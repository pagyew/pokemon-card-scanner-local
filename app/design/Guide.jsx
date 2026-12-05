"use client";
import { useEffect, useRef, useState } from "react";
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
import { StackPicker } from "@/components/collection/StackPicker";
import { AlbumExample, RulesExample, examplePrintings } from "./WorkspaceExamples";
import { ScanGuide } from "@/components/scanner/ScanGuide";
import { ScanSettings } from "@/components/scanner/ScanSettings";
import { MeasureResults } from "@/components/scanner/MeasureResults";
import { ConnectedPhone } from "../connect/ConnectedPhone.jsx";
import { CardPicker, ComparePrintings } from "@/components/CardPicker";
import { CollectionTile, CollectionFilters } from "@/components/collection/CollectionVisuals";
import { DexFilters, DexTile } from "@/components/pokedex/DexVisuals";
import { BinderAlbumPage, BinderNumberField } from "@/components/binder/Binder";
import { SelectField, CheckField } from "@/lib/dex/client";
import { api } from "@/lib/client.mjs";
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
const comparisonExamples = [
  ["english/swsh-black-star-promos/swsh139", "Pikachu", 25],
  ["zh-hans/swsh-chinese-promos/109", "Pikachu", 25],
];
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
function GuideCards({ cards, choose, onInspect, loadError }) {
  const [selected, setSelected] = useState("");
  const sameArt = comparisonExamples.map(([id]) => cards.find((card) => card.printing_id === id));
  const first = cards[0];
  const target = first
    ? {
        ...first,
        name: first.speciesName,
        species_id: first.dex_number,
        known_card: true,
        collected: true,
      }
    : null;
  return (
    <>
      {sameArt.every(Boolean) && (
        <Part title="Одна иллюстрация, два выпуска">
          <div className="guide-print-comparison">
            <ComparePrintings
              original={sameArt[0]}
              other={sameArt[1]}
              alternatives={[sameArt[1]]}
              onPick={(card) => setSelected(card.printing_id)}
            />
            <p className="guide-feedback" role="status">
              {sameArt.some((c) => c.printing_id === selected) &&
                "Выбран выпуск " + sameArt.find((c) => c.printing_id === selected).number}
            </p>
          </div>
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
          <p role="status">{loadError || "Загружаем эталоны из локального каталога…"}</p>
        )}
      </Part>
      {first && (
        <Part title="Коллекция и покедекс">
          <div className="guide-tiles">
            <CollectionTile card={first} count={2} printing onOpen={() => onInspect(first.name)} />
            <DexTile
              species={{ name: first.speciesName, species_id: first.dex_number }}
              targets={[target]}
              onOpen={() => onInspect(first.speciesName)}
            />
          </div>
        </Part>
      )}
      {cards.length > 0 && (
        <Part title="Стопки иллюстраций">
          <details className="card-desk-panel">
            <summary>Выбор стопки</summary>
            <div className="card-desk-panel-body">
              <StackPicker
                copies={cards.map((c) => ({
                  card: c,
                  painting_id: c.painting_id || c.printing_id,
                }))}
                current={selected}
                onSave={setSelected}
              />
            </div>
          </details>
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
export default function Guide() {
  const [tab, setTab] = useState("actions"),
    [modal, setModal] = useState(""),
    [inspected, setInspected] = useState(""),
    [cards, setCards] = useState([]),
    [loadError, setLoadError] = useState("");
  const tabs = useRef(null);
  useEffect(() => {
    const pick = () => {
      const id = location.hash.slice(1);
      setTab(chapters.some(([key]) => key === id) ? id : "actions");
    };
    pick();
    window.addEventListener("hashchange", pick);
    return () => window.removeEventListener("hashchange", pick);
  }, []);
  useEffect(() => {
    if (tab !== "cards" || cards.length) return;
    const ctrl = new AbortController();
    Promise.all(
      [...examplePrintings, ...comparisonExamples].map(async ([id, name, no]) => {
        const rows = await api("/api/catalog?" + new URLSearchParams({ q: id, limit: "1" }), null, {
          signal: ctrl.signal,
        });
        const c = rows.find((x) => x.printing_id === id);
        return c && { ...c, speciesName: name, dex_number: no };
      }),
    )
      .then((rows) => {
        if (!ctrl.signal.aborted) {
          const found = rows.filter(Boolean);
          setCards(found);
          if (!found.length) setLoadError("Чтобы увидеть эталоны, подготовь локальный каталог.");
        }
      })
      .catch(() => {
        if (!ctrl.signal.aborted) setLoadError("Каталог недоступен. Проверь подготовку данных.");
      });
    return () => ctrl.abort();
  }, [tab, cards.length]);
  const activate = (id) => {
    setTab(id);
    history.replaceState(null, "", "#" + id);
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
                <GuideCards cards={cards} onInspect={inspect} loadError={loadError} />
              ) : id === "scanner" ? (
                <>
                  <ScanGuide />
                  <Part title="Результаты замера">
                    <p className="example-note">Пример на вымышленных наблюдениях.</p>
                    <MeasureResults heading="h3" rows={sampleMeasurements} />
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
