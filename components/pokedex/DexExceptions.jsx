"use client";

import { useState } from "react";
import { Button, Dialog, Notice } from "@/components/ui";
import { CheckField, SelectField, dexNumber } from "@/lib/dex/client.jsx";
import { matchesQuery } from "@/lib/dex/search.mjs";
import { dexFormName } from "./DexVisuals.jsx";

function SpeciesException({ species, settings, save, busy, onBack, onSaved }) {
  const id = species.species_id;
  const wasIncluded = !settings.excluded_species.includes(id);
  const savedForms = settings.form_overrides[id] || {};
  const [included, setIncluded] = useState(wasIncluded);
  const [overrides, setOverrides] = useState(savedForms);
  const [error, setError] = useState(false);
  const forms = species.forms.filter((form) => form.known_card);
  const changed = forms.some(({ id: formId }) => overrides[formId] !== savedForms[formId]);
  const dirty = changed || included !== wasIncluded;

  async function submit(event) {
    event.preventDefault();
    if (!dirty || busy) return;
    const saved = await save(
      (draft) => {
        if (included !== wasIncluded) {
          const excluded = new Set(draft.excluded_species);
          if (included) excluded.delete(id);
          else excluded.add(id);
          draft.excluded_species = [...excluded];
        }
        if (changed) {
          if (Object.keys(overrides).length) draft.form_overrides[id] = overrides;
          else delete draft.form_overrides[id];
        }
      },
      ["excluded_species", "form_overrides"],
    );
    if (saved) onSaved(species.name);
    else setError(true);
  }

  return (
    <form
      className="card-desk-theme dex-exceptions"
      onSubmit={submit}
      aria-busy={busy || undefined}
    >
      <CheckField
        title="Показывать этот вид"
        checked={included}
        disabled={busy}
        onChange={setIncluded}
      />
      {included && (
        <div className="dex-exceptions-forms">
          {forms
            .filter((form) => forms.length > 1 || form.category !== "base")
            .map((form) => {
              const value = overrides[form.id];
              return (
                <SelectField
                  key={form.id}
                  title={
                    dexFormName({
                      name: species.name,
                      form: form.name,
                      form_id: form.id,
                      form_category: form.category,
                    }) || form.name
                  }
                  value={value == null ? "auto" : value ? "show" : "hide"}
                  disabled={busy}
                  onChange={(next) =>
                    setOverrides((current) => {
                      const choices = { ...current };
                      if (next === "auto") delete choices[form.id];
                      else choices[form.id] = next === "show";
                      return choices;
                    })
                  }
                >
                  <option value="auto">По общим правилам</option>
                  <option value="show">Отдельная плитка</option>
                  <option value="hide">Без отдельной плитки</option>
                </SelectField>
              );
            })}
        </div>
      )}
      <div className="buttons">
        <Button type="submit" variant="primary" disabled={!dirty || busy}>
          Сохранить исключение
        </Button>
        <Button onClick={onBack} disabled={busy}>
          К поиску
        </Button>
      </div>
      {error && <Notice tone="error">Не удалось сохранить исключение. Попробуй ещё раз.</Notice>}
    </form>
  );
}

export function DexExceptions({ dex, byId, save, busy, onClose, onSaved }) {
  const [query, setQuery] = useState("");
  const [id, setId] = useState(null);
  const term = query.trim().toLocaleLowerCase();
  const species = byId.get(id);
  const choices = Array.from(byId.values())
    .filter(
      (item) =>
        item.known_card &&
        (term
          ? matchesQuery(item, term)
          : dex.settings.excluded_species.includes(item.species_id) ||
            Object.hasOwn(dex.settings.form_overrides, item.species_id)),
    )
    .slice(0, 12);
  return (
    <Dialog
      title={species ? species.name : "Исключения для покемона"}
      description={species ? "№ " + dexNumber(species) : undefined}
      initialFocus={!species ? "input" : undefined}
      onClose={onClose}
    >
      {species ? (
        <SpeciesException
          key={species.species_id}
          species={species}
          settings={dex.settings}
          save={save}
          busy={busy}
          onBack={() => setId(null)}
          onSaved={onSaved}
        />
      ) : (
        <div className="dex-exceptions">
          <label className="card-desk-field">
            <span>Найти покемона</span>
            <input
              type="search"
              className="input"
              placeholder="Имя или номер"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.nativeEvent.isComposing && choices.length === 1)
                  setId(choices[0].species_id);
              }}
            />
          </label>
          {choices.length > 0 && (
            <ul
              className="theme-choices"
              aria-label={term ? "Результаты поиска" : "Настроенные виды"}
            >
              {choices.map((item) => (
                <li key={item.species_id}>
                  <Button onClick={() => setId(item.species_id)}>
                    {item.name} <span className="theme-number">№ {dexNumber(item)}</span>
                  </Button>
                </li>
              ))}
            </ul>
          )}
          {term && choices.length === 0 && <p role="status">Ничего не найдено.</p>}
        </div>
      )}
    </Dialog>
  );
}
