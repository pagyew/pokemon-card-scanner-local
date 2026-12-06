"use client";
import { useMemo, useState } from "react";
import BinderPage from "@/components/binder/Binder";
import { Button } from "@/components/ui";
import { DexRules } from "@/components/pokedex/DexRules";
import { generateLayout } from "@/lib/dex/layout.mjs";
import { categories, profiles } from "@/lib/dex/profiles.mjs";
import { albumPrintings } from "./examples.mjs";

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
  sampleSpecies.map(([id, name]) => [
    id,
    {
      species_id: id,
      dex_number: id,
      name,
      known_card: true,
      forms:
        id === 50 || id === 51
          ? [
              { id: "base", name: "Standard", category: "base", known_card: true },
              { id: "alola", name: "Alolan Form", category: "regional", known_card: true },
            ]
          : [],
    },
  ]),
);
export function RulesExample() {
  const [settings, setSettings] = useState({
    form_mode: "species",
    form_categories: profiles[0].form_categories,
    display_order: "family",
    thematic_enabled: true,
    excluded_species: [],
    form_overrides: {},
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

const regionalLine = [
  [50, "Diglett", "base", "japanese/double-blaze/043"],
  [50, "Diglett", "alola", "english/lost-thunder/122"],
  [51, "Dugtrio", "base", "english/ascended-heroes/101"],
  [51, "Dugtrio", "alola", "english/lost-thunder/123"],
  [960, "Wiglett", "base", "english/obsidian-flames/058"],
  [961, "Wugtrio", "base", "english/obsidian-flames/059"],
].map(([species_id, name, form_id, printing_id]) => {
  const parent_id = species_id === 51 ? 50 : species_id === 961 ? 960 : null;
  return {
    id: `form:${species_id}:${form_id}`,
    species_id,
    dex_number: species_id,
    name,
    form_id,
    form_name: form_id === "alola" ? "Алола" : "",
    form_category: form_id === "alola" ? "regional" : "base",
    family_id: parent_id || species_id,
    parent_id,
    stage: parent_id ? 1 : 0,
    group_ids: ["garden-eels"],
    printing_id,
    preferred_print_id: printing_id,
    collected: true,
  };
});

export function AlbumExample() {
  const [example, setExample] = useState("line");
  const source = useMemo(() => {
    const album = {
      id: "example",
      name:
        example === "line"
          ? "Diglett и Wiglett · региональные формы"
          : "Альбом для японских выпусков и любимых иллюстраций",
      sheet_count: 2,
      sides: 2,
      rows: 3,
      cols: 3,
    };
    const targets =
      example === "line"
        ? regionalLine
        : albumPrintings.map(([printing_id, name, dex_number]) => ({
            id: `species:${dex_number}`,
            name,
            dex_number,
            species_id: dex_number,
            printing_id,
            preferred_print_id: printing_id,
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
      thematic_enabled: example === "line",
      layout:
        example === "line"
          ? generateLayout(targets, albums, "family", true)
          : example === "book"
            ? generateLayout(targets, albums, "family")
            : null,
    });
    const preview = async ({ albums, mode, thematic_enabled }) => ({
      layout: generateLayout(targets, albums, mode, thematic_enabled),
      preview_key: "example",
    });
    return { load, preview, save: preview };
  }, [example]);
  return (
    <>
      <div className="buttons" role="group" aria-label="Сценарий альбома">
        {[
          ["line", "Линия Diglett и Wiglett"],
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
