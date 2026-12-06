"use client";

import { useId, useRef, useState } from "react";
import { Plus } from "lucide-react";
import { CheckField } from "@/lib/dex/client";
import { Button, Dialog } from "@/components/ui";
import { DexExceptions } from "./DexExceptions";
import { ThemeEditor } from "./ThemeEditor";
import "./dex-rules.css";

const categories = {
  base: "Основная форма",
  regional: "Региональные формы",
  alternate: "Другие облики",
  cosmetic: "Узоры и окрасы",
  costume: "Костюмы",
  mega: "Мегаэволюции",
  primal: "Первобытные формы",
  gigantamax: "Гигантамакс",
  battle: "Боевые формы",
};

const profileText = {
  species: "По одной карте на вид",
  visual: "Виды и заметные формы",
  all: "Виды и все формы",
};

const orderOptions = { dex: "По номеру Покедекса", family: "По эволюционным линиям" };

function ruleValues(settings) {
  return {
    form_mode: settings.form_mode,
    form_categories: settings.form_categories,
    display_order: settings.display_order === "dex" ? "dex" : "family",
    thematic_enabled: settings.thematic_enabled ?? settings.display_order === "thematic",
  };
}

function equalCategories(a, b) {
  return a.length === b.length && a.every((category) => b.includes(category));
}

export function DexRules({ dex, byId, save, busy, id, returnTo }) {
  const title = useId();
  const themesTitle = useId();
  const profileName = useId();
  const orderName = useId();
  const [edits, setEdits] = useState({});
  const [group, editGroup] = useState(null);
  const [exceptionsOpen, setExceptionsOpen] = useState(false);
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
  }
  async function submit(event) {
    event.preventDefault();
    if (!dirty || busy) return;
    if (await save((settings) => Object.assign(settings, edits), dirtyKeys)) {
      setEdits({});
      setNotice("Правила сохранены.");
    }
  }
  function chooseGroup(nextGroup) {
    setThemeNotice("");
    editGroup(nextGroup);
  }

  return (
    <section className="dex-rules" aria-labelledby={title} id={id} tabIndex={id ? -1 : undefined}>
      <header className="dex-rules-heading">
        <h2 id={title}>Правила коллекции</h2>
        {returnTo && (
          <a className="dex-rules-jump" href={returnTo}>
            К сетке
          </a>
        )}
      </header>
      <form className="dex-rules-form" onSubmit={submit} aria-busy={busy || undefined}>
        <div className="dex-rules-columns">
          <div className="dex-rules-block">
            <fieldset>
              <legend>Что собирать</legend>
              <div className="dex-rule-profiles">
                {dex.form_profiles.map((profile) => (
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
                    <span>{profileText[profile.id]}</span>
                  </label>
                ))}
              </div>
            </fieldset>
            {draft.form_mode === "forms" && (
              <fieldset>
                <legend>Для каких форм нужно отдельное место</legend>
                <div className="dex-rule-categories">
                  {dex.form_categories.map((id) => (
                    <CheckField
                      key={id}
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
                  ))}
                </div>
              </fieldset>
            )}
          </div>
          <div className="dex-rules-block">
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
            </fieldset>
            <div className="dex-rule-checks">
              <CheckField
                title="Ставить тематические группы рядом"
                checked={draft.thematic_enabled}
                disabled={busy}
                onChange={(thematic_enabled) => update({ thematic_enabled })}
              />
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
          <Button disabled={busy} onClick={() => setExceptionsOpen(true)}>
            Исключения для покемона
          </Button>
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
          <h3 id={themesTitle}>Тематические группы</h3>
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
        <p className="dex-theme-status" role="status">
          {themeNotice}
        </p>
      </section>

      {exceptionsOpen && (
        <DexExceptions
          dex={dex}
          byId={byId}
          save={save}
          busy={busy}
          onClose={() => setExceptionsOpen(false)}
          onSaved={(name) => {
            setExceptionsOpen(false);
            setNotice(`Правила для ${name} сохранены.`);
          }}
        />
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
