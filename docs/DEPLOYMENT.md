# ТЗ на перенос и настройку pc_configurator

Дата — 3 декабря 2026 года. Целевая миграция базы — `0041_mini_app_integration`.

## 1. Цель

Развернуть приложение на Windows. Админка доступна сотрудникам в закрытой сети по внутреннему HTTPS и принимает логин и пароль. Клиенты открывают Telegram Mini App по постоянному адресу `https://pc-configurator.overclockers.kz/mini-app/`. Перенесённые каталог, настройки, пользователи, расчёты и заявки доступны на целевом сервере. После приёмки приложения сервер должен поддерживать автоматическое обновление из `main` по GitHub webhook по принципу проекта госзакупок. [ТЗ на обновление](AGENT_UPDATE.md)

## 2. Входные данные

- Windows-сервер, Docker с Linux-контейнерами x86-64, Docker Compose v2 и постоянное хранилище PostgreSQL. Для автономной установки в закрытом контуре используйте готовые образы из комплекта. Для сборки из исходников понадобится доступ к реестрам Docker, npm и PyPI.
- Внутренний HTTPS-адрес админки, доступ к настройке записи DNS для `pc-configurator.overclockers.kz`, сертификата TLS и публичного прокси или туннеля.
- Закрытый комплект переноса с дампом PostgreSQL, серверным окружением, архивом сеансов и SHA-256. Если исходные данные изменились после его подготовки, согласуйте окно остановки записи и сделайте финальный дамп.
- Доступ из новой сети к P1, источнику карты SKU OVER, Telegram Bot API и активному провайдеру ИИ. Настройку меню выполняет владелец бота.
- Для статуса «Заказ оформлен на сайте» нужна отдельная доработка на стороне Битрикс сайта OVER. Битрикс должен сохранить `quote_ref` в заказе и после его создания отправить в pc_configurator подписанное уведомление с номером заказа. До подключения уведомлений заявка сохраняется со статусом «Переход на сайт OVER». [ТЗ для разработчика Битрикс](TZ_OVER_CHECKOUT.txt)

Рабочие данные и секреты переносите отдельно от репозитория по защищённому каналу. Опубликованный файл [схемы PostgreSQL](database-schema.sql) содержит определения таблиц и ограничений. При первом чистом развёртывании структуру создаёт Alembic.

## 3. Сеть и HTTPS

| Точка | Маршрут |
| --- | --- |
| Внутреннее имя админки | Прокси закрытой сети с доверенным TLS → `127.0.0.1:5173` |
| Публичный Mini App | `pc-configurator.overclockers.kz` → прокси или туннель с доверенным TLS → `127.0.0.1:8180` → фронтенд на `127.0.0.1:5173` |
| PostgreSQL и backend | Локальные порты и внутренняя сеть Docker |
| Обновления GitHub | Отдельный HTTPS-приёмник webhook из раздела обновления |

Направьте запись DNS `pc-configurator.overclockers.kz` на публичный прокси или туннель и выпустите сертификат для этого имени. Сохраняйте исходный `Host` на обоих прокси. На публичном хосте используйте шлюз `tools/phone-miniapp-gateway.cjs` или воспроизведите его список маршрутов и методов. Публичный шлюз принимает только Mini App и необходимые клиентские маршруты, включая callback от OVER. Проверьте закрытие `/admin/`, `/api/v1/admin/`, `/api/v1/internal/` и прямых портов PostgreSQL и backend для внешней сети. Потоковые ответы подбора должны проходить без буферизации.

Для запуска существующего шлюза задайте `PUBLIC_HOST=pc-configurator.overclockers.kz` и `MINI_APP_PROXY_SECRET` с тем же значением, что на backend. Запускайте `node tools/phone-miniapp-gateway.cjs` из корня проекта в отдельной службе. Включайте доверие к заголовку Cloudflare только при получении запроса от настроенного туннеля. Проверяйте HTTPS с телефона вне локальной сети.

## 4. Параметры запуска

Рабочий файл `.env` размещается в `corelab/`. Для существующей установки используйте действующий `server.env` из закрытого комплекта. Для новой тестовой установки заполните `corelab/.env.example` собственными значениями.

| Поле | Назначение |
| --- | --- |
| `CORELAB_ADMIN_ORIGIN` | Внутренний HTTPS-origin без пути, например `https://pc.office.internal`. Профиль Windows принимает внутренние DNS-зоны или адрес RFC 1918. |
| `POSTGRES_DB`, `POSTGRES_USER`, `POSTGRES_PASSWORD`, `DATABASE_URL` | Согласованные параметры доступа к базе. Хост базы внутри Compose — `db:5432`. |
| `SESSION_SECRET`, `CORELAB_SESSION_SIGNING_SECRET`, `CORELAB_INTERNAL_SECRET`, `CORELAB_DATA_SECRET` | При переносе сохраните существующие значения. При новой установке задайте четыре разных ключа длиной от 32 символов. Ключ шифрования нужен для чтения сохранённых токенов. `SESSION_SECRET` нужен выданным ссылкам расчёта. |
| `MINI_APP_PROXY_SECRET` | Отдельный ключ публичного шлюза. |
| Адрес Mini App и токен Telegram | В «Настройки → Mini App» укажите `https://pc-configurator.overclockers.kz/mini-app/`. Токен задаётся там же. Для резервной конфигурации используйте `MINI_APP_PUBLIC_URL=https://pc-configurator.overclockers.kz/mini-app/` и `TELEGRAM_BOTS_JSON` на backend. В интерфейсе показываются имя бота и признак подключения. |
| `OVER_SHOP_WEBHOOK_SECRET` | Совпадающий секрет для подписанного уведомления с сайта OVER. |
| Режим Windows | Наложить `docker-compose.windows-private.yml`. В профиле работает вход по паролю, cookie передаются по HTTPS. |

Если клиент уже получил PDF, для действия его ссылки сохраните прежний домен доступным и прежний ключ подписи `SESSION_SECRET`.

## 5. Восстановление и запуск

Команды выполняются в PowerShell из `corelab/`. Для переноса нужен пустой volume PostgreSQL целевого Compose-проекта. Свежий серверный `.env` помещается до запуска. В закрытом комплекте есть готовый архив образов и дополнительный Compose-файл для запуска без сборки. Загрузите образы командой `docker load --input <архив-образов>`. При таком запуске включите переданный Compose-файл и замените `--build` на `--no-build --pull never`.

```powershell
$flags = @('--project-name','pc_configurator','-f','docker-compose.yml','-f','docker-compose.windows-private.yml')
docker compose @flags config --quiet
if ($LASTEXITCODE -ne 0) { throw 'Проверьте параметры Compose.' }
docker compose @flags up -d --wait db
if ($LASTEXITCODE -ne 0) { throw 'База не запустилась.' }

$db = (docker compose @flags ps -q db).Trim()
$sql = "SELECT count(*) FROM pg_tables WHERE schemaname='public';"
$existing = $sql | docker compose @flags exec -T db sh -ec 'psql -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -At'
if ($LASTEXITCODE -ne 0 -or "$existing".Trim() -ne '0') { throw 'Для импорта требуется пустая база.' }
docker cp 'C:\pc_configurator-private\database.dump' "${db}:/tmp/pc-configurator-restore.dump"
if ($LASTEXITCODE -ne 0) { throw 'Дамп не скопирован.' }
docker compose @flags exec -T db sh -ec 'pg_restore --exit-on-error --single-transaction --no-owner --no-acl -U "$POSTGRES_USER" -d "$POSTGRES_DB" /tmp/pc-configurator-restore.dump'
if ($LASTEXITCODE -ne 0) { throw 'Ошибка восстановления PostgreSQL.' }
docker compose @flags exec -T db rm -f /tmp/pc-configurator-restore.dump
```

Для продолжения текущих диалогов импортируйте `chat-sessions.tar.gz` из закрытого комплекта. Если сеансы не переносятся, начните с пустого тома.

```powershell
docker compose @flags run --no-deps -d --name pc-configurator-session-import --entrypoint sh mini_app -c 'sleep 300'
if ($LASTEXITCODE -ne 0) { throw 'Импортёр не запустился.' }
docker cp 'C:\pc_configurator-private\chat-sessions.tar.gz' 'pc-configurator-session-import:/tmp/chat-sessions.tar.gz'
if ($LASTEXITCODE -ne 0) { throw 'Архив сеансов не скопирован.' }
docker exec pc-configurator-session-import sh -ec '[ -z "$(ls -A /var/lib/corelab-chat)" ] && tar -xzf /tmp/chat-sessions.tar.gz -C /var/lib/corelab-chat'
if ($LASTEXITCODE -ne 0) { throw 'Проверьте, что том сеансов пуст и доступен.' }
docker rm -f pc-configurator-session-import
```

```powershell
docker compose @flags up -d --build --wait backend mini_app frontend
if ($LASTEXITCODE -ne 0) { throw 'Проверьте журналы запуска.' }
docker compose @flags ps
docker compose @flags exec -T backend alembic current
```

Проверьте применённую версию миграций и контрольные количества в `organizations`, `products`, `users`, `build_orders`, `customer_build_jobs` и `mini_app_integrations`. Для сверки используйте отчёт контрольного восстановления из закрытого комплекта. Поднимите шлюз и проверьте оба HTTPS-адреса до изменения меню Telegram.

## 6. Приёмка

1. Войдите во внутреннюю админку. Проверьте каталог, заявки, права учётной записи и настройки Mini App. Административные и внутренние пути должны оставаться недоступны через публичный хост.
2. Проверьте P1 с нового сервера. Выполните один согласованный обмен и сверку цен, остатков и ссылок. Автообмен OVER настроен каждые 30 минут, обновление карты SKU — каждый час. Проверьте цены выбранного города и цену Алматы для «Другого города».
3. Откройте `https://pc-configurator.overclockers.kz/mini-app/` с телефона вне локальной сети. После сохранения адреса в «Настройки → Mini App» скопируйте с этой страницы ссылку для меню BotFather. Для действующего бота OVER она должна быть `https://pc-configurator.overclockers.kz/mini-app/?organization_id=1&bot=over_pc_configurator_bot`. Если используется обработчик `/start`, оставьте один активный экземпляр.
4. Проверьте подбор из Telegram, переход заявки в очередь и показ первого предложения. Запасной сценарий по каталогу проверяйте при согласованном отказе провайдера в тестовом окружении. В карточке заявки проверьте сохранение времени до первого предложения и общего времени.
5. Выберите «Пока только расчёт», скачайте PDF и откройте ссылку в другой сессии. Подтвердите, что на отображаемом домене можно вернуться к составу, а перед оформлением сверяются актуальная цена, наличие и срок.
6. Проверьте передачу `b`, UTM и `quote_ref` в конфигуратор OVER. После подключения интеграции на стороне Битрикс оформите согласованный тестовый заказ. В исходной карточке проверьте номер заказа и статус «Заказ оформлен на сайте». Повтор уведомления сохраняет ту же запись.
7. Проверьте обновление из GitHub по [отдельному регламенту](AGENT_UPDATE.md). Приёмка включает реальную доставку подписанного события и сверку SHA запущенной версии.

## 7. Переключение и отчёт

На согласованном окне создайте финальную резервную копию, остановите старую запись заявок, переключите прокси или DNS и перенесите рабочее меню Telegram. Выполните контрольные шаги на новой установке. Старый экземпляр держите доступным для возврата до приёмки. Перед возвратом проверьте появившиеся на новой базе записи и согласуйте перенос, чтобы сохранить их.

В отчёте укажите SHA релиза, версию миграции, публичный и внутренний адреса, результат сверки данных, время обмена P1, проверку Telegram и PDF, результат согласованного тестового заказа и последнее событие GitHub webhook. Секреты передаются отдельно.
