# Зависимости и инструменты

На 6 декабря 2026 года прямые зависимости зафиксированы точными версиями в package.json, включая инструменты разработки. Таблица использует npm Downloads API за 28 ноября — 4 декабря 2026 года. Числа включают транзитивные установки.

| Пакет                                                                        | Версия | Загрузки за неделю | Лицензия   |
| ---------------------------------------------------------------------------- | ------ | -----------------: | ---------- |
| [`@peculiar/x509`](https://www.npmjs.com/package/@peculiar/x509)             | 3.1.0  |         27 739 385 | MIT        |
| [`bulma`](https://www.npmjs.com/package/bulma)                               | 1.0.4  |            605 984 | MIT        |
| [`lucide-react`](https://www.npmjs.com/package/lucide-react)                 | 1.88.0 |        145 481 771 | ISC        |
| [`next`](https://www.npmjs.com/package/next)                                 | 16.5.0 |         91 130 957 | MIT        |
| [`onnxruntime-node`](https://www.npmjs.com/package/onnxruntime-node)         | 1.31.1 |         10 278 350 | MIT        |
| [`onnxruntime-web`](https://www.npmjs.com/package/onnxruntime-web)           | 1.31.1 |          8 624 112 | MIT        |
| [`qrcode`](https://www.npmjs.com/package/qrcode)                             | 1.5.4  |         45 699 855 | MIT        |
| [`react`](https://www.npmjs.com/package/react)                               | 19.3.1 |        280 898 137 | MIT        |
| [`react-dom`](https://www.npmjs.com/package/react-dom)                       | 19.3.1 |        265 669 912 | MIT        |
| [`reflect-metadata`](https://www.npmjs.com/package/reflect-metadata)         | 0.2.2  |         72 753 280 | Apache-2.0 |
| [`sharp`](https://www.npmjs.com/package/sharp)                               | 0.35.6 |        174 943 669 | Apache-2.0 |
| [`@axe-core/playwright`](https://www.npmjs.com/package/@axe-core/playwright) | 4.14.1 |         29 812 032 | MPL-2.0    |
| [`@playwright/test`](https://www.npmjs.com/package/@playwright/test)         | 1.65.2 |        144 167 434 | Apache-2.0 |
| [`prettier`](https://www.npmjs.com/package/prettier)                         | 3.10.2 |        201 263 272 | MIT        |

## Для чего они нужны

Next и React обслуживают страницы и локальные HTTP-маршруты. Bulma задаёт базовые компоненты, Lucide — пиктограммы. ONNX Runtime и Sharp выполняют локальное распознавание. Браузерный ONNX Runtime исполняет только детектор границ. Файлы WASM и веса обслуживает домашний сервер. [Документация Microsoft](https://onnxruntime.ai/docs/get-started/with-javascript/web.html). QRCode и X.509 с reflect-metadata обслуживают сопряжение. Стандартный модуль node:zlib распаковывает индекс. Встроенный node:sqlite отвечает за хранение. Playwright и axe проверяют браузерный интерфейс, Prettier фиксирует форматирование.

## Поставки

Используйте HTTPS npm с включённой проверкой TLS и `npm ci` из lockfile. Для дерева 0.6.23 `npm audit` вернул 0 известных уязвимостей. Для установки от 5 декабря до добавления браузерного пакета `npm audit signatures` подтвердил 96 подписей реестра и 42 доступные аттестации для установленного дерева на macOS arm64. Другие платформы могут устанавливать иной набор необязательных нативных пакетов. Аудит известных дефектов и подпись пакета не доказывают отсутствие уязвимостей. Sharp, Next и ONNX используют платформенные нативные бинарные файлы официальных поставок.

Подготовка моделей использует фиксированный релиз, контрольные суммы архивов и отдельных файлов. Подробности и лицензии — в [манифесте](../lib/preparation/data-node-v1.json) и [NOTICE](../NOTICE). Разработка использует установленные дизайн-скиллы, Playwright и Context7 для сверки с документацией владельцев. Пользователь приложения получает собранные локальные ресурсы.

Сервер устанавливает `ORT_DISABLE_TELEMETRY=1` в основном процессе до запуска рабочего потока и загрузки нативной библиотеки. Это отключает сбор событий и создание идентификатора 1DS в официальных поставках ONNX Runtime. Правило действует и при работе с интернетом. Для самостоятельного запуска низкоуровневых тестов модели укажи ту же переменную до запуска Node. [Документация Microsoft об ONNX Runtime](https://github.com/microsoft/onnxruntime/blob/main/docs/Privacy.md).

## Шрифт интерфейса

Rubik загружается с домашнего сервера. В репозитории лежат неизменённый variable TTF из [фиксированной ревизии Google Fonts](https://github.com/google/fonts/tree/4662aa00aa3cbe69de11428b65ead922c2ab9683/ofl/rubik) и [лицензия OFL](../public/fonts/Rubik-OFL.txt). SHA-256 файла `1b3a7437ba2af80e465e773ed60c5036d1ba6ace492d89046dbcf18fb31e4e88`. Во время работы браузер обращается за шрифтом только к локальному серверу.
