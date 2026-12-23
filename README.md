# FoodStock

Общий холодильник для учёта запасов. Можно записать покупку, проверить сроки годности, подобрать рецепт на нужное число порций и посмотреть расходы, потребление и потери. FastAPI работает с PostgreSQL 16, интерфейс написан на React и TypeScript.

## Запуск

Понадобится Docker Compose. В корне репозитория создайте локальный `.env.compose` с двумя разными паролями.

```dotenv
POSTGRES_PASSWORD=<пароль владельца базы>
FOODSTOCK_APP_PASSWORD=<пароль роли foodstock_app>
```

```sh
docker compose --env-file .env.compose up --build --wait
```

На пустом томе PostgreSQL применяет схему и миграции. Откройте [FoodStock](http://127.0.0.1:5180) и [Swagger](http://127.0.0.1:5180/docs). Для другого порта задайте `FOODSTOCK_FRONTEND_PORT` в `.env.compose` и используйте этот порт в браузере.

### Обновление существующей БД

Если база уже запущена с миграцией `002`, примените `003` перед обновлением API. Для базы с миграцией `001` сначала примените `002_monthly_spending.sql` той же командой, подставив её имя.

```sh
docker compose --env-file .env.compose up -d --wait db
docker compose --env-file .env.compose exec -T db psql -v ON_ERROR_STOP=1 -U postgres -d foodstock -f /foodstock/migrations/003_write_off_product_snapshot.sql
docker compose --env-file .env.compose up --build --wait
```

Остановка с сохранением данных.

```sh
docker compose --env-file .env.compose down
```

## Демонстрация

1. Зарегистрируйтесь, войдите и добавьте покупку двух продуктов с ценой и сроком годности. Покупка появится в истории, а партии в холодильнике.
2. Создайте рецепт с этими продуктами и пересчитайте ингредиенты на две порции. Подтвердите готовку и сравните остатки и фактическую стоимость с предпросмотром.
3. Спишите часть партии и проверьте историю. Отмените списание, чтобы убедиться, что остаток восстановился.
4. Откройте расходы, потребление, потери и рейтинг продуктов. Дневные расходы отражают изменения сразу, месячный отчёт обновляется примерно раз в минуту.

[ER-диаграмма](ER.pdf), [модель и проверка БД](docs/database.md), [запуск фронтенда для разработки](frontend/docs/запуск.md).

## Тесты

Запускайте их на отдельной чистой базе. Если обычный проект запущен, сначала остановите его или задайте тестовому проекту другие порты через `FOODSTOCK_FRONTEND_PORT` и `FOODSTOCK_API_PORT`.

```sh
docker compose --env-file .env.compose -p foodstock-check up --build --wait
docker compose --env-file .env.compose -p foodstock-check exec -T db psql -v ON_ERROR_STOP=1 -U postgres -d foodstock -f /foodstock/database/tests/run.psql
docker compose --env-file .env.compose -p foodstock-check run --rm api-tests
docker compose --env-file .env.compose -p foodstock-check down -v
```
