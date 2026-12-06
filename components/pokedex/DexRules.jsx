"use client";

import { useId, useRef, useState } from "react";
import { CircleHelp, ListTree, Plus, SlidersHorizontal, Tags } from "lucide-react";
import { CheckField } from "@/lib/dex/client";
import { Button, Dialog, IconButton } from "@/components/ui";
import { ThemeEditor } from "./ThemeEditor";
import "./dex-rules.css";

export const categories = {
  base: "Основная форма",
  regional: "Региональные формы",
  alternate: "Другие формы одного вида",
  cosmetic: "Узоры и окрасы",
  costume: "Костюмы",
  mega: "Мегаэволюции",
  primal: "Первобытные формы",
  gigantamax: "Гигантамакс",
  battle: "Особые версии из игр",
};

const examples = {
  regional: {
    description:
      "Версии одного вида из разных регионов, например Раттата из Канто и Алолы. У обеих один номер Покедекса.",
    links: [["Раттата · № 0019", "https://www.pokemon.com/us/pokedex/0019"]],
  },
  alternate: {
    description:
      "Разные облики с одним номером Покедекса. У Lycanroc есть дневная, ночная и сумеречная формы.",
    links: [["Lycanroc · № 0745", "https://www.pokemon.com/us/pokedex/0745"]],
  },
  cosmetic: {
    description:
      "Разные цвета или рисунки одного вида. Например, у Vivillon есть луговой, морской и другие узоры на крыльях.",
    links: [["Узоры Vivillon", "https://legends.pokemon.com/en-au/news/vivillon-challenge"]],
  },
  costume: {
    description:
      "Облики в разных костюмах, например Pikachu в кепке. У них тот же номер Покедекса, что у обычного Pikachu.",
    links: [["Pikachu в кепках", "https://swordshield.pokemon.com/en-au/expansionpass/"]],
  },
  mega: {
    description:
      "Облики после мегаэволюции. Например, у Charizard есть Mega Charizard X и Mega Charizard Y с тем же номером вида.",
    links: [["Мегаэволюции Charizard", "https://mega.pokemon.com/en-us/"]],
  },
  primal: {
    description:
      "Primal Kyogre и Primal Groudon появляются после Первобытного Возвращения. У каждой формы тот же номер, что у её обычного облика.",
    links: [
      ["Kyogre · № 0382", "https://www.pokemon.com/us/pokedex/0382"],
      ["Groudon · № 0383", "https://www.pokemon.com/us/pokedex/0383"],
    ],
  },
  gigantamax: {
    description:
      "Особые гигантские облики из игр. Например, Gigantamax Butterfree — форма Butterfree с тем же номером вида.",
    links: [
      [
        "Gigantamax Butterfree",
        "https://swordshield.pokemon.com/en-us/pokemon-galar-region/gigantamax-butterfree/",
      ],
    ],
  },
  battle: {
    description:
      "Версии, которые отличаются способностью или игровым условием. Например, Rockruff со способностью Own Tempo эволюционирует в сумеречного Lycanroc.",
    links: [["Rockruff · № 0744", "https://www.pokemon.com/us/pokedex/0744"]],
  },
};

const profileText = {
  species: ["По одной карте на вид", "Подходит любая форма этого вида."],
  visual: [
    "Виды и заметные формы",
    "Региональные и другие облики, мегаэволюции, первобытные и гигантамакс.",
  ],
  all: ["Виды и все формы", "Включая узоры, окрасы, костюмы и особые версии из игр."],
};

const orderOptions = { dex: "По номеру Покедекса", family: "По эволюционным линиям" };

const paradoxExample = {
  title: "Парадоксальные покемоны",
  description:
    "Покемоны прошлого и будущего — самостоятельные виды с собственными номерами. Например, похожие друг на друга Donphan № 0232, Great Tusk № 0984 и Iron Treads № 0990. Их можно поставить рядом через тематическую группу.",
  links: [
    ["Donphan · № 0232", "https://www.pokemon.com/us/pokedex/0232"],
    ["Great Tusk · № 0984", "https://www.pokemon.com/us/pokedex/0984"],
    ["Iron Treads · № 0990", "https://www.pokemon.com/us/pokedex/0990"],
  ],
};

function ruleValues(settings) {
  return {
    form_mode: settings.form_mode,
    form_categories: settings.form_categories,
    known_cards_only: settings.known_cards_only,
    display_order: settings.display_order === "dex" ? "dex" : "family",
    thematic_enabled: settings.thematic_enabled ?? settings.display_order === "thematic",
  };
}

function equalCategories(a, b) {
  return a.length === b.length && a.every((category) => b.includes(category));
}

export function DexRules({ dex, byId, save, busy, onDirtyChange }) {
  const title = useId();
  const themesTitle = useId();
  const profileName = useId();
  const orderName = useId();
  const [edits, setEdits] = useState({});
  const [help, setHelp] = useState(null);
  const [group, editGroup] = useState(null);
  const [notice, setNotice] = useState("");
  const [themeNotice, setThemeNotice] = useState("");
  const addGroup = useRef(null);
  const saved = ruleValues(dex.settings);
  const draft = { ...saved, ...edits };
  const changeKeys = (values) =>
    Object.keys(saved).filter((key) =>
      key === "form_categories"
        ? !equalCategories(saved[key], values[key])
        : saved[key] !== values[key],
    );
  const dirtyKeys = changeKeys(draft);
  const dirty = dirtyKeys.length > 0;
  const selected = dex.form_profiles.find(
    (profile) =>
      profile.form_mode === draft.form_mode &&
      (profile.form_mode === "species" ||
        equalCategories(profile.form_categories, draft.form_categories)),
  );
  function update(patch) {
    const next = { ...draft, ...patch };
    const keys = changeKeys(next);
    setEdits(Object.fromEntries(keys.map((key) => [key, next[key]])));
    setNotice("");
    onDirtyChange?.(keys.length > 0);
  }
  async function submit(event) {
    event.preventDefault();
    if (!dirty || busy) return;
    if (await save((settings) => Object.assign(settings, edits), dirtyKeys)) {
      setEdits({});
      setNotice("Правила сохранены.");
      onDirtyChange?.(false);
    }
  }
  function showCategory(id) {
    setHelp({ title: categories[id], ...examples[id] });
  }
  function chooseGroup(nextGroup) {
    setThemeNotice("");
    editGroup(nextGroup);
  }

  return (
    <section className="dex-rules" aria-labelledby={title}>
      <header className="dex-rules-heading">
        <h2 id={title}>
          <SlidersHorizontal size={19} aria-hidden /> Правила коллекции
        </h2>
        <p>Общие для Покедекса и новых раскладок альбома.</p>
      </header>
      <form className="dex-rules-form" onSubmit={submit} aria-busy={busy || undefined}>
        <div className="dex-rules-columns">
          <div className="dex-rules-block">
            <fieldset>
              <legend>Что собирать</legend>
              <div className="dex-rule-profiles">
                {dex.form_profiles.map((profile) => {
                  const [label, description] = profileText[profile.id];
                  return (
                    <label className="dex-rule-profile" key={profile.id}>
                      <input
                        type="radio"
                        name={profileName}
                        checked={selected?.id === profile.id}
                        disabled={busy}
                        onChange={() =>
                          update({
                            form_mode: profile.form_mode,
                            form_categories:
                              profile.form_mode === "species"
                                ? draft.form_categories
                                : [...profile.form_categories],
                          })
                        }
                      />
                      <span>
                        <strong>{label}</strong>
                        <small>{description}</small>
                      </span>
                    </label>
                  );
                })}
              </div>
            </fieldset>
            {draft.form_mode === "forms" && (
              <fieldset>
                <legend>Для каких форм нужно отдельное место</legend>
                <div className="dex-rule-categories">
                  {dex.form_categories.map((id) => (
                    <div className="dex-rule-category" key={id}>
                      <CheckField
                        title={categories[id] || id}
                        checked={draft.form_categories.includes(id)}
                        disabled={busy}
                        onChange={(checked) =>
                          update({
                            form_categories: checked
                              ? [...draft.form_categories, id]
                              : draft.form_categories.filter((item) => item !== id),
                          })
                        }
                      />
                      {examples[id] && (
                        <IconButton
                          className="dex-rule-help"
                          label={`Пример: ${categories[id]}`}
                          onClick={() => showCategory(id)}
                        >
                          <CircleHelp size={17} aria-hidden />
                        </IconButton>
                      )}
                    </div>
                  ))}
                </div>
              </fieldset>
            )}
          </div>
          <div className="dex-rules-block dex-rules-placement">
            <div className="dex-rules-block-title">
              <ListTree size={18} aria-hidden />
              <h3>Размещение</h3>
            </div>
            <fieldset>
              <legend>Порядок</legend>
              <div className="dex-rule-order">
                {Object.entries(orderOptions).map(([id, label]) => (
                  <label className="dex-rule-profile" key={id}>
                    <input
                      type="radio"
                      name={orderName}
                      checked={draft.display_order === id}
                      disabled={busy}
                      onChange={() => update({ display_order: id })}
                    />
                    <span>{label}</span>
                  </label>
                ))}
              </div>
              <p className="dex-rule-description">
                {draft.display_order === "dex"
                  ? "Номер задаёт исходный порядок. В альбоме цепочки с разрывом номеров могут остаться без карманов."
                  : "Семейства идут вместе, от первой стадии к последней."}
              </p>
            </fieldset>
            <div>
              <CheckField
                title="Ставить тематические группы рядом"
                checked={draft.thematic_enabled}
                disabled={busy}
                onChange={(thematic_enabled) => update({ thematic_enabled })}
              />
              <p className="dex-rule-description">
                Члены группы идут рядом при любом порядке. В альбоме крупная группа может занять
                несколько линий.
              </p>
            </div>
            <div>
              <CheckField
                title="Пропускать виды и формы без карт в каталоге"
                checked={draft.known_cards_only}
                disabled={busy}
                onChange={(known_cards_only) => update({ known_cards_only })}
              />
              <p className="dex-rule-description">
                Даже карта, которой ещё нет в твоей коллекции, даёт место в раскладке. Для формы без
                карты место можно оставить вручную в карточке вида.
              </p>
            </div>
          </div>
        </div>
        <div className="dex-rules-actions">
          <Button type="submit" variant={dirty ? "primary" : "secondary"} disabled={!dirty || busy}>
            Сохранить правила
          </Button>
          {dirty && (
            <Button disabled={busy} onClick={() => update(saved)}>
              Отменить изменения
            </Button>
          )}
          <p role="status">
            {busy && dirty
              ? "Сохраняем правила…"
              : dirty
                ? "Есть несохранённые изменения."
                : notice}
          </p>
        </div>
      </form>

      <section className="dex-rules-themes" aria-labelledby={themesTitle}>
        <header className="dex-rules-heading">
          <div>
            <h3 id={themesTitle}>
              <Tags size={18} aria-hidden /> Тематические группы
            </h3>
            <p>Собери рядом родственные по теме виды, даже если у них разные номера.</p>
          </div>
          <Button disabled={busy} onClick={() => chooseGroup({})} ref={addGroup}>
            <Plus size={17} aria-hidden /> Добавить группу
          </Button>
        </header>
        {dex.thematic_groups.length > 0 && (
          <ul className="dex-theme-list" aria-label="Сохранённые группы">
            {dex.thematic_groups.map((item) => (
              <li key={item.id}>
                <Button variant="secondary" disabled={busy} onClick={() => chooseGroup(item)}>
                  <span className="is-sr-only">Изменить группу </span>
                  <span>{item.name}</span>{" "}
                  <span className="dex-theme-count">{item.species_ids.length}</span>
                </Button>
              </li>
            ))}
          </ul>
        )}
        <Button
          className="dex-paradox-help"
          variant="quiet"
          onClick={() => setHelp(paradoxExample)}
        >
          <CircleHelp size={17} aria-hidden />
          Как сгруппировать парадоксальных покемонов
        </Button>
        <p className="dex-theme-status" role="status">
          {themeNotice}
        </p>
      </section>

      {help && (
        <Dialog title={help.title} onClose={() => setHelp(null)}>
          <div className="dex-rule-example">
            <p>{help.description}</p>
            <ul>
              {help.links.map(([text, url]) => (
                <li key={url}>
                  <a href={url} target="_blank" rel="noreferrer">
                    {text}
                  </a>
                </li>
              ))}
            </ul>
          </div>
        </Dialog>
      )}
      {group && (
        <Dialog
          title={group.id ? `Группа «${group.name}»` : "Новая тематическая группа"}
          onClose={() => editGroup(null)}
        >
          <ThemeEditor
            group={group.id ? group : undefined}
            byId={byId}
            disabled={busy}
            save={save}
            onSaved={(removed) => {
              editGroup(null);
              setThemeNotice(removed ? "Группа удалена." : "Группа сохранена.");
              if (removed) requestAnimationFrame(() => addGroup.current?.focus());
            }}
          />
        </Dialog>
      )}
    </section>
  );
}
