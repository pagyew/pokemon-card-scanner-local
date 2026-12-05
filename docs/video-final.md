# Вторая независимая видеовыборка

В подборке 19 физических карт из трёх новых видео. Отрывки, порядок и кадрирование зафиксированы до первого прогона. В каждом предъявлении карта в кадре 5 секунд. В режиме «По одной» браузер перезапускается между предъявлениями. В режиме «Стопка» камера открывается один раз, с чёрными разделителями около 1,5 секунды. Chromium с экраном 390 × 844 получает реальные видеокадры через нативную тестовую камеру и штатный `getUserMedia`; язык — автоматический. Сохранившийся выпуск подтверждён конкретным `printing_id` в отдельной SQLite. Реальные измерения на смартфоне остаются отдельным сценарием.

До прогона финальной версии сверили все увеличенные исходники и исправили две записи разметки: Ponyta 077/165 вместо Flareon 136/165 и Gourgeist 062/172 вместо Pumpkaboo 061/172. Обе версии оценивались на исправленных метках, с теми же исходными кадрами, порядком и таймингами.

| Версия | Сценарий | Язык | Точные выпуски | Правильный арт | Без записи | Неверные записи | Лишние копии |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: |
| v0.4.2 | По одной | Все | 12/19 | 0/19 | 7/19 | 0 | 0 |
| v0.4.2 | По одной | EN | 7/7 | 0/7 | 0/7 | 0 | 0 |
| v0.4.2 | По одной | JA | 1/5 | 0/5 | 4/5 | 0 | 0 |
| v0.4.2 | По одной | 简中 | 4/7 | 0/7 | 3/7 | 0 | 0 |
| v0.4.2 | Стопка | Все | 10/19 | 3/19 | 6/19 | 0 | 0 |
| v0.4.2 | Стопка | EN | 6/7 | 1/7 | 0/7 | 0 | 0 |
| v0.4.2 | Стопка | JA | 0/5 | 1/5 | 4/5 | 0 | 0 |
| v0.4.2 | Стопка | 简中 | 4/7 | 1/7 | 2/7 | 0 | 0 |
| v0.5.0-rc3 | По одной | Все | 15/19 | 0/19 | 4/19 | 0 | 0 |
| v0.5.0-rc3 | По одной | EN | 7/7 | 0/7 | 0/7 | 0 | 0 |
| v0.5.0-rc3 | По одной | JA | 3/5 | 0/5 | 2/5 | 0 | 0 |
| v0.5.0-rc3 | По одной | 简中 | 5/7 | 0/7 | 2/7 | 0 | 0 |
| v0.5.0-rc3 | Стопка | Все | 16/19 | 1/19 | 2/19 | 0 | 0 |
| v0.5.0-rc3 | Стопка | EN | 7/7 | 0/7 | 0/7 | 0 | 0 |
| v0.5.0-rc3 | Стопка | JA | 4/5 | 0/5 | 1/5 | 0 | 0 |
| v0.5.0-rc3 | Стопка | 简中 | 5/7 | 1/7 | 1/7 | 0 | 0 |

| Версия | Сценарий | Время до точной записи, медиана | p95 | Число точных записей |
| --- | --- | ---: | ---: | ---: |
| v0.4.2 | По одной | 943.5 мс | 1979 мс | 12 |
| v0.4.2 | Стопка | 958.5 мс | 2179 мс | 10 |
| v0.5.0-rc3 | По одной | 923 мс | 2509 мс | 15 |
| v0.5.0-rc3 | Стопка | 977 мс | 4657 мс | 16 |

В режиме стопки отдельно посчитано, для скольких карточек браузер вовсе не отправил запрос.

- v0.4.2. Карточек без запроса — 4. Записей из промежутков или без сопоставимой трассы — 0. Уточнено UUID предыдущего предъявления — 0.

- v0.5.0-rc3. Карточек без запроса — 0. Записей из промежутков или без сопоставимой трассы — 0. Уточнено UUID предыдущего предъявления — 0.

| Карта | Фрагмент | Издание |
| --- | --- | --- |
| Venonat | [36.80–37.40 с](https://rutube.ru/video/65c9cc626823369a76872bdf00a341a7/) | [048/165](https://www.pokemon.com/static-assets/content-assets/cms2/pdf/trading-card-game/checklist/mew_web_cardlist_en.pdf) |
| Pidgey | [38.15–39.10 с](https://rutube.ru/video/65c9cc626823369a76872bdf00a341a7/) | [016/165](https://www.pokemon.com/static-assets/content-assets/cms2/pdf/trading-card-game/checklist/mew_web_cardlist_en.pdf) |
| Metapod | [40.00–41.15 с](https://rutube.ru/video/65c9cc626823369a76872bdf00a341a7/) | [011/165](https://www.pokemon.com/static-assets/content-assets/cms2/pdf/trading-card-game/checklist/mew_web_cardlist_en.pdf) |
| Ponyta | [41.65–42.85 с](https://rutube.ru/video/65c9cc626823369a76872bdf00a341a7/) | [077/165](https://www.pokemon.com/static-assets/content-assets/cms2/pdf/trading-card-game/checklist/mew_web_cardlist_en.pdf) |
| Fearow | [43.55–44.38 с](https://rutube.ru/video/65c9cc626823369a76872bdf00a341a7/) | [022/165](https://www.pokemon.com/static-assets/content-assets/cms2/pdf/trading-card-game/checklist/mew_web_cardlist_en.pdf) |
| Onix | [45.27–46.60 с](https://rutube.ru/video/65c9cc626823369a76872bdf00a341a7/) | [095/165](https://www.pokemon.com/static-assets/content-assets/cms2/pdf/trading-card-game/checklist/mew_web_cardlist_en.pdf) |
| Dragonair | [47.55–48.66 с](https://rutube.ru/video/65c9cc626823369a76872bdf00a341a7/) | [148/165](https://www.pokemon.com/static-assets/content-assets/cms2/pdf/trading-card-game/checklist/mew_web_cardlist_en.pdf) |
| 多龙巴鲁托ex / Dragapult ex | [27.10–28.55 с](https://www.hkkcs.com/en/v/UNBOX-TCG-POK-020-01) | [134/208](https://cncardsupply.com/card-library/simplified-chinese/set-3cea0b0dc7f5f38eca3289ba) |
| 火伊布 / Flareon | [36.10–37.20 с](https://www.hkkcs.com/en/v/UNBOX-TCG-POK-020-01) | [022/208](https://cncardsupply.com/card-library/simplified-chinese/set-3cea0b0dc7f5f38eca3289ba) |
| 破空焰ex / Gouging Fire ex | [40.30–41.75 с](https://www.hkkcs.com/en/v/UNBOX-TCG-POK-020-01) | [030/208](https://cncardsupply.com/card-library/simplified-chinese/set-3cea0b0dc7f5f38eca3289ba) |
| 赛富豪ex / Gholdengo ex | [48.35–49.70 с](https://www.hkkcs.com/en/v/UNBOX-TCG-POK-020-01) | [242/208](https://cncardsupply.com/card-library/simplified-chinese/set-3cea0b0dc7f5f38eca3289ba) |
| 冰伊布ex / Glaceon ex | [63.10–64.45 с](https://www.hkkcs.com/en/v/UNBOX-TCG-POK-020-01) | [047/208](https://cncardsupply.com/card-library/simplified-chinese/set-3cea0b0dc7f5f38eca3289ba) |
| 厄诡椪 火灶面具ex / Hearthflame Mask Ogerpon ex | [69.13–70.28 с](https://www.hkkcs.com/en/v/UNBOX-TCG-POK-020-01) | [029/208](https://cncardsupply.com/card-library/simplified-chinese/set-3cea0b0dc7f5f38eca3289ba) |
| 中立中心 / Neutralization Zone | [79.15–80.80 с](https://www.hkkcs.com/en/v/UNBOX-TCG-POK-020-01) | [205/208](https://cncardsupply.com/card-library/simplified-chinese/set-3cea0b0dc7f5f38eca3289ba) |
| レジアイス / Regice | [около 470.10–471.25 с](https://rutube.ru/video/90a1b926a3447a487fbc02977cd5e5ad/) | [025/172](https://www.pokemon-card.com/card-search/details.php/card/42446) |
| チルタリス / Altaria | [около 477.60–478.85 с](https://rutube.ru/video/90a1b926a3447a487fbc02977cd5e5ad/) | [194/172](https://www.pokemon-card.com/card-search/details.php/card/42844) |
| ノコッチ / Dunsparce | [около 487.35–488.25 с](https://rutube.ru/video/90a1b926a3447a487fbc02977cd5e5ad/) | [118/172](https://www.pokemon-card.com/card-search/details.php/card/42484) |
| エレキブル / Electivire | [около 498.46–499.55 с](https://rutube.ru/video/90a1b926a3447a487fbc02977cd5e5ad/) | [035/172](https://www.pokemon-card.com/card-search/details.php/card/42296) |
| パンプジン / Gourgeist | [около 807.35–808.50 с](https://rutube.ru/video/90a1b926a3447a487fbc02977cd5e5ad/) | [062/172](https://www.pokemon-card.com/card-search/details.php/card/42461) |

[Решение сканера по каждой карте в JSON](video-holdout-19.json)
