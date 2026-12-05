"use client";
import { CheckField, SelectField } from "@/lib/dex/client";
import { Button } from "@/components/ui";
import { ThemeEditor } from "./ThemeEditor";
export const categories = {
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
export function DexRules({ dex, byId, save, busy }) {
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
                <Button
                  key={profile.id}
                  compact
                  aria-pressed={selected?.id === profile.id}
                  variant={selected?.id === profile.id ? "soft" : "secondary"}
                  disabled={busy}
                  onClick={() =>
                    save((draft) => {
                      draft.form_mode = profile.form_mode;
                      draft.form_categories = [...profile.form_categories];
                    })
                  }
                >
                  {profiles[profile.id]}
                </Button>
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
            <details className="theme-group" key={group.id}>
              <summary>
                {group.name}
                <span>{group.species_ids.length}</span>
              </summary>
              <ThemeEditor group={group} byId={byId} disabled={busy} save={save} />
            </details>
          ))}
          <details className="theme-group">
            <summary>Новая группа</summary>
            <ThemeEditor byId={byId} disabled={busy} save={save} />
          </details>
        </div>
      </details>
    </div>
  );
}
