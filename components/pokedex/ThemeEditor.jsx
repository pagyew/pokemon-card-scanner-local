"use client";
import { useId, useRef, useState } from "react";
import { Plus, X } from "lucide-react";
import { Button, Notice } from "@/components/ui";
import { dexNumber } from "@/lib/dex/client";
import { matchesQuery } from "@/lib/dex/search.mjs";
import "./theme-editor.css";

const emptyGroup = { name: "", species_ids: [] };
export function ThemeEditor({ group = emptyGroup, byId, disabled, save }) {
  const [name, setName] = useState(group.name);
  const [members, setMembers] = useState(group.species_ids);
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const search = useRef(null),
    help = useId();
  const term = query.trim().toLocaleLowerCase();
  const choices = term
    ? Array.from(byId.values())
        .filter((s) => !members.includes(s.species_id) && matchesQuery(s, term))
        .slice(0, 8)
    : [];
  function requestedIds() {
    if (!term) return [];
    if (/^\d+(?:[\s,;]+\d+)*$/u.test(term)) {
      const ids = term.split(/[\s,;]+/u).map(Number);
      if (ids.every((id) => byId.has(id))) return ids;
    }
    const exact = choices.filter((s) =>
      [s.name, ...Object.values(s.names || {})].some((n) => n?.toLocaleLowerCase() === term),
    );
    return exact.length === 1 ? [exact[0].species_id] : null;
  }
  function select(ids) {
    if (!ids?.length) {
      setError("Выбери покемона из результатов или введи его номер.");
      return;
    }
    setMembers([...new Set([...members, ...ids])]);
    setQuery("");
    setError("");
    search.current?.focus();
  }
  async function submit(event) {
    event.preventDefault();
    const pending = requestedIds();
    if (!pending) {
      setError("Выбери покемона из результатов поиска.");
      search.current?.focus();
      return;
    }
    const ids = [...new Set([...members, ...pending])];
    if (!name.trim() || !ids.length || ids.some((id) => !byId.has(id))) {
      setError("Укажи название и добавь хотя бы одного покемона.");
      return;
    }
    const next = {
      id: group.id || "theme-" + crypto.randomUUID(),
      name: name.trim(),
      species_ids: ids,
    };
    const saved = await save((settings) => {
      settings.thematic_groups = group.id
        ? settings.thematic_groups.map((item) => (item.id === group.id ? next : item))
        : [...settings.thematic_groups, next];
    });
    if (saved) {
      setError("");
      setQuery("");
      setMembers(group.id ? ids : []);
      if (!group.id) setName("");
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
          onChange={(e) => setName(e.target.value)}
          disabled={disabled}
        />
      </label>
      {members.length > 0 && (
        <ul className="theme-members" aria-label="Покемоны в группе">
          {members.map((id) => {
            const species = byId.get(id);
            const text = species?.name || `№ ${id}`;
            return (
              <li key={id}>
                <Button
                  compact
                  variant="soft"
                  disabled={disabled}
                  aria-label={`Убрать ${text} из группы`}
                  onClick={() => {
                    setMembers(members.filter((m) => m !== id));
                    search.current?.focus();
                  }}
                >
                  {text}
                  <span className="theme-number">№ {dexNumber(species || { species_id: id })}</span>
                  <X size={14} aria-hidden="true" />
                </Button>
              </li>
            );
          })}
        </ul>
      )}
      <div className="field">
        <label className="card-desk-field">
          <span>Добавить покемона</span>
          <input
            type="search"
            className="input"
            ref={search}
            value={query}
            disabled={disabled}
            aria-describedby={help}
            placeholder="Имя или номер"
            onChange={(e) => {
              setQuery(e.target.value);
              setError("");
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing && term) {
                e.preventDefault();
                select(requestedIds() ?? (choices.length === 1 ? [choices[0].species_id] : null));
              }
            }}
          />
        </label>
        <p className="help" id={help}>
          Можно вставить несколько номеров через запятую.
        </p>
      </div>
      {choices.length > 0 && (
        <ul className="theme-choices" aria-label="Найденные покемоны">
          {choices.map((s) => (
            <li key={s.species_id}>
              <Button compact onClick={() => select([s.species_id])} disabled={disabled}>
                <Plus size={14} aria-hidden="true" />
                {s.name}
                <span className="theme-number">№ {dexNumber(s)}</span>
              </Button>
            </li>
          ))}
        </ul>
      )}
      {term && choices.length === 0 && (
        <p className="help" role="status">
          {requestedIds()?.length ? "Нажми Enter, чтобы добавить номера." : "Новых совпадений нет."}
        </p>
      )}
      <div className="buttons">
        <Button type="submit" variant="primary" disabled={disabled}>
          {group.id ? "Сохранить группу" : "Добавить группу"}
        </Button>
        {group.id && (
          <Button
            variant="danger"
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
            Убрать группу
          </Button>
        )}
      </div>
      {error && <Notice tone="error">{error}</Notice>}
    </form>
  );
}
