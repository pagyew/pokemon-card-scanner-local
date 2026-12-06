"use client";
import { useId, useRef, useState } from "react";
import { Plus, X } from "lucide-react";
import { Button, Notice } from "@/components/ui";
import { dexNumber } from "@/lib/dex/client";
import { matchesQuery } from "@/lib/dex/search.mjs";
import "./theme-editor.css";

const emptyGroup = { name: "", species_ids: [] };
export function ThemeEditor({ group = emptyGroup, byId, disabled, save, onSaved }) {
  const [name, setName] = useState(group.name);
  const [members, setMembers] = useState(group.species_ids);
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const [confirmRemoval, setConfirmRemoval] = useState(false);
  const nameInput = useRef(null);
  const search = useRef(null);
  const removeTrigger = useRef(null);
  const cancelRemoval = useRef(null);
  const help = useId();
  const term = query.trim().toLocaleLowerCase();
  const dirty =
    name.trim() !== group.name ||
    members.length !== group.species_ids.length ||
    members.some((id) => !group.species_ids.includes(id)) ||
    Boolean(term);
  const choices = term
    ? Array.from(byId.values())
        .filter((s) => !members.includes(s.species_id) && matchesQuery(s, term))
        .slice(0, 8)
    : [];
  function findRequestedIds() {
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
  const requested = findRequestedIds();
  function select(ids) {
    if (!ids?.length) {
      setError("Выбери покемона из результатов или введи его номер.");
      return;
    }
    setMembers((current) => [...new Set([...current, ...ids])]);
    setQuery("");
    setError("");
    search.current?.focus();
  }
  async function submit(event) {
    event.preventDefault();
    if (!dirty || disabled || confirmRemoval) return;
    if (!requested) {
      setError("Выбери покемона из результатов поиска.");
      search.current?.focus();
      return;
    }
    const ids = [...new Set([...members, ...requested])];
    if (!name.trim() || !ids.length) {
      setError("Укажи название и добавь хотя бы одного покемона.");
      (!name.trim() ? nameInput : search).current?.focus();
      return;
    }
    const next = {
      id: group.id || "theme-" + crypto.randomUUID(),
      name: name.trim(),
      species_ids: ids,
    };
    const saved = await save(
      (settings) => {
        settings.thematic_groups = group.id
          ? settings.thematic_groups.map((item) => (item.id === group.id ? next : item))
          : [...settings.thematic_groups, next];
      },
      ["thematic_groups"],
    );
    if (saved) onSaved(false);
    else setError("Не удалось сохранить группу. Попробуй ещё раз.");
  }
  async function remove() {
    const saved = await save(
      (settings) => {
        settings.thematic_groups = settings.thematic_groups.filter((item) => item.id !== group.id);
      },
      ["thematic_groups"],
    );
    if (saved) onSaved(true);
    else setError("Не удалось удалить группу. Попробуй ещё раз.");
  }
  function changeRemovalConfirmation(value) {
    setError("");
    setConfirmRemoval(value);
    requestAnimationFrame(() => (value ? cancelRemoval : removeTrigger).current?.focus());
  }
  return (
    <form className="card-desk-theme" onSubmit={submit} aria-busy={disabled || undefined}>
      <label className="card-desk-field">
        <span>Название группы</span>
        <input
          className="input"
          ref={nameInput}
          required
          maxLength={120}
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            setError("");
          }}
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
                  onClick={() => {
                    setMembers(members.filter((m) => m !== id));
                    search.current?.focus();
                  }}
                >
                  <span className="is-sr-only">Убрать </span>
                  {text}{" "}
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
                select(requested ?? (choices.length === 1 ? [choices[0].species_id] : null));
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
      {term && requested?.length > 0 && choices.length === 0 && (
        <Button
          variant="secondary"
          className="theme-add-matches"
          onClick={() => select(requested)}
          disabled={disabled}
        >
          <Plus size={16} aria-hidden /> Добавить по запросу
        </Button>
      )}
      {term && choices.length === 0 && !requested?.length && (
        <p className="help" role="status">
          Новых совпадений нет.
        </p>
      )}
      {confirmRemoval ? (
        <div className="theme-removal">
          <p>Удалить группу «{group.name}» из правил коллекции?</p>
          <div className="buttons">
            <Button variant="danger" disabled={disabled} onClick={remove}>
              Удалить группу
            </Button>
            <Button
              ref={cancelRemoval}
              disabled={disabled}
              onClick={() => changeRemovalConfirmation(false)}
            >
              Отмена
            </Button>
          </div>
        </div>
      ) : (
        <div className="buttons">
          <Button type="submit" variant="primary" disabled={disabled || !dirty}>
            Сохранить группу
          </Button>
          {group.id && (
            <Button
              ref={removeTrigger}
              variant="danger"
              disabled={disabled}
              onClick={() => changeRemovalConfirmation(true)}
            >
              Удалить группу…
            </Button>
          )}
        </div>
      )}
      <p className="theme-draft" role="status">
        {dirty ? "Есть несохранённые изменения." : ""}
      </p>
      {error && <Notice tone="error">{error}</Notice>}
    </form>
  );
}
