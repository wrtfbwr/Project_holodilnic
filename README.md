# FoodStock API

FastAPI на Python 3.12 и PostgreSQL 16. Для локального запуска нужен пакет БД ревизии 012 с `install.sql` и папкой `db/`. По умолчанию Compose использует пакет БД в корне репозитория. Путь можно задать переменной `FOODSTOCK_DB_DIR`.

## Запуск

В локальном `.env.compose` задайте два разных пароля для базы и роли приложения.

```dotenv
POSTGRES_PASSWORD=<пароль владельца базы>
FOODSTOCK_APP_PASSWORD=<пароль роли foodstock_app>
```

```sh
docker compose --env-file .env.compose up --build --wait
```

При первом запуске на пустом томе PostgreSQL применяет пакет 012 и миграции из `migrations/`. [Swagger](http://127.0.0.1:8000/docs) доступен локально. Если порт занят, задайте `FOODSTOCK_API_PORT` и соответствующий `APP_ORIGIN`, например `http://127.0.0.1:18000`.

Если база уже установлена с миграцией сессий, примените новую миграцию перед обновлением API.

```sh
docker compose --env-file .env.compose exec -T db psql -v ON_ERROR_STOP=1 -U postgres -d foodstock -f /foodstock/migrations/002_monthly_spending.sql
```

Месячный отчёт использует `monthly_spending`, которое обновляется при запуске API и затем примерно раз в минуту. Дневной отчёт показывает текущие расходы.

Остановка с сохранением данных.

```sh
docker compose --env-file .env.compose down
```

## Сквозные тесты

Тесты создают пользователей и партии через API. Запускайте их в отдельном Compose-проекте с новым томом.

```sh
docker compose --env-file .env.compose -p foodstock-check up --build --wait
docker compose --env-file .env.compose -p foodstock-check run --rm api-tests
docker compose --env-file .env.compose -p foodstock-check down -v
```
