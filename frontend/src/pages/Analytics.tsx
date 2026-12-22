import { useEffect, useState } from "react";
import { ShoppingBasket, RefreshCw } from "lucide-react";
import { request } from "../api/api";
import "../styles/analytics.css";

type Line = {
  day: string;
  name: string;
  value: number;
};
type Spending = { day: string; category_name: string; spent: string };
type Data = { rows: Line[]; spent: number };
async function reports(params: string): Promise<Data> {
  const rows: Line[] = [];
  for (;;) {
    const page = await request<{
      items: Spending[];
      total: number;
      total_spent: string;
    }>("/reports/spending?" + params + "&limit=100&offset=" + rows.length);
    rows.push(
      ...page.items.map((i) => ({
        day: i.day,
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
            key={version + "-" + from + to + mine}
            rows={data.rows}
            from={from}
            to={to}
          />
        </>
      )}
    </main>
  );
}
function Charts({
  rows,
  from,
  to,
}: {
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
