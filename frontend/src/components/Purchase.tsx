import { useList } from "./Lists";
import { useState } from "react";
import { Plus, Trash2, Search, Check } from "lucide-react";
import {
  Product,
  Category,
  ApiError,
  purchase,
  createProduct,
} from "../api/api";

const blank = () => ({
  product_id: 0,
  qty: "",
  total_cost: "",
  expires_on: "",
  comment: "",
});
const decimal = (s: string) => s.trim().replace(",", ".");
export function Purchase({
  initialId = 0,
  products,
  categories,
  created,
  saved,
  close,
  busy,
  lock,
}: {
  initialId?: number;
  products: Product[];
  categories: Category[];
  created: (p: Product) => void;
  saved: () => void;
  close: () => void;
  busy: boolean;
  lock: (v: boolean) => void;
}) {
  const [lines, setLines] = useState([{ ...blank(), product_id: initialId }]);
  const [index, select] = useState<number | null>(initialId ? null : 0);
  const [query, search] = useState(""),
    [category, filter] = useState(0),
    [unit, measure] = useState("г"),
    [creating, create] = useState(false);
  const [errors, report] = useState<Record<string, string>>({});
  const list = useList<Product>(
    index !== null && !creating ? "/products" : "",
    { q: query.trim(), category_id: category || undefined },
  );
  const matches = list.items;
  const patch = (i: number, values: Partial<ReturnType<typeof blank>>) => {
    setLines(lines.map((l, j) => (j === i ? { ...l, ...values } : l)));
    report({});
  };
  function pick(i: number | null) {
    select(i);
    search("");
    filter(0);
    create(false);
    report({});
  }
  function choose(id: number) {
    patch(index!, { product_id: id });
    pick(null);
  }
  async function submit() {
    if (busy) return;
    report({});
    if (creating) {
      if (!query.trim() || !category)
        return report({ general: "Укажите название и категорию" });
      lock(true);
      try {
        const p = await createProduct({
          name: query.trim(),
          category_id: category,
          unit,
        });
        created(p);
        choose(p.id);
      } catch (e) {
        if (e instanceof ApiError && e.status === 409) {
          create(false);
          filter(0);
          report({
            general: "Такой продукт уже есть. Выберите его из каталога.",
          });
        } else
          report({ general: (e as Error).message, ...(e as ApiError).fields });
      } finally {
        lock(false);
      }
      return;
    }
    if (index !== null) {
      if (list.total === 1) {
        created(matches[0]);
        choose(matches[0].id);
      }
      return;
    }
    const issues: Record<string, string> = {};
    const items = lines.map((l, i) => {
      const unit = products.find((p) => p.id === l.product_id)?.unit;
      const qty = decimal(l.qty),
        total_cost = decimal(l.total_cost);
      const key = "items." + i + ".";
      if (!unit) issues[key + "product_id"] = "Выберите продукт";
      if (
        !/^\d{1,11}(\.\d{1,3})?$/.test(qty) ||
        Number(qty) <= 0 ||
        (unit === "шт" && !Number.isInteger(Number(qty)))
      )
        issues[key + "qty"] =
          unit === "шт"
            ? "Нужно целое число больше нуля"
            : "Больше нуля, до 3 знаков после запятой";
      if (!/^\d{1,12}(\.\d{1,2})?$/.test(total_cost))
        issues[key + "total_cost"] = "Введите сумму в рублях и копейках";
      return {
        product_id: l.product_id,
        qty,
        total_cost,
        expires_on: l.expires_on || null,
        ...(l.comment.trim() ? { comment: l.comment.trim() } : {}),
      };
    });
    if (Object.keys(issues).length) return report(issues);
    lock(true);
    try {
      await purchase(items);
      saved();
    } catch (e) {
      report({ general: (e as Error).message, ...(e as ApiError).fields });
    } finally {
      lock(false);
    }
  }
  const categoriesList = (
    <select
      aria-label="Категория"
      value={category}
      onChange={(e) => filter(+e.target.value)}
    >
      <option value={0}>
        {creating ? "Выберите категорию" : "Все категории"}
      </option>
      {categories.map((c) => (
        <option key={c.id} value={c.id}>
          {c.name}
        </option>
      ))}
    </select>
  );
  return (
    <form
      className="purchase"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <fieldset disabled={busy}>
        {index !== null ? (
          <div className="picker">
            <strong>
              {creating
                ? "Новая карточка продукта"
                : "Каталог продуктов · " + list.total}
            </strong>
            <label>
              <Search />
              <input
                autoFocus
                aria-label="Название продукта"
                placeholder="Найти продукт"
                value={query}
                onChange={(e) => search(e.target.value)}
              />
            </label>
            {categoriesList}
            {creating ? (
              <>
                <label>
                  Единица измерения
                  <select
                    value={unit}
                    onChange={(e) => measure(e.target.value)}
                  >
                    {["г", "мл", "шт"].map((u) => (
                      <option key={u}>{u}</option>
                    ))}
                  </select>
                </label>
                <p>Карточка сохранится в каталоге отдельно от покупки.</p>
              </>
            ) : (
              <>
                <div className="matches" key={query + category}>
                  {matches.map((p) => (
                    <button
                      type="button"
                      key={p.id}
                      onClick={() => {
                        created(p);
                        choose(p.id);
                      }}
                    >
                      <div>
                        {p.name}
                        <sub>
                          {categories.find((c) => c.id === p.category_id)?.name}
                        </sub>
                      </div>
                      {p.unit}
                    </button>
                  ))}
                  {list.pending ||
                    (!matches.length && <p>Ничего не найдено</p>)}
                  {list.pager}
                </div>
                <button
                  type="button"
                  className="link"
                  onClick={() => {
                    create(true);
                    report({});
                  }}
                >
                  <Plus />
                  Создать продукт
                </button>
              </>
            )}
          </div>
        ) : (
          <>
            {lines.map((line, i) => {
              const p = products.find((p) => p.id === line.product_id);
              const field = (
                key: "qty" | "total_cost" | "expires_on" | "comment",
                title: string,
                placeholder = "",
              ) => (
                <label>
                  {title}
                  <input
                    type={key === "expires_on" ? "date" : "text"}
                    inputMode={
                      key === "qty" || key === "total_cost"
                        ? "decimal"
                        : undefined
                    }
                    maxLength={300}
                    value={line[key]}
                    placeholder={placeholder}
                    onChange={(e) => patch(i, { [key]: e.target.value })}
                  />
                  <em>{errors["items." + i + "." + key]}</em>
                </label>
              );
              return (
                <div className="line" key={i}>
                  <section>
                    <button type="button" onClick={() => pick(i)}>
                      {p?.name || "Выбрать продукт"}
                      <Search />
                    </button>
                    {lines.length > 1 && (
                      <button
                        type="button"
                        aria-label="Удалить позицию"
                        onClick={() => {
                          setLines(lines.filter((_, j) => i !== j));
                          report({});
                        }}
                      >
                        <Trash2 />
                      </button>
                    )}
                  </section>
                  <em>{errors["items." + i + ".product_id"]}</em>
                  <div className="pair">
                    {field("qty", "Количество, " + p?.unit, "0")}
                    {field("total_cost", "Стоимость позиции, ₽", "0,00")}
                  </div>
                  {field(
                    "expires_on",
                    "Годен до · оставьте пустым, если срок неизвестен",
                  )}
                  {field("comment", "Комментарий", "Необязательно")}
                </div>
              );
            })}
            <button
              className="link"
              type="button"
              onClick={() => {
                setLines([...lines, blank()]);
                pick(lines.length);
              }}
            >
              <Plus />
              Добавить ещё продукт
            </button>
          </>
        )}
        <em role="alert">
          {Object.entries(errors)
            .filter(([k]) => !k.startsWith("items."))
            .map(([k, v]) => (
              <div key={k}>{v}</div>
            ))}
        </em>
        <footer>
          <button
            type="button"
            onClick={() => {
              if (creating) {
                create(false);
                report({});
                return;
              }
              if (
                index === null ||
                (lines.length === 1 && !lines[0].product_id)
              )
                return close();
              if (!lines[index].product_id) setLines(lines.slice(0, -1));
              pick(null);
            }}
          >
            {index === null ? "Отмена" : "Назад"}
          </button>
          {(index === null || creating) && (
            <button type="submit" className="primary">
              <Check />
              {busy
                ? "Сохранение…"
                : creating
                  ? "Создать карточку"
                  : "Сохранить покупку"}
            </button>
          )}
        </footer>
      </fieldset>
    </form>
  );
}
