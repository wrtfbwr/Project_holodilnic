import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import {
  Refrigerator,
  BookOpen,
  ChartColumn,
  History,
  Plus,
  ArrowRight,
  CircleAlert,
  X,
} from "lucide-react";
import art from "./assets/burrito.png";
import "@fontsource/manrope/latin-700.css";
import "@fontsource/manrope/cyrillic-700.css";
import "@fontsource/manrope/cyrillic-800.css";
import "./styles/style.css";

import { request, catalog, fridge, Product, Category } from "./api/api";
import { Batches, WriteOff } from "./components/Batches";
import { Analytics } from "./pages/Analytics";
import { Activity } from "./pages/Activity";
import { Recipes, featuredName, Suggestion } from "./pages/Recipes";
import { Purchase } from "./components/Purchase";
import { groupStock, Group, Stock } from "./pages/Stock";
const pages = ["Холодильник", "Рецепты", "Аналитика", "История"];
import "./styles/stock.css";
import { Session, Account, Brand } from "./components/Session";
import type { Profile } from "./api/api";
function App({ profile, exit }: { profile: Profile; exit: () => void }) {
  const [date, setDate] = useState("");
  const [groups, update] = useState<Group[]>([]);
  const [featured, feature] = useState<number | null>(null);
  const [suggestion, recommend] = useState<Suggestion>();
  React.useEffect(() => {
    let active = true;
    async function findRecipe() {
      const query = (params: string) =>
        request<{ items: Suggestion[] }>(
          "/recipes/suggestions?servings=1&limit=1&" + params,
        );
      const available = await query("status=available");
      if (available.items.length) return available.items[0];
      const fallback = await query("q=" + encodeURIComponent(featuredName));
      return fallback.items[0] ?? (await query("")).items[0];
    }
    if (!groups.length && !date) return;
    findRecipe()
      .then((recipe) => {
        if (active) recommend(recipe);
      })
      .catch(() => {
        if (active) recommend(undefined);
      });
    return () => {
      active = false;
    };
  }, [groups, date]);
  const [page, navigate] = useState(0),
    [id, target] = useState(0),
    [modal, open] = useState("");
  const [products, setProducts] = useState<Product[]>([]),
    [categories, setCategories] = useState<Category[]>([]);
  const [message, notify] = useState("Загрузка…"),
    [busy, lock] = useState(false);
  async function refresh(saved = false) {
    notify("Загрузка…");
    try {
      const [list, stock] = await Promise.all([catalog(), fridge()]);
      setProducts(list.products);
      setCategories(list.categories);
      const today = stock.date!;
      setDate(
        new Date(today).toLocaleDateString("ru", {
          day: "numeric",
          month: "long",
          timeZone: "UTC",
        }),
      );
      update(groupStock(stock.items, today, list.products, list.categories));
      notify("");
    } catch (e) {
      notify(
        (saved
          ? "Изменения сохранены. Не удалось обновить холодильник. "
          : "") + (e as Error).message,
      );
    }
  }
  React.useEffect(() => {
    refresh();
  }, []);
  const expired = groups.filter((g) => g.bad);
  const detail =
    modal === "Партии" ? groups.find((g) => g.id === id) : undefined;
  const close = () => open("");
  const actions = {
    busy,
    lock,
    done: (saved: boolean) => {
      close();
      refresh(saved);
    },
  };
  function add(productId = 0) {
    target(productId);
    open("Добавить продукты");
  }
  const warning = expired.map((g) => (
    <div key={g.name}>
      {g.name} · {g.bad} {g.unit}
    </div>
  ));
  return (
    <>
      <header>
        <section>
          <Brand />
          <nav>
            {[Refrigerator, BookOpen, ChartColumn, History].map((Icon, i) => (
              <button
                key={i}
                className={page === i ? "active" : ""}
                onClick={() => {
                  feature(null);
                  navigate(i);
                }}
              >
                <Icon />
                {pages[i]}
              </button>
            ))}
          </nav>
          <Account profile={profile} exit={exit} />
        </section>
      </header>
      {page === 2 ? (
        <Analytics userId={profile.id} />
      ) : page === 3 ? (
        <Activity refresh={() => refresh()} />
      ) : page === 1 ? (
        <Recipes
          key={String(featured)}
          featured={featured}
          products={products}
          refresh={() => refresh()}
        />
      ) : (
        <main>
          <section>
            <div>
              <h1>Холодильник</h1>Общие запасы · {date}
            </div>
            <button
              disabled={!!message}
              className="primary"
              onClick={() => add()}
            >
              <Plus />
              Добавить продукты
            </button>
          </section>
          {message ? (
            <article className="empty" role="status">
              {message}
              {message !== "Загрузка…" && (
                <button onClick={() => refresh()}>Повторить загрузку</button>
              )}
            </article>
          ) : (
            <Stock
              groups={groups}
              show={(id) => {
                target(id);
                open("Партии");
              }}
              add={() => add()}
            />
          )}
          <aside>
            {suggestion && (
              <div className="recipe">
                <small>
                  {suggestion.status === "available"
                    ? "Из ваших запасов"
                    : "Рецепт на сегодня"}
                </small>
                {suggestion.name === featuredName ? (
                  <img src={art} alt="Буррито" />
                ) : (
                  <div className="dishIcon" aria-hidden="true">
                    🍽️
                  </div>
                )}
                <h2>{suggestion.name}</h2>
                {suggestion.cooking_time_minutes &&
                  suggestion.cooking_time_minutes + " мин · "}
                1 порция
                <button
                  className="primary"
                  onClick={() => {
                    feature(suggestion.id);
                    navigate(1);
                  }}
                >
                  Открыть рецепт <ArrowRight />
                </button>
              </div>
            )}
            {!message && !!expired.length && (
              <div className="alert">
                <strong>
                  <CircleAlert />
                  Срок годности истёк
                </strong>
                {warning}
                {
                  <button onClick={() => open("Списать просроченное")}>
                    Списать просроченное <ArrowRight />
                  </button>
                }
              </div>
            )}
          </aside>
        </main>
      )}
      {modal && (
        <dialog
          className={modal === "Добавить продукты" ? "buy" : ""}
          ref={(el) => {
            if (el && !el.open) el.showModal();
          }}
          onCancel={(e) => (busy ? e.preventDefault() : close())}
        >
          <button
            disabled={busy}
            className="close"
            aria-label="Закрыть"
            onClick={close}
          >
            <X />
          </button>
          <h2>{detail ? detail.icon + " " + detail.name : modal}</h2>
          {detail ? (
            <Batches group={detail} add={() => add(detail.id)} {...actions} />
          ) : modal === "Списать просроченное" ? (
            <WriteOff
              bulk
              rows={expired.flatMap((g) =>
                g.parts.filter((b) => b.expiry_status === "expired"),
              )}
              back={close}
              {...actions}
            />
          ) : modal === "Добавить продукты" ? (
            <Purchase
              initialId={id}
              busy={busy}
              lock={lock}
              products={products}
              categories={categories}
              created={(p) => setProducts([...products, p])}
              saved={() => {
                close();

                refresh(true);
              }}
              close={close}
            />
          ) : null}
        </dialog>
      )}
    </>
  );
}
createRoot(document.getElementById("root")!).render(
  <Session>{(profile, exit) => <App profile={profile} exit={exit} />}</Session>,
);
