"use client";
import { Button } from "@/components/ui";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { CardPicker, CardThumb, CardDescription } from "@/components/CardPicker.jsx";
import "./printing.css";
import {
  CardArt,
  CheckField,
  DeskDialog,
  SelectField,
  dexApi,
  dexNumber,
  numberFormat,
  statusLabels,
} from "../../lib/dex/client.jsx";
import { categories, DexRules } from "@/components/pokedex/DexRules";
import { matchesQuery } from "@/lib/dex/search.mjs";
import { formPlacement } from "@/lib/dex/form-placement.mjs";
import { DexFilters, DexTile } from "@/components/pokedex/DexVisuals.jsx";

const types = {
  normal: "Обычный",
  fire: "Огонь",
  water: "Вода",
  electric: "Электричество",
  grass: "Трава",
  ice: "Лёд",
  fighting: "Боевой",
  poison: "Яд",
  ground: "Земля",
  flying: "Полёт",
  psychic: "Психический",
  bug: "Насекомое",
  rock: "Камень",
  ghost: "Призрак",
  dragon: "Дракон",
  dark: "Тёмный",
  steel: "Сталь",
  fairy: "Фея",
};
const times = { day: "днём", night: "ночью", dusk: "в сумерках" };
const pageSize = 24;
const placementLabels = {
  included: "Включена",
  species: "Общая цель вида",
  reserved: "Место без подтверждённой карты",
  waiting_for_card: "Вне раскладки",
  excluded: "Вне раскладки",
};
function PrintingSearch({ target, onPick, onBack, busy }) {
  const [inventory, setInventory] = useState(false);
  const owned = target.owned_prints || [];
  const ownedIds = new Set(owned.map((card) => card.printing_id));
  const options = {
    selected: target.preferred_print_id,
    disabled: busy,
    onPick: (card) => onPick(card.printing_id),
  };
  return (
    <div className="card-desk-panel-body dex-printing-picker">
      {!!owned.length && (
        <div className="buttons" role="group" aria-label="Источник карты">
          <Button aria-pressed={!inventory} onClick={() => setInventory(false)}>
            Весь каталог
          </Button>
          <Button aria-pressed={inventory} onClick={() => setInventory(true)}>
            Из коллекции
          </Button>
        </div>
      )}
      {inventory ? (
        <CardPicker choices={owned} {...options} />
      ) : (
        <CardPicker
          target={target.id}
          label="Имя, номер или выпуск"
          autoFocus
          detailFor={(card) => (ownedIds.has(card.printing_id) ? "В коллекции" : null)}
          {...options}
        />
      )}
      <div className="buttons">
        <Button onClick={onBack}>Назад к виду</Button>
      </div>
    </div>
  );
}

function PreferredPrinting({ printingId, owned }) {
  const [lookup, setLookup] = useState(null);
  useEffect(() => {
    if (!printingId || owned) return;
    const controller = new AbortController();
    const params = new URLSearchParams({ q: printingId, limit: "1" });
    dexApi("/api/catalog?" + params, undefined, controller.signal)
      .then(([card]) => {
        if (!controller.signal.aborted && card?.printing_id === printingId) setLookup(card);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [printingId, owned]);
  const card = owned || (lookup?.printing_id === printingId ? lookup : null);
  if (!printingId) return null;
  return (
    <div className="dex-preferred-print">
      <CardThumb card={card || { printing_id: printingId }} />
      {card ? (
        <CardDescription card={card} detail="Выбрана для альбома" />
      ) : (
        <small>Выбрана для альбома</small>
      )}
    </div>
  );
}

function TargetChoices({ target, save, busy, showPrintings }) {
  const picked = target.preferred_print_id;
  const preferred = target.preferred_print;
  const targetName = [target.name, target.form].filter(Boolean).join(" · ");
  return (
    <div className="card-desk-target">
      <CardArt target={target} />
      <div>
        <strong>{statusLabels[target.status]}</strong>
        <p className="card-desk-muted">
          Вариантов в каталоге · {numberFormat.format(target.card_count)}
        </p>
        {target.known_card && (
          <CheckField
            title="Добавить в избранное"
            checked={target.favorite}
            disabled={busy}
            onChange={(value) =>
              save((draft) => {
                const ids = new Set(draft.favorite_ids);
                if (value) ids.add(target.id);
                else ids.delete(target.id);
                draft.favorite_ids = [...ids];
              })
            }
          />
        )}
        {picked && <PreferredPrinting printingId={picked} owned={preferred} />}
        {target.known_card && (
          <div className="buttons dex-printing-actions">
            <Button
              disabled={busy}
              aria-label={`Выбрать карту для альбома: ${targetName}`}
              onClick={() => showPrintings(target.id)}
            >
              Выбрать карту для альбома
            </Button>
            {picked && (
              <Button
                disabled={busy}
                onClick={() =>
                  save((draft) => {
                    delete draft.preferred_prints[target.id];
                  })
                }
              >
                Выбирать автоматически
              </Button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function SpeciesProfile({ dex, species, targets, byId, save, busy, showPrintings }) {
  const settings = dex.settings;
  const id = species.species_id;
  const parent = byId.get(species.parent);
  const children = dex.species.filter((item) => item.parent === id);
  const groups = dex.thematic_groups.filter((group) => group.species_ids.includes(id));
  const byTarget = new Map(targets.map((target) => [target.id, target]));
  const base = byTarget.get(species.target_id);
  const included = !settings.excluded_species.includes(id);
  const targetProps = { save, busy, showPrintings };
  return (
    <div className="card-desk-profile">
      <p className="card-desk-muted">
        № {dexNumber(species)}
        {species.generation ? ` · Поколение ${species.generation}` : ""}
        {species.types?.length
          ? " · " + species.types.map((type) => types[type] || type).join(" · ")
          : ""}
      </p>
      <CheckField
        title="Включать этот вид в покедекс"
        disabled={busy}
        checked={included}
        onChange={(value) =>
          save((draft) => {
            const ids = new Set(draft.excluded_species);
            if (value) ids.delete(id);
            else ids.add(id);
            draft.excluded_species = [...ids];
          })
        }
      />
      {(parent || children.length > 0) && (
        <p>
          {[
            parent && `Из ${parent.name}`,
            children.length > 0 && `Эволюции · ${children.map((item) => item.name).join(", ")}`,
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
      )}
      {groups.length > 0 && <p>Темы · {groups.map((group) => group.name).join(", ")}</p>}
      {base && <TargetChoices target={base} {...targetProps} />}
      {species.forms.length > 0 && (
        <>
          <h3 className="title is-6">Формы</h3>
          <ul className="card-desk-list">
            {species.forms.map((form) => {
              const target = byTarget.get(form.target_id);
              const override = settings.form_overrides[id]?.[form.id];
              const reserved = settings.reserved_form_ids.includes(form.target_id);
              const mayReserve =
                included &&
                settings.known_cards_only &&
                !form.known_card &&
                (override === true || reserved);
              const placement = formPlacement(form, {
                target,
                generalTarget: base,
                knownOnly: settings.known_cards_only,
                included,
                override,
              });
              const evo = (species.evolutions || [])
                .filter((edge) => edge.form_id === form.id)
                .map((edge) => {
                  const ancestor = byId.get(edge.parent);
                  const shape = ancestor?.forms.find((item) => item.id === edge.parent_form_id);
                  return [
                    ancestor?.name,
                    shape?.category === "base" ? null : shape?.name,
                    edge.minimum_level && `уровень ${edge.minimum_level}`,
                    times[edge.time_of_day],
                  ]
                    .filter(Boolean)
                    .join(" · ");
                })
                .filter(Boolean);
              return (
                <li key={form.id}>
                  <div className="card-desk-form-title">
                    <strong>{form.name}</strong>
                    <span className="card-desk-muted">
                      {categories[form.category] || form.category} · {placementLabels[placement]}
                    </span>
                  </div>
                  {evo.map((label, index) => (
                    <p className="card-desk-muted" key={index}>
                      {label}
                    </p>
                  ))}
                  {species.forms.length > 1 && (
                    <SelectField
                      title={`Цель для формы ${form.name}`}
                      value={override == null ? "auto" : override ? "yes" : "no"}
                      disabled={busy}
                      onChange={(value) =>
                        save((draft) => {
                          const overrides = (draft.form_overrides[id] ||= {});
                          if (value === "auto") delete overrides[form.id];
                          else overrides[form.id] = value === "yes";
                          if (!Object.keys(overrides).length) delete draft.form_overrides[id];
                          if (value !== "yes")
                            draft.reserved_form_ids = draft.reserved_form_ids.filter(
                              (targetId) => targetId !== form.target_id,
                            );
                        })
                      }
                    >
                      <option value="auto">По правилам коллекции</option>
                      <option value="yes">Включить</option>
                      <option value="no">Выключить</option>
                    </SelectField>
                  )}
                  {mayReserve && (
                    <CheckField
                      title={`Оставить место для ${form.name} без подтверждённой карты`}
                      checked={reserved}
                      disabled={busy}
                      onChange={(value) =>
                        save((draft) => {
                          const ids = new Set(draft.reserved_form_ids);
                          if (value) ids.add(form.target_id);
                          else ids.delete(form.target_id);
                          draft.reserved_form_ids = [...ids];
                        })
                      }
                    />
                  )}
                  {target ? (
                    <TargetChoices target={target} {...targetProps} />
                  ) : (
                    <p className="card-desk-muted">
                      {form.known_card
                        ? `Подтверждённых вариантов · ${numberFormat.format(form.card_count)}`
                        : placement === "waiting_for_card"
                          ? "Правило подтверждённых карт скрывает эту цель. Можно оставить для неё отдельное место."
                          : "Карта формы не подтверждена"}
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
    </div>
  );
}

export default function PokedexPage() {
  const [dex, setDex] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [reload, retry] = useState(0);
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("");
  const [page, setPage] = useState(0);
  const firstTile = useRef(null);
  const focusNewPage = useRef(false);
  const [speciesId, setSpeciesId] = useState(null);
  const [printingTarget, setPrintingTarget] = useState(null);
  useEffect(() => {
    const controller = new AbortController();
    dexApi("/api/pokedex", undefined, controller.signal)
      .then(setDex)
      .catch((error) => {
        if (!controller.signal.aborted) setError(error.message);
      });
    return () => controller.abort();
  }, [reload]);
  async function save(change) {
    if (busy) return false;
    const draft = structuredClone(dex.settings);
    change(draft);
    setBusy(true);
    setError("");
    try {
      setDex(await dexApi("/api/pokedex", { settings: draft }));
      if (draft.display_order !== dex.settings.display_order) setPage(0);
      return true;
    } catch (error) {
      setError(error.message);
      return false;
    } finally {
      setBusy(false);
    }
  }
  const byId = new Map(dex?.species.map((species) => [species.species_id, species]));
  const targets = new Map();
  for (const target of dex?.targets || []) {
    if (!targets.has(target.species_id)) targets.set(target.species_id, []);
    targets.get(target.species_id).push(target);
  }
  const collected = dex?.targets.filter((target) => target.collected).length ?? 0;
  const wanted = dex?.targets.filter((target) => target.status === "wanted").length ?? 0;
  const unconfirmed =
    dex?.targets.filter((target) => ["unconfirmed", "catalog_unavailable"].includes(target.status))
      .length ?? 0;
  const eligible =
    dex?.species.filter(
      (species) =>
        matchesQuery(species, query.trim().toLocaleLowerCase()) &&
        (!status || targets.get(species.species_id)?.some((target) => target.status === status)),
    ) ?? [];
  const last = Math.max(0, Math.ceil(eligible.length / pageSize) - 1);
  const position = Math.min(page, last);
  const shown = eligible.slice(pageSize * position, pageSize * (position + 1));
  const species = byId.get(speciesId);
  const active = targets.get(speciesId) || [];
  const searchTarget = active.find((target) => target.id === printingTarget);
  function turnPage(nextPage) {
    focusNewPage.current = true;
    setPage(nextPage);
  }
  useLayoutEffect(() => {
    if (!focusNewPage.current) return;
    focusNewPage.current = false;
    firstTile.current?.focus({ preventScroll: true });
    firstTile.current?.scrollIntoView({ block: "start" });
  }, [position]);
  return (
    <section className="card-desk">
      <header className="card-desk-heading">
        <h1 className="page-title">Покедекс</h1>
        <p>Отмечай собранные виды и формы по картам из коллекции.</p>
      </header>
      {!species && error && (
        <p role="alert" className="has-text-danger">
          {error}
        </p>
      )}
      {!dex ? (
        error ? (
          <Button
            onClick={() => {
              setError("");
              retry(reload + 1);
            }}
          >
            Повторить
          </Button>
        ) : (
          <p role="status">Открываем покедекс…</p>
        )
      ) : !dex.ready ? (
        <p>Покедекс ещё не подготовлен. Подготовь данные на компьютере.</p>
      ) : (
        <>
          {!dex.catalog_mapped && (
            <p className="card-desk-muted">
              Каталог карт пока недоступен. Статусы форм появятся после подготовки данных.
            </p>
          )}
          <section className="card-desk-progress" aria-label="Прогресс Покедекса">
            <div className="card-desk-progress-total">
              <span>Собрано целей</span>
              <strong>
                {numberFormat.format(collected)}{" "}
                <small>из {numberFormat.format(dex.targets.length)}</small>
              </strong>
              <progress
                className="card-desk-progress-bar"
                value={collected}
                max={Math.max(1, dex.targets.length)}
                aria-label="Собрано целей"
              />
            </div>
            <dl className="card-desk-progress-stats">
              <div>
                <dt>Видов</dt>
                <dd>{numberFormat.format(dex.species.length)}</dd>
              </div>
              <div>
                <dt>В поиске</dt>
                <dd>{numberFormat.format(wanted)}</dd>
              </div>
              <div>
                <dt>Без подтверждённой карты</dt>
                <dd>{numberFormat.format(unconfirmed)}</dd>
              </div>
            </dl>
          </section>
          <DexRules dex={dex} byId={byId} save={save} busy={busy} />
          <DexFilters
            query={query}
            setQuery={(value) => {
              setQuery(value);
              setPage(0);
            }}
            status={status}
            setStatus={(value) => {
              setStatus(value);
              setPage(0);
            }}
          />
          {shown.length ? (
            <div className="card-desk-grid">
              {shown.map((species, index) => (
                <DexTile
                  key={species.species_id}
                  ref={index === 0 ? firstTile : null}
                  species={species}
                  targets={targets.get(species.species_id)}
                  onOpen={() => setSpeciesId(species.species_id)}
                />
              ))}
            </div>
          ) : (
            <p role="status">Виды не найдены.</p>
          )}
          {last > 0 && (
            <nav className="card-desk-pagination" aria-label="Страницы списка">
              <Button compact disabled={!position} onClick={() => turnPage(position - 1)}>
                Назад
              </Button>
              <span aria-live="polite">
                {position + 1} из {last + 1}
              </span>
              <Button compact disabled={position === last} onClick={() => turnPage(position + 1)}>
                Дальше
              </Button>
            </nav>
          )}
        </>
      )}
      {species && (
        <DeskDialog
          title={searchTarget ? "Карта для альбома" : species.name}
          onClose={() => {
            setSpeciesId(null);
            setPrintingTarget(null);
          }}
        >
          {error && (
            <p role="alert" className="has-text-danger">
              {error}
            </p>
          )}
          {searchTarget ? (
            <PrintingSearch
              key={searchTarget.id}
              target={searchTarget}
              onBack={() => setPrintingTarget(null)}
              busy={busy}
              onPick={async (id) => {
                if (
                  await save((draft) => {
                    draft.preferred_prints[searchTarget.id] = id;
                  })
                )
                  setPrintingTarget(null);
              }}
            />
          ) : (
            <SpeciesProfile
              dex={dex}
              species={species}
              targets={active}
              byId={byId}
              save={save}
              busy={busy}
              showPrintings={setPrintingTarget}
            />
          )}
        </DeskDialog>
      )}
    </section>
  );
}
