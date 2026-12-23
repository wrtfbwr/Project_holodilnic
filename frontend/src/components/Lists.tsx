import { useEffect, useState } from "react";
import { Product, request } from "../api/api";
import "../styles/lists.css";
export const money = (n: string | number | null) =>
  n == null
    ? "Цена неизвестна"
    : Number(n).toLocaleString("ru", { style: "currency", currency: "RUB" });
export type Costs = {
  total_cost: string | null;
  known_cost: string | null;
  loss?: string | null;
  per_portion?: string | null;
};
export function costs(c: Costs, kind: "cook" | "loss" | "use") {
  return [
    "Стоимость · " + money(c.total_cost),
    c.known_cost != null && c.total_cost == null
      ? "Известная часть · " + money(c.known_cost)
      : "",
    kind === "cook"
      ? "За порцию · " + money(c.per_portion ?? null)
      : kind === "loss"
        ? "Потери · " + money(c.loss ?? null)
        : "",
  ]
    .filter(Boolean)
    .join(" · ");
}
export const nextDay = (s: string) =>
  new Date(Date.parse(s) + 86400000).toISOString().slice(0, 10);
export function isCalendarDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value < "0001-01-01")
    return false;
  const time = Date.parse(value);
  return (
    Number.isFinite(time) &&
    new Date(time).toISOString().slice(0, 10) === value
  );
}
export function useList<T>(
  path: string,
  params: Record<string, string | number | undefined>,
  version: string | number = 0,
  limit = 12,
) {
  const key =
    path +
    "?" +
    new URLSearchParams(
      Object.entries(params)
        .filter(([, v]) => v !== undefined && v !== "")
        .map(([k, v]) => [k, String(v)]),
    );
  const [position, move] = useState({ key, offset: 0 });
  const offset = position.key === key ? position.offset : 0;
  const [result, set] = useState<{
    items: T[];
    total: number;
    as_of_date?: string;
    total_known_loss?: string;
    total_unknown_lines?: number;
  }>();
  const [error, fail] = useState(""),
    [retry, again] = useState(0);
  const url = key + "&limit=" + limit + "&offset=" + offset;
  const token = url + "#" + version + "-" + retry;
  const [loaded, mark] = useState("");
  useEffect(() => {
    let active = true;
    if (position.key !== key) move({ key, offset: 0 });
    if (!path) return;
    const controller = new AbortController();
    const timer = setTimeout(
      () =>
        request<NonNullable<typeof result>>(
          url,
          undefined,
          "GET",
          controller.signal,
        )
          .then((r) => {
            if (!active) return;
            if (offset && offset >= r.total) {
              move({ key, offset: 0 });
              return;
            }
            set(r);
            fail("");
            mark(token);
          })
          .catch((e) => {
            if (active) {
              fail(e.message);
              set(undefined);
              mark(token);
            }
          }),
      params.q ? 250 : 0,
    );
    return () => {
      active = false;
      clearTimeout(timer);
      controller.abort();
    };
  }, [token]);
  const data = loaded === token ? result : undefined;
  const total = data?.total || 0;
  const pager =
    total > limit ? (
      <div className="listPager">
        <button
          type="button"
          disabled={!offset}
          onClick={() => move({ key, offset: offset - limit })}
        >
          Назад
        </button>
        {offset + 1}–{offset + data!.items.length} из {total}
        <button
          type="button"
          disabled={offset + limit >= total}
          onClick={() => move({ key, offset: offset + limit })}
        >
          Далее
        </button>
      </div>
    ) : null;
  const pending = !path ? null : loaded !== token ? (
    <p role="status">Загрузка…</p>
  ) : error ? (
    <div role="alert">
      {error}
      <button type="button" onClick={() => again(retry + 1)}>
        Повторить
      </button>
    </div>
  ) : null;
  return { data, items: data?.items || [], pager, pending, total };
}
export function ProductSearch({
  value,
  choose,
}: {
  value?: Product;
  choose: (p?: Product) => void;
}) {
  const [q, set] = useState("");
  const list = useList<Product>(
    value || !q.trim() ? "" : "/products",
    { q },
    0,
    6,
  );
  return value ? (
    <button
      className="chosen"
      type="button"
      onClick={() => {
        choose();
        set("");
      }}
    >
      {value.name} ×
    </button>
  ) : (
    <div className="lookup">
      <input
        placeholder="Найти продукт"
        aria-label="Найти продукт"
        maxLength={128}
        value={q}
        onChange={(e) => set(e.target.value)}
      />
      {q.trim() && (
        <div>
          {list.pending ||
            (!list.total
              ? "Нет совпадений"
              : list.items.map((p) => (
                  <button key={p.id} type="button" onClick={() => choose(p)}>
                    {p.name} · {p.unit}
                  </button>
                )))}
          {list.pager}
        </div>
      )}
    </div>
  );
}
