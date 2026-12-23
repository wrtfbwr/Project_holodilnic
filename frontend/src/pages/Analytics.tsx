import {
  useList,
  ProductSearch,
  money,
  isCalendarDate,
} from "../components/Lists";
import type { Product, Category } from "../api/api";
import { useEffect, useState } from "react";
import { ShoppingBasket, RefreshCw } from "lucide-react";
import { request } from "../api/api";
import "../styles/analytics.css";

type Line = {
  day: string;
  name: string;
  value: number;
};
type Spending = {
  category_name: string;
  spent: string;
} & ({ month: string } | { day: string });
type Data = { rows: Line[] | null; spent: number };
async function reports(
  params: string,
  monthly: boolean,
  signal: AbortSignal,
): Promise<Data> {
  const rows: Line[] = [];
  let expected: number | undefined;
  for (;;) {
    const page = await request<{
      items: Spending[];
      total: number;
      total_spent: string;
    }>(
      (monthly ? "/reports/monthly-spending?" : "/reports/spending?") +
        params +
        "&limit=100&offset=" +
        rows.length,
      undefined,
      "GET",
      signal,
    );
    if (page.total > 2000)
      return { rows: null, spent: Number(page.total_spent) };
    if (expected !== undefined && expected !== page.total)
      throw Error("Отчёт изменился. Обновите данные.");
    expected = page.total;
    rows.push(
      ...page.items.map((i) => ({
        day: "month" in i ? i.month : i.day,
        name: i.category_name,
        value: Number(i.spent),
      })),
    );
    if (rows.length >= page.total)
      return { rows, spent: Number(page.total_spent) };
    if (!page.items.length) throw Error("Отчёт изменился. Обновите данные.");
  }
}
const shift = (day: string, n: number) =>
  new Date(Date.parse(day) + n * 86400000).toISOString().slice(0, 10);
const fmt = (n: number) =>
  n.toLocaleString("ru-RU", { maximumFractionDigits: 2 }) + " ₽";
const sum = (list: Line[]) => list.reduce((s, i) => s + i.value, 0);
export function Analytics({ userId }: { userId: number }) {
  const today = new Date().toLocaleDateString("sv-SE", {
    timeZone: "Europe/Moscow",
  });
  const [from, start] = useState(shift(today, -29)),
    [to, end] = useState(today),
    [mine, scope] = useState(false);
  const [version, reload] = useState(0),
    [data, set] = useState<Data>(),
    [error, fail] = useState("");
  const [tab, choose] = useState(0),
    [monthly, mode] = useState(false),
    [category, filter] = useState("");

  const [options, store] = useState<Category[]>([]);
  useEffect(() => {
    request<Category[]>("/categories")
      .then(store)
      .catch(() => store([]));
  }, [version]);
  const lastAllowedDate = monthly ? "9999-11-30" : "9999-12-30";
  const valid =
    isCalendarDate(from) &&
    isCalendarDate(to) &&
    from <= to &&
    to <= lastAllowedDate;
  const first = monthly ? from.slice(0, 7) + "-01" : from;
  const until = valid
    ? monthly
      ? shift(to.slice(0, 7) + "-01", 32).slice(0, 7) + "-01"
      : shift(to, 1)
    : "";
  useEffect(() => {
    let active = true;
    set(undefined);
    fail("");
    if (!valid || tab) return;
    const params = new URLSearchParams({
      date_from: first,
      date_to: until,
    });
    if (mine) params.set("user_id", String(userId));
    if (category) params.set("category_id", category);
    const controller = new AbortController();
    const timer = setTimeout(
      () =>
        reports(params.toString(), monthly, controller.signal)
          .then((d) => {
            if (active) set(d);
          })
          .catch((e) => {
            if (active) fail(e.message);
          }),
      200,
    );
    return () => {
      clearTimeout(timer);
      controller.abort();
      active = false;
    };
  }, [first, until, mine, userId, version, valid, tab, monthly, category]);
  return (
    <main className="analytics">
      <section>
        <h1>Аналитика</h1>
        <button className="primary" onClick={() => reload(version + 1)}>
          <RefreshCw />
          Обновить
        </button>
      </section>
      <div className="filters reportRows">
        {["Расходы", "Потребление", "Потери", "Популярные продукты"].map(
          (t, i) => (
            <button
              key={i}
              className={tab === i ? "primary" : ""}
              onClick={() => {
                choose(i);
                mode(false);
              }}
            >
              {t}
            </button>
          ),
        )}
      </div>
      <div className="reportControls">
        <div className="filters">
          {[7, 30, 365].map((n) => (
            <button
              key={n}
              className={
                from === shift(today, 1 - n) && to === today ? "primary" : ""
              }
              onClick={() => {
                start(shift(today, 1 - n));
                end(today);
              }}
            >
              {n} дней
            </button>
          ))}
        </div>
        <label>
          С
          <input
            type="date"
            min="0001-01-01"
            max={lastAllowedDate}
            value={from}
            onChange={(e) => start(e.target.value)}
          />
        </label>
        <label>
          По
          <input
            type="date"
            min="0001-01-01"
            max={lastAllowedDate}
            value={to}
            onChange={(e) => end(e.target.value)}
          />
        </label>
        <select
          aria-label="Участники"
          value={mine ? "me" : "all"}
          onChange={(e) => scope(e.target.value === "me")}
        >
          <option value="all">Все участники</option>
          <option value="me">Только я</option>
        </select>
      </div>
      {!tab && (
        <div className="extraFilters reportRows">
          <select
            aria-label="Режим расходов"
            value={Number(monthly)}
            onChange={(e) => mode(!!+e.target.value)}
          >
            <option value="0">За период</option>
            <option value="1">По месяцам</option>
          </select>
          <select
            aria-label="Категория"
            value={category}
            onChange={(e) => filter(e.target.value)}
          >
            <option value="">Все категории</option>
            {options.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
          {monthly && (
            <span>
              Выбранные месяцы включаются целиком. Обновление может занять около
              минуты.
            </span>
          )}
        </div>
      )}
      {!valid ? (
        <p role="alert">Проверьте даты и порядок начала и конца периода.</p>
      ) : tab ? (
        <ProductsReport
          key={tab}
          tab={tab}
          from={from}
          to={until}
          user={mine ? userId : undefined}
          version={version}
        />
      ) : error ? (
        <p role="alert">{error} · Проверьте фильтры и повторите загрузку.</p>
      ) : !data ? (
        <p role="status">Загружаем расходы…</p>
      ) : (
        <>
          <section className="metrics">
            <span>
              <ShoppingBasket />
              Расходы за период
            </span>
            <strong>{fmt(data.spent)}</strong>
          </section>
          {data.rows ? (
            <Charts
              key={version + "-" + from + to + mine + monthly + category}
              monthly={monthly}
              rows={data.rows}
              from={first}
              to={shift(until, -1)}
            />
          ) : (
            <article>
              Сократите период или выберите категорию, чтобы построить график.
              График строится по отчётам до 2 000 строк.
            </article>
          )}
        </>
      )}
    </main>
  );
}
function Charts({
  monthly,
  rows,
  from,
  to,
}: {
  monthly: boolean;
  rows: Line[];
  from: string;
  to: string;
}) {
  const [selected, select] = useState("");
  if (!rows.length)
    return (
      <article className="empty noReport">За этот период покупок нет.</article>
    );
  const days = (Date.parse(to) - Date.parse(from)) / 86400000 + 1;
  const size = !monthly && days <= 45 ? 10 : days <= 1096 ? 7 : 4;
  const key = (d: string) => d.slice(0, size);
  const label = (d: string) =>
    size === 10
      ? d.split("-").reverse().join(".")
      : size === 7
        ? new Date(d + "-01").toLocaleDateString("ru", {
            month: "short",
            year: "numeric",
            timeZone: "UTC",
          })
        : d;
  const buckets = new Map<string, number>();
  if (size !== 4)
    for (let d = from; d <= to; d = shift(d, 1)) buckets.set(key(d), 0);
  for (const r of rows)
    buckets.set(key(r.day), (buckets.get(key(r.day)) || 0) + r.value);
  const values = [...buckets].sort(([a], [b]) => a.localeCompare(b));
  const peak = Math.max(...values.map(([, v]) => v));
  const subset = selected ? rows.filter((r) => key(r.day) === selected) : rows;
  const groups = new Map<string, Line[]>();
  for (const r of subset) {
    if (!groups.has(r.name)) groups.set(r.name, []);
    groups.get(r.name)!.push(r);
  }
  const ranked = [...groups].sort((a, b) => sum(b[1]) - sum(a[1]));
  const dates = values.map(([d]) => d);
  return (
    <>
      <article className="trend">
        <section>
          <h2>
            Расходы{" "}
            {size === 10 ? "по дням" : size === 7 ? "по месяцам" : "по годам"}
          </h2>
        </section>
        <section className="caption">
          {selected
            ? label(selected) + " · " + fmt(buckets.get(selected)!)
            : "Максимум за " +
              (size === 10 ? "день" : size === 7 ? "месяц" : "год") +
              " · " +
              fmt(peak)}
          {selected && <button onClick={() => select("")}>Весь период</button>}
        </section>
        <div className="bars">
          {values.map(([d, v]) => (
            <button
              key={d}
              title={label(d) + " · " + fmt(v)}
              aria-label={label(d) + " · " + fmt(v)}
              aria-pressed={selected === d}
              onClick={() => select(selected === d ? "" : d)}
            >
              <span
                style={{
                  height: peak ? (v / peak) * 100 + "%" : "0%",
                  background: !v ? "#dce4da" : undefined,
                }}
              />
            </button>
          ))}
        </div>
        <section className="ticks">
          <span>{label(dates[0])}</span>
          {dates.length > 2 && (
            <span>{label(dates[Math.floor(dates.length / 2)])}</span>
          )}
          {dates.length > 1 && <span>{label(dates[dates.length - 1])}</span>}
        </section>
        <p>Выберите столбец, чтобы посмотреть разбивку за этот период.</p>
      </article>
      <article className="breakdown">
        <h2>По категориям</h2>
        {!ranked.length && <p>Нет операций</p>}
        {ranked.map(([name, items]) => (
          <div key={name}>
            <section>
              <span>{name}</span>
              <b>{fmt(sum(items))}</b>
            </section>
            <div>
              <span
                style={{
                  width: (100 * sum(items)) / (sum(ranked[0][1]) || 1) + "%",
                }}
              />
            </div>
          </div>
        ))}
      </article>
    </>
  );
}

type ReportProduct = {
  product_id: number;
  product_name: string;
  unit: string;
};
type ConsumptionRow = ReportProduct & {
  day: string;
  used_qty: string;
};
type LossRow = ReportProduct & {
  day: string;
  user_id: number;
  display_name: string | null;
  lost_qty: string;
  known_loss: string;
  product_known_loss: string;
  product_unknown_lines: number;
  unknown_lines: number;
};
type RankingRow = ReportProduct & {
  used_qty: string;
  events: number;
  popularity_rank: number;
};
type ReportRow = ConsumptionRow | LossRow | RankingRow;
const isLoss = (row: ReportRow): row is LossRow => "lost_qty" in row;
const isRanked = (row: ReportRow): row is RankingRow => "events" in row;
const isConsumption = (row: ReportRow): row is ConsumptionRow =>
  !isLoss(row) && !isRanked(row);
function ProductsReport({
  tab,
  from,
  to,
  user,
  version,
}: {
  tab: number;
  from: string;
  to: string;
  user?: number;
  version: number;
}) {
  const [product, set] = useState<Product>(),
    [min, change] = useState("1");
  const list = useList<ReportRow>(
    "/reports/" + ["", "consumption", "losses", "product-ranking"][tab],
    {
      date_from: from,
      date_to: to,
      user_id: user,
      product_id: product?.id,
      min_events: tab === 3 ? min : undefined,
    },
    version,
  );
  return (
    <article className="reportRows">
      <div className="extraFilters">
        <ProductSearch value={product} choose={set} />
        {tab === 3 && (
          <label>
            Минимум событий
            <input
              type="number"
              min="1"
              value={min}
              onChange={(e) => change(e.target.value)}
            />
          </label>
        )}
      </div>
      {list.pending ||
        (!list.total ? (
          <p>Нет данных за период</p>
        ) : (
          <>
            {tab === 2 && (
              <p className="costNote">
                За весь период · Известная стоимость потерь ·{" "}
                {money(list.data!.total_known_loss!)} · Без цены ·{" "}
                {list.data!.total_unknown_lines} поз.
              </p>
            )}
            {tab === 1 ? (
              product ? (
                <DailyUsage
                  key={[from, to, user, product.id, version].join("/")}
                  from={from}
                  to={to}
                  product={product}
                  user={user}
                  rows={list.items.filter(isConsumption)}
                  total={list.total}
                />
              ) : (
                <p>Выберите продукт, чтобы увидеть его потребление по дням.</p>
              )
            ) : (
              <Comparison
                rows={list.items}
                ranking={tab === 3}
                partial={list.total > list.items.length}
              />
            )}
            <h3>Подробности</h3>
            {list.items.map((r) => (
              <section
                key={
                  isRanked(r)
                    ? r.product_id
                    : [r.day, r.product_id, isLoss(r) ? r.user_id : ""].join(":")
                }
              >
                <div>
                  {isRanked(r) ? "№" + r.popularity_rank + " · " : ""}
                  {r.product_name}
                  <sub>
                    {isRanked(r)
                      ? "Событий употребления · " + r.events
                      : r.day.split("-").reverse().join(".") +
                        (isLoss(r) && r.display_name ? " · " + r.display_name : "")}
                  </sub>
                </div>
                <b>
                  {Number(isLoss(r) ? r.lost_qty : r.used_qty)} {r.unit}
                </b>
                {isLoss(r) && (
                  <span>
                    {r.unknown_lines
                      ? (Number(r.known_loss) > 0
                          ? "Известно " + money(r.known_loss) + " · "
                          : "") +
                        "Без цены: " +
                        r.unknown_lines +
                        " поз."
                      : money(r.known_loss)}
                  </span>
                )}
              </section>
            ))}
            {list.pager}
          </>
        ))}
    </article>
  );
}

function Comparison({
  rows,
  ranking,
  partial,
}: {
  rows: ReportRow[];
  ranking: boolean;
  partial: boolean;
}) {
  const points = ranking
    ? rows.filter(isRanked).map((r) => ({
        id: r.product_id,
        name: "№" + r.popularity_rank + " · " + r.product_name,
        value: r.events,
        detail: r.events + " соб. · " + r.used_qty + " " + r.unit,
      }))
    : lossPoints(rows.filter(isLoss));
  const max = Math.max(...points.map((p) => p.value));
  return (
    <div className="comparison">
      <h2>
        {ranking
          ? "Число событий употребления"
          : "Известная стоимость потерь, ₽"}
      </h2>
      <p>
        {partial ? "Показаны продукты текущей страницы. " : ""}
        {ranking
          ? "Места по всему отчёту"
          : "Суммы по продуктам за весь период округлены отдельно от общего итога"}
      </p>
      {points.map((p) => (
        <div className="compareLine" key={p.id}>
          <div>
            <span>{p.name}</span>
            <strong>{p.detail}</strong>
          </div>
          {p.value > 0 && (
            <div className="track">
              <div style={{ width: (100 * p.value) / max + "%" }} />
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
function lossPoints(rows: LossRow[]) {
  const byProduct = new Map(rows.map((row) => [row.product_id, row]));
  return Array.from(byProduct.values(), (row) => ({
    id: row.product_id,
    name: row.product_name,
    value: Number(row.product_known_loss),
    detail:
      money(row.product_known_loss) +
      (row.product_unknown_lines
        ? " · Без цены: " + row.product_unknown_lines + " поз."
        : ""),
  })).sort((a, b) => b.value - a.value);
}
function DailyUsage({
  rows,
  total,
  product,
  user,
  from,
  to,
}: {
  rows: ConsumptionRow[];
  total: number;
  product: Product;
  user?: number;
  from: string;
  to: string;
}) {
  const days = (Date.parse(to) - Date.parse(from)) / 86400000;
  const [all, set] = useState<ConsumptionRow[]>();
  const [error, fail] = useState("");
  const [picked, pick] = useState("");
  const partial = total > rows.length;
  useEffect(() => {
    if (!partial || days > 366 || total > 366) return;
    let active = true;
    const controller = new AbortController();
    async function load() {
      const params = new URLSearchParams({
        date_from: from,
        date_to: to,
        product_id: String(product.id),
      });
      if (user) params.set("user_id", String(user));
      const points: ConsumptionRow[] = [];
      for (let offset = 0; offset < total; offset += 100) {
        const page = await request<{ items: ConsumptionRow[]; total: number }>(
          "/reports/consumption?" + params + "&limit=100&offset=" + offset,
          undefined,
          "GET",
          controller.signal,
        );
        if (!active) return;
        if (
          page.total !== total ||
          page.items.length !== Math.min(total - offset, 100)
        )
          throw Error("Отчёт изменился. Обновите данные.");
        points.push(...page.items);
      }
      set(points);
    }
    load().catch((e) => {
      if (active) fail(e.message);
    });
    return () => {
      active = false;
      controller.abort();
    };
  }, [from, to, user, product.id, partial, total, days]);
  if (days > 366 || total > 366)
    return (
      <p>
        Для дневного графика выберите период до 366 дней. Список доступен за
        весь период.
      </p>
    );
  if (error) return <p role="alert">{error} Нажмите «Обновить».</p>;
  const data = partial ? all : rows;
  if (!data) return <p role="status">Загружаем график за весь период…</p>;
  const amounts = new Map(data.map((r) => [r.day, Number(r.used_qty)]));
  const peak = Math.max(...amounts.values(), 0);
  const dates = Array.from({ length: days }, (_, i) => shift(from, i));
  const dateLabel = (day: string) => day.split("-").reverse().join(".");
  const label = (day: string) =>
    dateLabel(day) + " · " + (amounts.get(day) ?? 0) + " " + product.unit;
  return (
    <div className="comparison">
      <h2>
        {product.name} · Потребление по дням, {product.unit}
      </h2>
      <p aria-live="polite">
        {picked
          ? label(picked)
          : "За весь период · Максимум за день " + peak + " " + product.unit}
      </p>
      <div className="dailyScroll">
        <div className="dailyPlot" style={{ minWidth: days * 23 }}>
          {dates.map((d, i) => {
            const amount = amounts.get(d) ?? 0;
            return (
              <button
                key={d}
                title={label(d)}
                aria-label={label(d)}
                aria-pressed={picked === d}
                onClick={() => pick(d === picked ? "" : d)}
              >
                <span
                  style={{ height: peak ? (amount / peak) * 100 + "%" : 0 }}
                />
                {i % 3 === 0 && <small>{dateLabel(d).slice(0, 5)}</small>}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
