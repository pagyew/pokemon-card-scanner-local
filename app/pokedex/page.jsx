"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { AssignOwnedCard } from "@/components/pokedex/AssignOwnedCard";
import { DexIllustration } from "@/components/pokedex/DexIllustration";
import { DexRules } from "@/components/pokedex/DexRules";
import { DexFilters, DexTile, dexFormName, dexTargetName } from "@/components/pokedex/DexVisuals";
import { Button } from "@/components/ui";
import { dexApi, numberFormat } from "@/lib/dex/client.jsx";
import { orderDexTargets } from "@/lib/dex/layout.mjs";
import { matchesQuery } from "@/lib/dex/search.mjs";
import "./printing.css";

export default function PokedexPage() {
  const [dex, setDex] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const [reload, retry] = useState(0);
  const [query, setQuery] = useState("");
  const [notice, setNotice] = useState("");
  const [status, setStatus] = useState("");
  const [targetId, setTargetId] = useState(null);
  const search = useRef(null);
  const searchTerm = query.trim().toLocaleLowerCase();

  useEffect(() => {
    const controller = new AbortController();
    dexApi("/api/pokedex", undefined, controller.signal)
      .then(setDex)
      .catch((cause) => {
        if (!controller.signal.aborted) setError(cause.message);
      });
    return () => controller.abort();
  }, [reload]);

  async function commit(request) {
    if (saving.current) return false;
    saving.current = true;
    setBusy(true);
    setError("");
    try {
      setDex(await request());
      return true;
    } catch (cause) {
      setError(cause.message);
      return false;
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  function save(change, keys) {
    const draft = structuredClone(dex.settings);
    change(draft);
    const request = keys
      ? { settings_patch: Object.fromEntries(keys.map((key) => [key, draft[key]])) }
      : { settings: draft };
    return commit(() => dexApi("/api/pokedex", request));
  }

  const byId = useMemo(
    () => new Map(dex?.species.map((species) => [species.species_id, species])),
    [dex],
  );
  const targets = useMemo(
    () =>
      dex
        ? orderDexTargets(
            dex.targets
              .filter((target) => target.known_card)
              .map((target) => ({
                ...target,
                evolutions: byId.get(target.species_id)?.evolutions,
              })),
            dex.settings.display_order,
            dex.settings.thematic_enabled,
          )
        : [],
    [dex, byId],
  );
  const visible = targets.filter((target) => {
    if (status && target.status !== status) return false;
    const species = byId.get(target.species_id);
    const searchable = {
      ...target,
      name: dexTargetName(target),
      names: species?.names,
      forms: [{ name: dexFormName(target) }, { name: target.form_name || target.form }],
    };
    return (
      matchesQuery(searchable, searchTerm) ||
      searchTerm.split(/[\s·]+/).every((part) => matchesQuery(searchable, part))
    );
  });
  const collected = targets.filter((target) => target.collected).length;
  const target = targets.find((item) => item.id === targetId);

  function openTarget(id) {
    setError("");
    setNotice("");
    setTargetId(id);
  }

  function closeTarget() {
    setTargetId(null);
    requestAnimationFrame(() => {
      if (document.activeElement === document.body) search.current?.focus();
    });
  }

  return (
    <section className="card-desk">
      <AssignOwnedCard
        onSaved={(name) => {
          setNotice("В покедексе выбрана карта «" + name + "».");
          retry((value) => value + 1);
        }}
      />
      <header className="card-desk-heading">
        <h1 className="page-title">Покедекс</h1>
      </header>
      <p className="dex-notice" role="status">
        {notice}
      </p>
      {!target && error && (
        <p role="alert" className="issue">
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
      ) : !dex.ready || !dex.catalog_mapped ? (
        <p>Подготовь каталог карт на компьютере, чтобы открыть покедекс.</p>
      ) : (
        <>
          <div className="dex-overview" id="dex-grid" tabIndex={-1}>
            <div className="dex-progress">
              <strong>
                {numberFormat.format(collected)} из {numberFormat.format(targets.length)}
              </strong>
              <span>в коллекции</span>
              <progress
                className="card-desk-progress-bar"
                value={collected}
                max={Math.max(1, targets.length)}
                aria-label="В коллекции"
              />
            </div>
            <DexFilters
              query={query}
              setQuery={setQuery}
              status={status}
              setStatus={setStatus}
              inputRef={search}
            />
            <a className="dex-rules-jump" href="#dex-rules">
              Правила коллекции
            </a>
          </div>
          <div className="dex-content">
            {visible.length ? (
              <div className="card-desk-grid">
                {visible.map((target) => (
                  <DexTile key={target.id} target={target} onOpen={() => openTarget(target.id)} />
                ))}
              </div>
            ) : (
              <p role="status">Нет подходящих видов и форм.</p>
            )}
            <DexRules
              dex={dex}
              byId={byId}
              save={save}
              busy={busy}
              id="dex-rules"
              returnTo="#dex-grid"
            />
          </div>
        </>
      )}
      {target && (
        <DexIllustration
          key={target.id}
          target={target}
          busy={busy}
          error={error}
          onClose={closeTarget}
          onReset={async () => {
            const saved = await save((draft) => {
              delete draft.preferred_prints[target.id];
            });
            if (saved) {
              closeTarget();
              setNotice("Игровой образ восстановлен.");
            }
          }}
          onFavorite={(favorite) =>
            save((draft) => {
              const ids = new Set(draft.favorite_ids);
              if (favorite) ids.add(target.id);
              else ids.delete(target.id);
              draft.favorite_ids = [...ids];
            })
          }
          onSave={async (card) => {
            const saved = await commit(async () => {
              await dexApi("/api/pokedex/illustration", {
                target: target.id,
                printing_id: card.printing_id,
              });
              return dexApi("/api/pokedex");
            });
            if (saved) {
              setNotice("В покедексе выбрана карта «" + card.name + "».");
              closeTarget();
            }
          }}
        />
      )}
    </section>
  );
}
