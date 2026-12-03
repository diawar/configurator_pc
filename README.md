# pc_configurator

Админка и Telegram Mini App для подбора компьютеров OVER. Приложение собирает требования, подбирает совместимые комплектующие, сохраняет расчёт в PDF и передаёт состав в конфигуратор over-shop.kz.

- [ТЗ на перенос и настройку сервера](docs/DEPLOYMENT.md)
- [ТЗ на обновление из GitHub и откат](docs/AGENT_UPDATE.md)
- [Схема PostgreSQL](docs/database-schema.sql)
- [ТЗ для стороны over-shop.kz](docs/TZ_OVER_CHECKOUT.txt)

`app/` и `tools/` содержат Mini App, модуль подбора, очереди, интеграции и публичный шлюз. `corelab/backend/` содержит API и миграции, `corelab/frontend/` — админку. Для настройки используйте [пример окружения](corelab/.env.example). Рабочий дамп, сеансы и серверные секреты передаются через закрытый комплект переноса.
