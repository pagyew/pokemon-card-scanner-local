# Сборка каталога из исходников

Для обычной установки используй `npm run setup`. Команда берёт готовые проверенные файлы из опубликованного релиза данных. Следующий рецепт нужен для повторной сборки и обновления снимка. Нужен Node.js 22.13+ со встроенным SQLite. Python и модели распознавания не используются.

## Собрать из локальных файлов

Укажи папку `sources` от предыдущей подготовки. В ней должны быть `cardcorpus.tar.gz` и CSV в подпапке `pokeapi/<commit>/`. Выходная папка должна быть новой. Сборка проверяет размер и SHA-256 каждого источника перед чтением и сохраняет три результата вместе только после завершения.

```sh
node scripts/build-catalog.mjs \
  --sources /path/to/data/sources \
  --pokeapi-license /path/to/PokeAPI-LICENSE.txt \
  --output-dir /path/to/new-catalog
```

Можно задать `--cardcorpus-archive` и `--pokeapi-data` отдельно. `--pokeapi-license` добавляет проверенный BSD-текст в выходную папку. Для распространения подготовленных данных включи обе лицензии и атрибуцию из `NOTICE`.

## Получить закреплённые исходники

Официальные URL, идентификаторы коммитов, размеры и SHA-256 находятся в [catalog-sources.json](../lib/preparation/catalog-sources.json). Скачать можно один раз и переиспользовать файлы офлайн. Команды запускаются из репозитория.

```sh
catalog_source_dir=/path/to/data/sources
catalog_poke_rev=$(node -p 'require("./lib/preparation/catalog-sources.json").pokeapi.revision')
catalog_poke_dir="$catalog_source_dir/pokeapi/$catalog_poke_rev"
mkdir -p "$catalog_poke_dir"

curl --fail --location --output "$catalog_source_dir/cardcorpus.tar.gz" \
  "$(node -p 'require("./lib/preparation/catalog-sources.json").cardcorpus.archive')"

catalog_poke_url=$(node -p 'require("./lib/preparation/catalog-sources.json").pokeapi.csv')
for catalog_csv in $(node -p 'Object.keys(require("./lib/preparation/catalog-sources.json").pokeapi.files).join(" ")'); do
  curl --fail --location --output "$catalog_poke_dir/$catalog_csv" "$catalog_poke_url$catalog_csv" || exit 1
done

curl --fail --location --output "$catalog_poke_dir/PokeAPI-LICENSE.txt" \
  "$(node -p 'require("./lib/preparation/catalog-sources.json").pokeapi.license_url')"
```

CardCorpus Authors (2026), CC BY 4.0, [репозиторий снимка](https://github.com/cardcorpus/pokemon-card-dataset/tree/28ee9506f4c291c3f219600c0231a0724744f6b3) и [лицензия данных](https://www.cardcorpus.com/docs/download). PokéAPI contributors, BSD 3-Clause, [закреплённая лицензия](https://raw.githubusercontent.com/PokeAPI/pokeapi/5787c890a4d0650e4c624bf1d17e5e7286b4500c/LICENSE.md). Изображения карт и полные тексты правил в сборку не входят.

## Что создаётся

| Файл                   | Содержимое                                                                             |
| ---------------------- | -------------------------------------------------------------------------------------- |
| `catalog.sqlite3`      | Издания EN, JA и ZH-Hans, номера, локальные имена, ссылки на иллюстрации и варианты    |
| `dex.json`             | Национальная нумерация, эволюции, формы и связь с выпусками                            |
| `printed-text.sqlite3` | Версия схемы 2, рисунки всех языков, названия карт, атак и способностей и доступные HP |
| `catalog-build.json`   | Входные хэши, счётчики и SHA-256 трёх новых файлов                                     |

Поисковый каталог ограничен тремя языками. Печатный индекс сохраняет зарубежные и одноязычные переиздания, чтобы проверка OCR не объявила выпуск уникальным при наличии конкурента.

В [dex-source.mjs](../lib/preparation/dex-source.mjs) закреплены правила коллекционных форм. PokéAPI задаёт виды, типы и эволюции. CardCorpus добавляет известные ему формы и сопоставления иллюстраций. Именованная форма требует каталожного поля или явного подтверждения выпуска. Например, картинка с неназванной формой Лайканрока не считается дневной только потому, что игра считает её базовой. Буквы Unown относятся к отличающимся силуэтам, цвета ядра Minior — к окрасам, Own Tempo у Rockruff — к игровой категории. Несопоставленные ключи остаются в отчёте сборки.

Для нового снимка поменяй источник и хэши в манифесте, проверь изменения форм и совпадение известных выпусков, затем создай новый релиз данных. `build-release-data.mjs` упаковывает подготовленные файлы и лицензии. Визуальный индекс и ONNX обновляются отдельно. Опубликованный `data-node-v1` остаётся неизменным.

Закреплённые исходники дают 67 145 изданий, 1 025 видов, 219 545 ссылок на рисунки и 190 414 записей с печатным текстом. С опубликованным `data-node-v1` совпадают все строки SQLite, включая содержимое JSON-полей, а также весь разобранный `dex.json`, включая порядок его массивов. SHA-256 свежей сборки отличаются от опубликованных. Для уже выпущенного архива используются его исходные хэши из `data-node-v1.json`.
