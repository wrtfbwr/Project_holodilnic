const icons: Record<string, string> = {
  Молоко: "🥛",
  "Сыр Гауда": "🧀",
  Бекон: "🥓",
  Тортилья: "🫓",
  Яйца: "🥚",
  Авокадо: "🥑",
  Рис: "🍚",
  Помидоры: "🍅",
};
function status(d: number) {
  if (d < 0) return "Просрочено";
  if (!d) return "Сегодня";
  if (d === 1) return "Завтра";
  if (!isFinite(d)) return "Срок не указан";

  return (
    "Ещё " +
    d +
    " " +
    (({ one: "день", few: "дня", many: "дней" } as Record<string, string>)[
      new Intl.PluralRules("ru").select(d)
    ] || "дней")
  );
}

import { useState } from "react";
import { Batch, Product, Category, normalize } from "../api/api";
import {
  Plus,
  Search,
  ChevronRight,
  Refrigerator,
  ArrowRightLeft,
  ListFilter,
} from "lucide-react";
export function groupStock(
  items: Batch[],
  date: string,
  products: Product[],
  categories: Category[],
) {
  const byId = new Map<number, Batch[]>();
  for (const b of items) {
    if (!byId.has(b.product_id)) byId.set(b.product_id, []);
    byId.get(b.product_id)!.push(b);
  }
  return Array.from(byId, ([id, batches]) => {
    const parts = batches
      .map((b) => ({
        ...b,
        d: b.expires_on
          ? (Date.parse(b.expires_on) - Date.parse(date)) / 86400000
          : Infinity,
      }))
      .sort((a, b) => a.d - b.d);
    const { product_name: name, unit, d } = parts[0];
    const category =
      categories.find(
        (c) => c.id === products.find((p) => p.id === id)?.category_id,
      )?.name || "Прочее";
    const sum = (list: typeof parts) =>
      +list.reduce((s, b) => s + Number(b.remaining_qty), 0).toFixed(3);
    return {
      id,
      name,
      unit,
      category,
      parts,
      d,
      icon: icons[name] || "🍽️",
      qty: sum(parts),
      bad: sum(parts.filter((b) => b.expiry_status === "expired")),
      soon: parts.some((b) => b.d >= 0 && b.d <= 2),
    };
  });
}
export type Group = ReturnType<typeof groupStock>[number];
function color(d: number) {
  return d < 0 ? "red" : d <= 2 ? "yellow" : isFinite(d) ? "green" : "gray";
}
export function Stock({
  groups,
  show,
  add,
}: {
  groups: Group[];
  show: (id: number) => void;
  add: () => void;
}) {
  const [query, search] = useState(""),
    [category, filter] = useState(""),
    [sort, order] = useState("expiry"),
    [tab, choose] = useState(0);
  const found = groups.filter(
    (g) =>
      (!category || category === g.category) &&
      normalize(query)
        .split(" ")
        .every((word) => normalize(g.name + " " + g.category).includes(word)),
  );
  const lists = [
    found,
    found.filter((g) => g.soon),
    found.filter((g) => g.bad),
  ];
  const rows = [...lists[tab]];
  rows.sort((a, b) =>
    sort === "expiry" ? a.d - b.d : a.name.localeCompare(b.name, "ru"),
  );
  return (
    <article>
      <div className="tools">
        <label>
          <Search />
          <input
            placeholder="Найти продукт"
            type="search"
            value={query}
            onChange={(e) => search(e.target.value)}
          />
        </label>
        <label className="sorting">
          <ArrowRightLeft />
          <select
            aria-label="Сортировка"
            value={sort}
            onChange={(e) => order(e.target.value)}
          >
            <option value="expiry">По сроку</option>
            <option value="name">По названию</option>
          </select>
        </label>
      </div>
      <div className="filters">
        {["Все", "Скоро истекает", "Просрочено"].map((t, i) => (
          <button
            key={i}
            className={tab === i ? "primary" : ""}
            onClick={() => choose(i)}
          >
            {t} <span>{lists[i].length}</span>
          </button>
        ))}
        <label className="category">
          <ListFilter />
          <select
            aria-label="Категория"
            value={category}
            onChange={(e) => filter(e.target.value)}
          >
            <option value="">Все категории</option>
            {[...new Set(groups.map((g) => g.category))].sort().map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        </label>
      </div>
      {rows.length ? (
        <>
          <small className="row">
            <span>Продукт</span>
            <span>Остаток</span>
            <span>Срок годности</span>
          </small>
          {rows.map((g) => (
            <button key={g.id} className="row" onClick={() => show(g.id)}>
              <strong>
                <i>
                  {g.icon === "🫓" ? (
                    <svg viewBox="0 0 32 32" width="80%">
                      <circle
                        cx="16"
                        cy="16"
                        r="14"
                        fill="#ffdfa0"
                        stroke="#e4b770"
                      />
                      <path
                        d="M7 17L17 7M9 22L22 9M14 25L25 14"
                        stroke="#db9c54"
                        strokeWidth="2"
                        strokeLinecap="round"
                      />
                    </svg>
                  ) : (
                    g.icon
                  )}
                </i>
                <div>
                  {g.name}
                  <sub>{g.category}</sub>
                </div>
              </strong>
              <span>
                {g.qty} {g.unit}
              </span>
              <span className={"pill " + color(g.d)}>
                ●{" "}
                {g.bad && g.bad < g.qty
                  ? g.bad + " " + g.unit + " просрочено"
                  : status(g.d)}
              </span>
              <ChevronRight />
            </button>
          ))}
        </>
      ) : (
        <div className="empty">
          <Refrigerator />
          <h2>{groups.length ? "Ничего не найдено" : "Холодильник пуст"}</h2>
          {groups.length ? (
            <button
              onClick={() => {
                search("");
                filter("");
                choose(0);
              }}
            >
              Сбросить фильтры
            </button>
          ) : (
            <button className="primary" onClick={add}>
              <Plus />
              Добавить первый продукт
            </button>
          )}
        </div>
      )}
    </article>
  );
}
