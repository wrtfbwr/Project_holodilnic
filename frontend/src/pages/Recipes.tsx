import { money, costs, Costs, ProductSearch } from "../components/Lists";
import React, { useEffect, useState } from "react";
import { Plus, Search, ChevronRight, X, Minus, Trash2 } from "lucide-react";
import { request, ApiError, Product } from "../api/api";
import "../styles/recipes.css";
const categories: Record<string, string> = {
  breakfast: "Завтраки",
  main_course: "Основные блюда",
  soup: "Супы",
  salad: "Салаты",
  snack: "Закуски",
  dessert: "Десерты",
  drink: "Напитки",
};
const icons: Record<string, string> = {
  breakfast: "🍳",
  main_course: "🍲",
  soup: "🍜",
  salad: "🥗",
  snack: "🥪",
  dessert: "🍰",
  drink: "🥤",
};
const states = {
  available: "Можно приготовить",
  needs_confirmation: "Срок годности не указан",
  missing: "Не хватает продуктов",
  unsupported_portions: "Нужно выбрать другое число порций",
};
type Recipe = {
  id: number;
  name: string;
  category: string | null;
  base_portions: number;
  cooking_time_minutes: number | null;
  instructions: string | null;
  can_edit: boolean;
  ingredients: {
    product_id: number;
    qty: string;
    product_name: string;
    unit: string;
  }[];
};
export type Suggestion = Pick<
  Recipe,
  "id" | "name" | "category" | "cooking_time_minutes"
> & { status: keyof typeof states };
type Plan = {
  estimated_total_cost: string | null;
  estimated_per_portion: string | null;
  known_cost: string;
  unknown_lines: number;
  servings: number;
  status: keyof typeof states;
  needs_confirmation: boolean;
  ingredients: {
    product_name: string;
    product_id: number;
    unit: string;
    missing_qty: string;
    required_qty: string;
    batches: {
      batch_id: number;
      expires_on: string | null;
      qty: string;
      expected_remaining: string;
    }[];
  }[];
};
export const featuredName = "Буррито на завтрак";
const options = Object.entries(categories).map(([k, v]) => (
  <option key={k} value={k}>
    {v}
  </option>
));
function errorText(e: unknown) {
  const err = e as ApiError;
  return [err.message, ...Object.values(err.fields || {})].join(" ");
}
function Portions({
  value,
  change,
}: {
  value: number;
  change: (n: number) => void;
}) {
  return (
    <div className="portions">
      Порций
      <button
        aria-label="Уменьшить"
        disabled={value <= 1}
        onClick={() => change(value - 1)}
      >
        <Minus />
      </button>
      <input
        key={value}
        type="number"
        aria-label="Порций"
        min="1"
        max="100"
        defaultValue={value}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
        }}
        onBlur={(e) => {
          const n = Math.min(100, Math.max(1, Math.trunc(+e.target.value)));
          e.target.value = String(n);
          change(n);
        }}
      />
      <button
        aria-label="Увеличить"
        disabled={value >= 100}
        onClick={() => change(value + 1)}
      >
        <Plus />
      </button>
    </div>
  );
}
export function Recipes({
  featured,
  products,
  refresh,
}: {
  featured: number | null;
  products: Product[];
  refresh: () => void;
}) {
  const [q, search] = useState(""),
    [category, filter] = useState(""),
    [status, choose] = useState(""),
    [servings, portion] = useState(1),
    [offset, page] = useState(0);
  const [list, set] = useState<{ items: Suggestion[]; total: number }>(),
    [id, open] = useState<number | null>(featured),
    [version, reload] = useState(0),
    [error, fail] = useState(""),
    [notice, say] = useState("");

  const limit = 12;
  useEffect(() => {
    let active = true;
    set(undefined);
    fail("");
    const params = new URLSearchParams({
      q: q.trim(),
      servings: String(servings),
      offset: String(offset),
      limit: String(limit),
    });
    if (status) params.set("status", status);
    if (category) params.set("category", category);
    const timer = setTimeout(
      () =>
        request<{ items: Suggestion[]; total: number }>(
          "/recipes/suggestions?" + params,
        )
          .then((result) => {
            if (!active) return;
            if (offset && !result.items.length) {
              page(0);
              return;
            }
            set(result);
          })
          .catch((e) => {
            if (active) fail(errorText(e));
          }),
      180,
    );
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [q, category, status, servings, offset, version]);
  function reset() {
    search("");
    filter("");
    choose("");
    page(0);
  }
  return (
    <main className="cookbook">
      <section>
        <div>
          <h1>Рецепты</h1>Наличие продуктов для выбранного числа порций
        </div>
        <button className="primary" onClick={() => open(0)}>
          <Plus />
          Создать рецепт
        </button>
      </section>
      <article>
        <div className="recipeTools">
          <label>
            <Search />
            <input
              placeholder="Найти рецепт"
              type="search"
              maxLength={128}
              value={q}
              onChange={(e) => {
                page(0);
                search(e.target.value);
              }}
            />
          </label>
          <select
            aria-label="Категория рецепта"
            value={category}
            onChange={(e) => {
              page(0);
              filter(e.target.value);
            }}
          >
            <option value="">Все категории</option>
            {options}
          </select>
          <select
            aria-label="Хватает ли продуктов"
            value={status}
            onChange={(e) => {
              page(0);
              choose(e.target.value);
            }}
          >
            <option value="">Все рецепты</option>
            {Object.entries(states)
              .filter(([k]) => k !== "unsupported_portions")
              .map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
          </select>
          <Portions
            value={servings}
            change={(n) => {
              portion(n);
              page(0);
            }}
          />
        </div>
        {notice && <p role="status">{notice}</p>}
        {error ? (
          <button onClick={() => reload(version + 1)}>
            {error} · Повторить
          </button>
        ) : !list ? (
          <p>Подбираем рецепты…</p>
        ) : !list.total ? (
          <div className="empty">
            Подходящих рецептов нет
            <button onClick={reset}>Сбросить фильтры</button>
          </div>
        ) : (
          <>
            <div className="recipeGrid">
              {list.items.map((r) => (
                <button key={r.id} onClick={() => open(r.id)}>
                  <i>
                    {r.name === featuredName
                      ? "🌯"
                      : icons[r.category || ""] || "🍽️"}
                  </i>
                  <div>
                    {r.name}
                    <sub>
                      {categories[r.category || ""] || "Без категории"}
                      {r.cooking_time_minutes
                        ? " · " + r.cooking_time_minutes + " мин"
                        : ""}
                    </sub>
                  </div>
                  <ChevronRight />
                  <span
                    className={
                      "pill " +
                      (r.status === "available"
                        ? "green"
                        : r.status === "needs_confirmation"
                          ? "yellow"
                          : "gray")
                    }
                  >
                    {states[r.status]}
                  </span>
                </button>
              ))}
            </div>
            <section className="pager">
              <button disabled={!offset} onClick={() => page(offset - limit)}>
                Назад
              </button>
              {offset + 1}–{offset + list.items.length} из {list.total}
              <button
                disabled={offset + limit >= list.total}
                onClick={() => page(offset + limit)}
              >
                Далее
              </button>
            </section>
          </>
        )}
      </article>
      {id !== null && (
        <RecipeDialog
          id={id}
          products={products}
          initial={servings}
          close={(msg) => {
            open(null);

            if (msg) {
              say(msg);
              reload(version + 1);
              refresh();
            }
          }}
        />
      )}
    </main>
  );
}
function RecipeDialog({
  id,
  initial,
  products,
  close,
}: {
  id: number;
  initial: number;
  products: Product[];
  close: (msg?: string) => void;
}) {
  const [recipe, set] = useState<Recipe>(),
    [plan, preview] = useState<Plan>(),
    [servings, portion] = useState(initial),
    [version, reload] = useState(0);
  const [edit, editing] = useState(!id),
    [remove, archive] = useState(false),
    [confirmed, confirm] = useState(false),
    [busy, lock] = useState(false),
    [error, fail] = useState("");
  useEffect(() => {
    if (!id) return;
    let active = true;
    preview(undefined);
    confirm(false);
    fail("");
    request<Recipe>("/recipes/" + id)
      .then((r) => {
        if (active) set(r);
      })
      .catch((e) => {
        if (active) fail(errorText(e));
      });
    request<Plan>("/recipes/" + id + "/preview?servings=" + servings)
      .then((p) => {
        if (active) preview(p);
      })
      .catch((e) => {
        if (active) fail(errorText(e));
      });
    return () => {
      active = false;
    };
  }, [id, servings, version]);
  async function send(
    path: string,
    body: unknown,
    method: string,
    msg: string,
  ) {
    if (busy) return;
    lock(true);
    fail("");
    try {
      const result = await request<Costs>(path, body, method);
      close(path === "/cookings" ? msg + " " + costs(result, "cook") : msg);
    } catch (e) {
      fail(errorText(e));
      if (path === "/cookings") preview(undefined);
    } finally {
      lock(false);
    }
  }
  const ready = plan && plan.servings === servings;
  function cook() {
    if (
      !ready ||
      plan.status === "missing" ||
      (plan.needs_confirmation && !confirmed)
    )
      return;
    const items = plan.ingredients.flatMap((i) =>
      i.batches.map((b) => ({
        batch_id: b.batch_id,
        qty: String(b.qty),
        expected_remaining: String(b.expected_remaining),
        confirm_unknown: !b.expires_on && confirmed,
      })),
    );
    send(
      "/cookings",
      { recipe_id: id, servings, items },
      "POST",
      "Приготовлено: " +
        recipe?.name +
        " · " +
        servings +
        " порц. Остатки обновлены.",
    );
  }
  return (
    <dialog
      className="recipeDialog"
      ref={(el) => {
        if (el && !el.open) el.showModal();
      }}
      onCancel={(e) => (busy ? e.preventDefault() : close())}
    >
      <button
        disabled={busy}
        className="close"
        aria-label="Закрыть"
        onClick={() => close()}
      >
        <X />
      </button>
      <h2>
        {edit
          ? id
            ? "Редактирование рецепта"
            : "Новый рецепт"
          : recipe?.name || "Рецепт"}
      </h2>
      <fieldset disabled={busy}>
        {edit ? (
          <RecipeForm
            recipe={recipe}
            products={products}
            cancel={() => {
              fail("");
              id ? editing(false) : close();
            }}
            save={(body) =>
              send(
                id ? "/recipes/" + id : "/recipes",
                body,
                id ? "PATCH" : "POST",
                "Рецепт сохранён",
              )
            }
          />
        ) : remove ? (
          <>
            <p>
              Убрать рецепт из каталога для всех участников? История
              приготовлений сохранится.
            </p>
            <button
              className="primary"
              onClick={() =>
                send(
                  "/recipes/" + id,
                  undefined,
                  "DELETE",
                  "Рецепт удалён из каталога",
                )
              }
            >
              Подтвердить удаление
            </button>
            <button onClick={() => archive(false)}>Отмена</button>
          </>
        ) : recipe ? (
          <>
            <section>
              <span>
                {categories[recipe.category || ""] || "Без категории"}
                {recipe.cooking_time_minutes
                  ? " · " + recipe.cooking_time_minutes + " мин"
                  : ""}
              </span>
              <Portions value={servings} change={portion} />
            </section>
            {ready ? (
              <>
                <h3>Ингредиенты</h3>
                <div className="costNote">
                  {plan.estimated_total_cost == null ? (
                    <>
                      <b>Недостаточно данных для расчёта</b>
                      {plan.status === "missing" && "Не хватает продуктов. "}
                      {plan.unknown_lines > 0 &&
                        "У части партий неизвестна цена. "}
                      Известная часть · {money(plan.known_cost)}
                    </>
                  ) : (
                    <>
                      Стоимость · {money(plan.estimated_total_cost)} · За порцию{" "}
                      {money(plan.estimated_per_portion)}
                    </>
                  )}
                </div>
                {plan.ingredients.map((i) => (
                  <div key={i.product_id} className="ingredient">
                    <section>
                      {i.product_name}
                      <b>
                        {Number(i.required_qty)} {i.unit}
                      </b>
                    </section>
                    {Number(i.missing_qty) > 0 && (
                      <div className="shortage">
                        Не хватает {Number(i.missing_qty)} {i.unit}
                      </div>
                    )}
                    {i.batches.map((b) => (
                      <sub key={b.batch_id}>
                        №{b.batch_id} · {Number(b.qty)} {i.unit} ·{" "}
                        {b.expires_on
                          ? "до " + b.expires_on.split("-").reverse().join(".")
                          : "срок неизвестен"}
                      </sub>
                    ))}
                  </div>
                ))}
                {recipe.instructions && (
                  <>
                    <h3>Приготовление</h3>
                    <p>{recipe.instructions}</p>
                  </>
                )}
                {plan.status === "missing" ? (
                  <p className="shortage">
                    Для приготовления не хватает продуктов.
                  </p>
                ) : (
                  <>
                    {plan.needs_confirmation && (
                      <label className="ack">
                        <input
                          type="checkbox"
                          checked={confirmed}
                          onChange={(e) => confirm(e.target.checked)}
                        />
                        Подтверждаю использование партий с неизвестным сроком
                        годности
                      </label>
                    )}
                    <p>
                      При приготовлении указанные количества спишутся из
                      холодильника.
                    </p>
                    <button
                      className="primary"
                      disabled={plan.needs_confirmation && !confirmed}
                      onClick={cook}
                    >
                      Приготовить
                    </button>
                  </>
                )}
              </>
            ) : (
              !error && <p>Проверяем запасы…</p>
            )}
            {recipe.can_edit && (
              <section className="recipeActions">
                <button
                  onClick={() => {
                    fail("");
                    editing(true);
                  }}
                >
                  Редактировать
                </button>
                <button className="shortage" onClick={() => archive(true)}>
                  Удалить рецепт
                </button>
              </section>
            )}
          </>
        ) : (
          !error && "Загрузка…"
        )}
        {error && (
          <div role="alert">
            {error}
            {!edit && !remove && (
              <button onClick={() => reload(version + 1)}>
                Обновить данные
              </button>
            )}
          </div>
        )}
      </fieldset>
    </dialog>
  );
}

function RecipeForm({
  recipe: r,
  products,
  save,
  cancel,
}: {
  recipe?: Recipe;
  products: Product[];
  save: (data: unknown) => void;
  cancel: () => void;
}) {
  const [catalog, remember] = useState<Product[]>([
    ...products,
    ...(r?.ingredients || []).map((i) => ({
      id: i.product_id,
      name: i.product_name,
      unit: i.unit,
      category_id: 0,
    })),
  ]);
  const [lines, set] = useState(
    r?.ingredients.map((i) => ({
      product_id: i.product_id,
      qty: String(i.qty),
    })) || [{ product_id: 0, qty: "" }],
  );
  const [error, fail] = useState("");
  function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const name = String(form.get("name")).trim();
    if (!name) return fail("Введите название");
    if (new Set(lines.map((l) => l.product_id)).size !== lines.length)
      return fail("Объедините повторяющиеся продукты в одну строку");
    const ingredients = lines.map((l) => ({
      ...l,
      qty: l.qty.trim().replace(",", "."),
    }));
    if (
      ingredients.some(
        (l) =>
          !l.product_id ||
          !/^\d{1,11}(\.\d{1,3})?$/.test(l.qty) ||
          Number(l.qty) <= 0 ||
          (catalog.find((p) => p.id === l.product_id)?.unit === "шт" &&
            !Number.isInteger(Number(l.qty))),
      )
    )
      return fail(
        "Проверьте количество ингредиентов. Штуки указывайте целыми.",
      );
    fail("");
    save({
      name,
      category: form.get("category") || null,
      base_portions: Number(form.get("base")),
      cooking_time_minutes: Number(form.get("minutes")) || null,
      instructions: String(form.get("instructions")).trim() || null,
      ingredients,
    });
  }
  return (
    <form onSubmit={submit} className="recipeForm">
      <label>
        Название
        <input name="name" required maxLength={100} defaultValue={r?.name} />
      </label>
      <label>
        Категория
        <select name="category" defaultValue={r?.category || ""}>
          <option value="">Без категории</option>
          {options}
        </select>
      </label>
      <section>
        <label>
          Порции
          <input
            name="base"
            required
            type="number"
            min="1"
            max="100"
            defaultValue={r?.base_portions || 1}
          />
        </label>
        <label>
          Время, мин
          <input
            name="minutes"
            type="number"
            min="1"
            max="32767"
            defaultValue={r?.cooking_time_minutes || ""}
          />
        </label>
      </section>
      <h3>Ингредиенты</h3>
      {lines.map((l, i) => (
        <div className="recipeLine" key={i}>
          <ProductSearch
            value={catalog.find((p) => p.id === l.product_id)}
            choose={(p) => {
              if (p) remember([...catalog, p]);
              set(
                lines.map((v, j) =>
                  i === j ? { product_id: p?.id || 0, qty: "" } : v,
                ),
              );
            }}
          />
          <input
            aria-label="Количество"
            required
            inputMode="decimal"
            placeholder="Кол-во"
            value={l.qty}
            onChange={(e) =>
              set(
                lines.map((v, j) =>
                  i === j ? { ...v, qty: e.target.value } : v,
                ),
              )
            }
          />
          {catalog.find((p) => p.id === l.product_id)?.unit || "—"}
          <button
            type="button"
            aria-label="Удалить ингредиент"
            disabled={lines.length === 1}
            onClick={() => set(lines.filter((_, j) => i !== j))}
          >
            <Trash2 />
          </button>
        </div>
      ))}
      <button
        type="button"
        onClick={() => set([...lines, { product_id: 0, qty: "" }])}
      >
        <Plus />
        Добавить ингредиент
      </button>
      <label>
        Приготовление
        <textarea
          name="instructions"
          defaultValue={r?.instructions || ""}
          rows={3}
        />
      </label>
      {error && <div role="alert">{error}</div>}
      <button className="primary">Сохранить рецепт</button>
      <button type="button" onClick={cancel}>
        Отмена
      </button>
    </form>
  );
}
