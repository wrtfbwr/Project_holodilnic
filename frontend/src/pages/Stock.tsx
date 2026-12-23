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
import { useState } from "react";
import { Batch, Product, Category } from "../api/api";
import { useList } from "../components/Lists";
import { Search, ChevronRight } from "lucide-react";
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
      )?.name || "";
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
export type Summary = {
  product_id: number;
  product_name: string;
  unit: string;
  remaining_qty: string;
  valid_qty: string;
  expired_qty: string;
  unknown_qty: string;
  batch_count: number;
};
export function Stock({
  version,
  categories,
  show,
}: {
  version: number;
  categories: Category[];
  show: (id: number) => void;
}) {
  const [q, search] = useState(""),
    [category, filter] = useState(""),
    [tab, choose] = useState(0);
  const now = new Date().toLocaleDateString("sv-SE", {
    timeZone: "Europe/Moscow",
  });
  const soon = new Date(Date.parse(now) + 172800000).toISOString().slice(0, 10);
  const list = useList<Summary>(
    "/fridge/products",
    {
      q: q.trim(),
      category_id: category,
      expiry_status: ["", "valid", "expired", "unknown"][tab],
      expires_by: tab === 1 ? soon : "",
    },
    version,
  );
  return (
    <article>
      <div className="tools">
        <label>
          <Search />
          <input
            placeholder="Найти продукт"
            type="search"
            maxLength={128}
            value={q}
            onChange={(e) => search(e.target.value)}
          />
        </label>
        <label className="sorting">
          <select
            aria-label="Категория"
            value={category}
            onChange={(e) => filter(e.target.value)}
          >
            <option value="">Все категории</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="filters">
        {["Все", "Скоро истекает", "Просрочено", "Без срока"].map((t, i) => (
          <button
            key={i}
            className={tab === i ? "primary" : ""}
            onClick={() => choose(i)}
          >
            {t}
          </button>
        ))}
      </div>
      {tab !== 0 && (
        <p>
          {tab === 1
            ? "Годные партии до " +
              soon.split("-").reverse().join(".") +
              " включительно. "
            : ""}
          Показаны только выбранные партии. Полный остаток — в карточке.
        </p>
      )}
      {list.pending ||
        (!list.total ? (
          <div className="empty">
            {q || category || tab
              ? "Нет подходящих партий"
              : "Холодильник пуст"}
            <button
              onClick={() => {
                choose(0);
                filter("");
                search("");
              }}
            >
              Сбросить фильтры
            </button>
          </div>
        ) : (
          <>
            <small className="row">
              <span>Продукт · А–Я</span>
              <span>{tab ? "Выбрано" : "Остаток"}</span>
              <span>Срок годности</span>
            </small>
            {list.items.map((p) => (
              <button
                key={p.product_id}
                className="row"
                onClick={() => show(p.product_id)}
              >
                <strong>
                  <i>{icons[p.product_name] || "🍽️"}</i>
                  <div>
                    {p.product_name}
                    <sub>Партий · {p.batch_count}</sub>
                  </div>
                </strong>
                <span>
                  {p.remaining_qty} {p.unit}
                </span>
                <div>
                  {Number(p.expired_qty) > 0 && (
                    <div className="pill red">
                      {p.expired_qty} {p.unit} просрочено
                    </div>
                  )}
                  {Number(p.valid_qty) > 0 && (
                    <div className={"pill " + (tab === 1 ? "yellow" : "green")}>
                      {p.valid_qty} {p.unit} годно
                    </div>
                  )}
                  {Number(p.unknown_qty) > 0 && (
                    <div className="pill gray">
                      {p.unknown_qty} {p.unit} без даты
                    </div>
                  )}
                </div>
                <ChevronRight />
              </button>
            ))}
            {list.pager}
          </>
        ))}
    </article>
  );
}
