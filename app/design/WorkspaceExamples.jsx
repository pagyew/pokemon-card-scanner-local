"use client";
import { useMemo, useState } from "react";
import BinderPage from "@/components/binder/Binder";
import { Button } from "@/components/ui";
import { DexRules } from "@/components/pokedex/DexRules";
import { generateLayout } from "@/lib/dex/layout.mjs";
import { categories, profiles } from "@/lib/dex/profiles.mjs";

export const examplePrintings = [
  ["english/prismatic-evolutions/005", "Leafeon", 470],
  ["japanese/double-blaze/043", "Diglett", 50],
  ["zh-hans/30th-celebration/012", "Articuno", 144],
];

const sampleSpecies = [
  [50, "Diglett"],
  [51, "Dugtrio"],
  [133, "Eevee"],
  [144, "Articuno"],
  [245, "Suicune"],
  [470, "Leafeon"],
  [960, "Wiglett"],
  [961, "Wugtrio"],
  [1009, "Walking Wake"],
];
const speciesById = new Map(
  sampleSpecies.map(([id, name]) => [id, { species_id: id, dex_number: id, name, forms: [] }]),
);
export function RulesExample() {
  const [settings, setSettings] = useState({
    form_mode: "species",
    form_categories: profiles[0].form_categories,
    known_cards_only: true,
    display_order: "family",
    thematic_groups: [
      { id: "diglett", name: "Diglett и Wiglett", species_ids: [50, 51, 960, 961] },
    ],
  });
  function save(update) {
    setSettings((current) => {
      const copy = structuredClone(current);
      update(copy);
      return copy;
    });
    return true;
  }
  return (
    <DexRules
      dex={{
        settings,
        form_profiles: profiles,
        form_categories: categories,
        thematic_groups: settings.thematic_groups,
      }}
      byId={speciesById}
      save={save}
    />
  );
}

export function AlbumExample() {
  const [example, setExample] = useState("book");
  const source = useMemo(() => {
    const album = {
      id: "example",
      name: "Альбом для японских выпусков и любимых иллюстраций",
      sheet_count: 2,
      sides: 2,
      rows: 3,
      cols: 3,
    };
    const targets = examplePrintings.map(([printing_id, name, dex_number]) => ({
      id: `species:${dex_number}`,
      name,
      dex_number,
      species_id: dex_number,
      printing_id,
      collected: true,
    }));
    const albums =
      example === "empty"
        ? []
        : example === "editor"
          ? [album]
          : [album, { ...album, id: "another", name: "Промо и особые издания", sides: 1 }];
    const load = async () => ({
      albums,
      mode: "family",
      layout: example === "book" ? generateLayout(targets, albums, "family") : null,
    });
    const preview = async ({ albums, mode }) => ({
      layout: generateLayout(targets, albums, mode),
      preview_key: "example",
    });
    return { load, preview, save: preview };
  }, [example]);
  return (
    <>
      <div className="buttons" role="group" aria-label="Сценарий альбома">
        {[
          ["book", "Готовая раскладка"],
          ["editor", "Настройка размеров"],
          ["empty", "Пустой альбом"],
        ].map(([id, label]) => (
          <Button
            key={id}
            variant={example === id ? "soft" : "secondary"}
            aria-pressed={example === id}
            onClick={() => setExample(id)}
          >
            {label}
          </Button>
        ))}
      </div>
      <BinderPage key={example} source={source} embedded />
    </>
  );
}
