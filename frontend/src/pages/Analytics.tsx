import { useList, ProductSearch, money } from "../components/Lists";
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
  month: string;
  day: string;
  category_name: string;
  spent: string;
};
type Data = { rows: Line[]; spent: number };
async function reports(params: string, monthly: boolean): Promise<Data> {
  const rows: Line[] = [];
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
    );
    rows.push(
      ...page.items.map((i) => ({
        day: monthly ? i.month : i.day,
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
  const first = monthly && from ? from.slice(0, 7) + "-01" : from;
  const until =
    monthly && to
      ? shift(to.slice(0, 7) + "-01", 32).slice(0, 7) + "-01"
      : to
        ? shift(to, 1)
        : "";
  const valid =
    from && to && from <= to && from >= "0001-01-01" && to <= "9999-12-30";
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
    reports(params.toString(), monthly)
      .then((d) => {
        if (active) set(d);
      })
      .catch((e) => {
        if (active) fail(e.message);
      });
    return () => {
      active = false;
    };
  }, [from, to, mine, userId, version, valid, tab, monthly, category]);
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
            max="9999-12-30"
            value={from}
            onChange={(e) => start(e.target.value)}
          />
        </label>
        <label>
          По
          <input
            type="date"
            min="0001-01-01"
            max="9999-12-30"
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
        <p role="alert">Укажите начало и конец периода в правильном порядке.</p>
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
        <p role="alert">{error} · Попробуйте обновить данные.</p>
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
          <Charts
            key={version + "-" + from + to + mine + monthly + category}
            monthly={monthly}
            rows={data.rows}
            from={first}
            to={shift(until, -1)}
          />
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

type ReportRow = {
  day: string;
  display_name: string;
  product_name: string;
  unit: string;
  used_qty: string;
  lost_qty: string;
  known_loss: string;
  unknown_lines: number;
  events: number;
  popularity_rank: number;
};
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
                Известная стоимость потерь ·{" "}
                {money(list.data!.total_known_loss!)} · Без цены ·{" "}
                {list.data!.total_unknown_lines} поз.
              </p>
            )}
            {list.items.map((r, i) => (
              <section key={i}>
                <div>
                  {tab === 3 ? "№" + r.popularity_rank + " · " : ""}
                  {r.product_name}
                  <sub>
                    {tab === 3
                      ? "Событий употребления · " + r.events
                      : r.day.split("-").reverse().join(".") +
                        (r.display_name ? " · " + r.display_name : "")}
                  </sub>
                </div>
                <b>
                  {Number(tab === 2 ? r.lost_qty : r.used_qty)} {r.unit}
                </b>
                {tab === 2 && (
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
