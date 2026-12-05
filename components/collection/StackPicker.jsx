"use client";
import { useMemo, useState } from "react";
import { Button } from "@/components/ui";
import { ChoiceCard } from "@/components/CardPicker";
export function StackPicker({ copies, current, onSave, disabled }) {
  const [chosen, setChosen] = useState(current),
    [query, setQuery] = useState(""),
    [page, setPage] = useState(1);
  const groups = useMemo(() => {
    const byArt = new Map();
    for (const copy of copies) {
      const id = copy.painting_id;
      if (!byArt.has(id)) byArt.set(id, { id, card: copy.card, count: 0 });
      byArt.get(id).count++;
    }
    return Array.from(byArt.values());
  }, [copies]);
  const term = query.toLocaleLowerCase().trim();
  const matches = groups.filter(({ id, card }) =>
    [id, card.name, card.number, card.illustrator]
      .filter(Boolean)
      .join(" ")
      .toLocaleLowerCase()
      .includes(term),
  );
  return (
    <form
      className="group-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (chosen.trim()) onSave(chosen.trim());
      }}
    >
      <label className="field">
        <span className="label">В какую стопку переложить карту?</span>
        <input
          type="search"
          className="input"
          placeholder="Имя, номер или художник"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setPage(1);
          }}
        />
      </label>
      <div className="stack-choices">
        {matches.slice(0, page * 8).map((group) => (
          <ChoiceCard
            key={group.id}
            selected={chosen === group.id}
            card={group.card}
            detail={group.id + " · ×" + group.count}
            disabled={disabled}
            onPick={() => setChosen(group.id)}
          />
        ))}
      </div>
      {!matches.length && (
        <p className="muted" role="status">
          Таких стопок нет.
        </p>
      )}
      {page * 8 < matches.length && (
        <Button variant="quiet" onClick={() => setPage(page + 1)}>
          Ещё стопки
        </Button>
      )}
      <details>
        <summary>Новая стопка или свой идентификатор</summary>
        <label className="field">
          <span className="label">Идентификатор стопки</span>
          <input
            className="input"
            value={chosen}
            maxLength={300}
            onChange={(e) => setChosen(e.target.value)}
          />
        </label>
      </details>
      <div className="buttons">
        <Button
          type="submit"
          variant="primary"
          disabled={disabled || !chosen.trim() || chosen.trim() === current}
        >
          Сохранить
        </Button>
      </div>
    </form>
  );
}
