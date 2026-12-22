import { useEffect, useState } from "react";
import { ShoppingBasket, Utensils, Trash2, RefreshCw } from "lucide-react";
import { request } from "../api/api";
import "../styles/analytics.css";

type Line = {
  day: string;
  name: string;
  value: number;
  unit: string;
  quantity?: number;
  measure?: string;
  unknown?: number;
};
type Spending = { day: string; category_name: string; spent: string };
type Used = {
  day: string;
  product_name: string;
  unit: string;
  used_qty: string;
};
type Loss = Omit<Used, "used_qty"> & {
  lost_qty: string;
  known_loss: string;
  unknown_lines: number;
};
type Page<T> = {
  items: T[];
  total: number;
  total_spent?: string;
  total_known_loss?: string;
  total_unknown_lines?: number;
};
async function report<T>(path: string, params: string) {
  const items: T[] = [];
  for (;;) {
    const page = await request<Page<T>>(
      "/reports/" + path + "?" + params + "&limit=100&offset=" + items.length,
    );
    items.push(...page.items);
    if (items.length >= page.total) return { ...page, items };
    if (!page.items.length) throw Error("Отчёт изменился. Обновите данные.");
  }
}
async function reports(params: string) {
  const [money, used, lost] = await Promise.all([
    report<Spending>("spending", params),
    report<Used>("consumption", params),
    report<Loss>("losses", params),
  ]);
  const rows: Line[][] = [
    money.items.map((i) => ({
      day: i.day,
      name: i.category_name,
      value: Number(i.spent),
      unit: "₽",
    })),
    used.items.map((i) => ({
      day: i.day,
      name: i.product_name,
      value: Number(i.used_qty),
      unit: i.unit,
    })),
    lost.items.map((i) => ({
      day: i.day,
      name: i.product_name,
      value: Number(i.known_loss),
      unit: "₽",
      quantity: Number(i.lost_qty),
      measure: i.unit,
      unknown: i.unknown_lines,
    })),
  ];
  return {
    rows,
    spent: Number(money.total_spent),
    loss: Number(lost.total_known_loss),
    unknown: lost.total_unknown_lines || 0,
  };
}
type Data = Awaited<ReturnType<typeof reports>>;
const shift = (day: string, n: number) =>
  new Date(Date.parse(day) + n * 86400000).toISOString().slice(0, 10);
const fmt = (n: number, u: string) =>
  n.toLocaleString("ru-RU", { maximumFractionDigits: u === "₽" ? 2 : 3 }) +
  " " +
  u;
const sum = (list: Line[]) => list.reduce((s, i) => s + i.value, 0);
const labels = ["Расходы", "Потребление", "Потери"];
const units = ["г", "мл", "шт"];
export function Analytics({ userId }: { userId: number }) {
  const today = new Date().toLocaleDateString("sv-SE", {
    timeZone: "Europe/Moscow",
  });
  const [from, start] = useState(shift(today, -29)),
    [to, end] = useState(today),
    [mine, scope] = useState(false);
  const [version, reload] = useState(0),
    [data, set] = useState<Data>(),
    [error, fail] = useState(""),
    [tab, choose] = useState(0);
  const valid =
    from && to && from <= to && from >= "0001-01-01" && to <= "9999-12-30";
  useEffect(() => {
    let active = true;
    set(undefined);
    fail("");
    if (!valid) return;
    const params = new URLSearchParams({
      date_from: from,
      date_to: shift(to, 1),
    });
    if (mine) params.set("user_id", String(userId));
    reports(params.toString())
      .then((d) => {
        if (active) set(d);
      })
      .catch((e) => {
        if (active) fail(e.message);
      });
    return () => {
      active = false;
    };
  }, [from, to, mine, userId, version, valid]);
  const amounts =
    data &&
    units
      .filter((u) => data.rows[1].some((r) => r.unit === u))
      .map((u) => fmt(sum(data.rows[1].filter((r) => r.unit === u)), u));
  return (
    <main className="analytics">
      <section>
        <h1>Аналитика</h1>
        <button className="primary" onClick={() => reload(version + 1)}>
          <RefreshCw />
          Обновить
        </button>
      </section>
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
      {!valid ? (
        <p role="alert">Укажите начало и конец периода в правильном порядке.</p>
      ) : error ? (
        <p role="alert">{error} · Попробуйте обновить данные.</p>
      ) : !data ? (
        <p role="status">Загружаем отчёты…</p>
      ) : (
        <>
          <div className="metrics">
            {[ShoppingBasket, Utensils, Trash2].map((Icon, i) => (
              <button
                key={i}
                aria-pressed={tab === i}
                onClick={() => choose(i)}
              >
                <span>
                  <Icon />
                  {labels[i]}
                </span>
                <strong>
                  {i === 0
                    ? fmt(data.spent, "₽")
                    : i === 1
                      ? amounts?.join(" · ") || "Нет данных"
                      : fmt(data.loss, "₽")}
                </strong>
                <span>
                  {i === 0
                    ? "Сумма покупок"
                    : i === 1
                      ? "Приготовлено и съедено"
                      : data.unknown
                        ? "Без цены: " + data.unknown + " поз."
                        : "Стоимость потерь"}
                </span>
              </button>
            ))}
          </div>
          <Charts
            key={tab + "-" + version + "-" + from + to + mine}
            tab={tab}
            source={data.rows[tab]}
            from={from}
            to={to}
          />
        </>
      )}
    </main>
  );
}
function Charts({
  tab,
  source,
  from,
  to,
}: {
  tab: number;
  source: Line[];
  from: string;
  to: string;
}) {
  const [unit, change] = useState(
    units.find((u) => source.some((r) => r.unit === u)) || "г",
  );
  const [selected, select] = useState("");
  if (!source.length)
    return (
      <article className="empty noReport">
        За этот период данных нет. Выберите другой период или показатель.
      </article>
    );
  const rows = source.filter((r) => tab !== 1 || r.unit === unit);
  const days = (Date.parse(to) - Date.parse(from)) / 86400000 + 1;
  const size = days <= 45 ? 10 : days <= 1096 ? 7 : 4;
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
  const measure = tab === 1 ? unit : "₽";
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
            {labels[tab]}{" "}
            {size === 10 ? "по дням" : size === 7 ? "по месяцам" : "по годам"}
          </h2>
          {tab === 1 && (
            <div className="filters">
              {units
                .filter((u) => source.some((r) => r.unit === u))
                .map((u) => (
                  <button
                    key={u}
                    className={unit === u ? "primary" : ""}
                    onClick={() => {
                      change(u);
                      select("");
                    }}
                  >
                    {u}
                  </button>
                ))}
            </div>
          )}
        </section>
        <section className="caption">
          {selected
            ? label(selected) + " · " + fmt(buckets.get(selected)!, measure)
            : "Максимум за " +
              (size === 10 ? "день" : size === 7 ? "месяц" : "год") +
              " · " +
              fmt(peak, measure)}
          {selected && <button onClick={() => select("")}>Весь период</button>}
        </section>
        <div className="bars">
          {values.map(([d, v]) => (
            <button
              key={d}
              title={label(d) + " · " + fmt(v, measure)}
              aria-label={label(d) + " · " + fmt(v, measure)}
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
        {tab === 2 && (
          <p>
            Показана известная стоимость. Суммы по дням округлены до копеек.
            Позиции без цены отмечены в списке.
          </p>
        )}
      </article>
      <article className="breakdown">
        <h2>{tab ? "По продуктам" : "По категориям"}</h2>
        {!ranked.length && <p>Нет операций</p>}
        {ranked.map(([name, items]) => (
          <div key={name}>
            <section>
              <span>{name}</span>
              <b>{fmt(sum(items), measure)}</b>
            </section>
            {tab === 2 && (
              <sub>
                {fmt(
                  items.reduce((s, r) => s + (r.quantity || 0), 0),
                  items[0].measure!,
                )}
                {items.some((r) => r.unknown) ? " · Есть позиции без цены" : ""}
              </sub>
            )}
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
