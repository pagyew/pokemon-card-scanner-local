# Повторить браузерный замер

Потребуются FFmpeg, Node 22+, зависимости проекта и Chromium Playwright (`npx playwright install chromium`). Обе версии запусти отдельно в офлайне. На каждую нужна новая пустая SQLite с каталогом и файлами моделей.

1. Из корня проекта положи манифест, контрольную сумму и локальные источники в отдельную папку, например `work/video-benchmark`. Видеофайлы разложи по полям `video` в манифесте, сохранив исходный таймкод. Сами ролики в репозиторий не входят.
2. Собери четыре файла камеры. Общий объём видео около 2,5 ГиБ.

   ```sh
   for clip in en-pack1 ja-pack2 ja-pack3 zh-packs3-4; do
     node docs/video-next-data/make-camera.mjs "$clip" work/video-benchmark
   done
   ```

3. Запусти сборку v0.5.0 с каталогом данных `work/video-benchmark/baseline` на localhost 8912/8913. Дождись `"model_state":"ready"` в `/api/status`, затем запусти браузер. Повтори для Next с `work/video-benchmark/next` и localhost 8914/8915.

   ```sh
   node docs/video-next-data/replay.mjs --work work/video-benchmark \
     --data-dir work/video-benchmark/baseline --label baseline --http 8912 --https 8913

   node docs/video-next-data/replay.mjs --work work/video-benchmark \
     --data-dir work/video-benchmark/next --label next --http 8914 --https 8915
   ```

4. Получи строгие результаты по картам. Файлы `*-capture.json` содержат служебные ID тестовой SQLite, оставь их локально. Скрипт подсчёта печатает результаты без этих ID.

   ```sh
   node docs/video-next-data/score.mjs work/video-benchmark baseline work/video-benchmark/baseline/catalog.sqlite3
   node docs/video-next-data/score.mjs work/video-benchmark next work/video-benchmark/next/catalog.sqlite3
   ```
