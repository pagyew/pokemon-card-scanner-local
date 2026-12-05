"use client";

import { useEffect, useState } from "react";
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
import { DexFilters, DexTile } from "@/components/pokedex/DexVisuals.jsx";

const categories = {
  base: "Основная форма",
  regional: "Региональные",
  alternate: "Альтернативные",
  cosmetic: "Узоры и окрасы",
  costume: "Костюмы",
  mega: "Мегаэволюции",
  primal: "Первобытные",
  gigantamax: "Гигантамакс",
  battle: "Боевые и игровые",
};
const profiles = {
  species: "Одна цель на вид",
  visual: "Заметные формы",
  all: "Все формы и окрасы",
};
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
const emptyGroup = { name: "", species_ids: [] };
const matchesQuery = (species, query) => {
  if (!query) return true;
  const digits = query.replace(/^#|^№\s*/u, "");
  if (/^\d+$/.test(digits))
    return (
      dexNumber(species).startsWith(digits.padStart(4, "0")) ||
      String(species.dex_number).startsWith(String(Number(digits)))
    );
  return [
    species.name,
    ...Object.values(species.names || {}),
    ...species.forms.map((form) => form.name),
  ].some((name) => typeof name === "string" && name.toLocaleLowerCase().includes(query));
};

function ThemeEditor({ group = emptyGroup, byId, disabled, save }) {
  const [name, setName] = useState(group.name);
  const [numbers, setNumbers] = useState(group.species_ids.join(", "));
  const [error, setError] = useState("");
  async function submit(event) {
    event.preventDefault();
    const ids = [
      ...new Set(
        numbers
          .trim()
          .split(/[\s,]+/u)
          .map(Number),
      ),
    ];
    if (!name.trim() || !ids.length || ids.some((id) => !byId.has(id))) {
      setError("Укажи название и существующие номера Покедекса через запятую.");
      return;
    }
    const next = { id: group.id || "theme-" + Date.now(), name: name.trim(), species_ids: ids };
    setError("");
    if (
      (await save((settings) => {
        settings.thematic_groups = group.id
          ? settings.thematic_groups.map((item) => (item.id === group.id ? next : item))
          : [...settings.thematic_groups, next];
      })) &&
      !group.id
    ) {
      setName("");
      setNumbers("");
    }
  }
  return (
    <form className="card-desk-theme" onSubmit={submit}>
      <label className="card-desk-field">
        <span>Название группы</span>
        <input
          className="input"
          required
          maxLength={120}
          value={name}
          onChange={(event) => setName(event.target.value)}
          disabled={disabled}
        />
      </label>
      <label className="card-desk-field">
        <span>Номера Покедекса</span>
        <input
          className="input"
          required
          placeholder="50, 51, 960, 961"
          value={numbers}
          onChange={(event) => setNumbers(event.target.value)}
          disabled={disabled}
        />
      </label>
      <div className="buttons">
        <button className="button is-small" disabled={disabled}>
          {group.id ? "Сохранить группу" : "Добавить группу"}
        </button>
        {group.id && (
          <button
            className="button is-small"
            type="button"
            disabled={disabled}
            aria-label={`Убрать группу ${group.name}`}
            onClick={() =>
              save((settings) => {
                settings.thematic_groups = settings.thematic_groups.filter(
                  (item) => item.id !== group.id,
                );
              })
            }
          >
            Убрать
          </button>
        )}
      </div>
      {error && (
        <p role="alert" className="has-text-danger">
          {error}
        </p>
      )}
    </form>
  );
}

function Rules({ dex, byId, save, busy }) {
  const settings = dex.settings;
  const selected = dex.form_profiles.find(
    (profile) =>
      profile.form_mode === settings.form_mode &&
      (profile.form_mode === "species" ||
        (profile.form_categories.length === settings.form_categories.length &&
          profile.form_categories.every((category) =>
            settings.form_categories.includes(category),
          ))),
  );
  return (
    <div className="card-desk-rules">
      <details className="card-desk-panel">
        <summary>Правила коллекции</summary>
        <div className="card-desk-panel-body">
          <fieldset>
            <legend>Профиль коллекции</legend>
            <div className="buttons">
              {dex.form_profiles.map((profile) => (
                <button
                  key={profile.id}
                  type="button"
                  aria-pressed={selected?.id === profile.id}
                  className={
                    "button is-small" + (selected?.id === profile.id ? " is-info is-light" : "")
                  }
                  disabled={busy}
                  onClick={() =>
                    save((draft) => {
                      draft.form_mode = profile.form_mode;
                      draft.form_categories = [...profile.form_categories];
                    })
                  }
                >
                  {profiles[profile.id]}
                </button>
              ))}
            </div>
          </fieldset>
          <SelectField
            title="Порядок в покедексе"
            value={settings.display_order}
            disabled={busy}
            onChange={(value) =>
              save((draft) => {
                draft.display_order = value;
              })
            }
          >
            <option value="dex">По номеру National Dex</option>
            <option value="family">По эволюционным линиям</option>
            <option value="thematic">По тематическим группам</option>
          </SelectField>
          <CheckField
            title="Только цели с подтверждёнными картами"
            checked={settings.known_cards_only}
            disabled={busy}
            onChange={(value) =>
              save((draft) => {
                draft.known_cards_only = value;
              })
            }
          />
          {settings.form_mode === "forms" && (
            <fieldset>
              <legend>Какие формы включать</legend>
              <div className="card-desk-checks">
                {dex.form_categories.map((id) => (
                  <CheckField
                    key={id}
                    title={categories[id] || id}
                    checked={settings.form_categories.includes(id)}
                    disabled={busy}
                    onChange={(checked) =>
                      save((draft) => {
                        draft.form_categories = checked
                          ? [...draft.form_categories, id]
                          : draft.form_categories.filter((item) => item !== id);
                      })
                    }
                  />
                ))}
              </div>
            </fieldset>
          )}
        </div>
      </details>
      <details className="card-desk-panel">
        <summary>Тематические группы</summary>
        <div className="card-desk-panel-body">
          {dex.thematic_groups.map((group) => (
            <ThemeEditor key={group.id} group={group} byId={byId} disabled={busy} save={save} />
          ))}
          <ThemeEditor byId={byId} disabled={busy} save={save} />
        </div>
      </details>
    </div>
  );
}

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
          <button
            type="button"
            className="button"
            aria-pressed={!inventory}
            onClick={() => setInventory(false)}
          >
            Весь каталог
          </button>
          <button
            type="button"
            className="button"
            aria-pressed={inventory}
            onClick={() => setInventory(true)}
          >
            Из коллекции
          </button>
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
        <button type="button" className="button" onClick={onBack}>
          Назад к виду
        </button>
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
            <button
              type="button"
              className="button"
              disabled={busy}
              aria-label={`Выбрать карту для альбома: ${targetName}`}
              onClick={() => showPrintings(target.id)}
            >
              Выбрать карту для альбома
            </button>
            {picked && (
              <button
                type="button"
                className="button"
                disabled={busy}
                onClick={() =>
                  save((draft) => {
                    delete draft.preferred_prints[target.id];
                  })
                }
              >
                Выбирать автоматически
              </button>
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
        checked={!settings.excluded_species.includes(id)}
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
                      {categories[form.category] || form.category} ·{" "}
                      {target ? "Включена" : "Вне раскладки"}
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
                        })
                      }
                    >
                      <option value="auto">По правилам коллекции</option>
                      <option value="yes">Включить</option>
                      <option value="no">Выключить</option>
                    </SelectField>
                  )}
                  {target ? (
                    <TargetChoices target={target} {...targetProps} />
                  ) : (
                    <p className="card-desk-muted">
                      {form.known_card
                        ? `Подтверждённых вариантов · ${numberFormat.format(form.card_count)}`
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
          <button
            className="button"
            onClick={() => {
              setError("");
              retry(reload + 1);
            }}
          >
            Повторить
          </button>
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
          <Rules dex={dex} byId={byId} save={save} busy={busy} />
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
              {shown.map((species) => (
                <DexTile
                  key={species.species_id}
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
              <button
                type="button"
                className="button is-small"
                disabled={!position}
                onClick={() => setPage(position - 1)}
              >
                Назад
              </button>
              <span aria-live="polite">
                {position + 1} из {last + 1}
              </span>
              <button
                type="button"
                className="button is-small"
                disabled={position === last}
                onClick={() => setPage(position + 1)}
              >
                Дальше
              </button>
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
