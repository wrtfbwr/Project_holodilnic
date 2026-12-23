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
import art from "./assets/burrito.webp";
import "@fontsource/manrope/latin-700.css";
import "@fontsource/manrope/cyrillic-700.css";
import "@fontsource/manrope/cyrillic-800.css";
import "./styles/style.css";

import {
  request,
  pages as loadPages,
  Batch,
  Product,
  Category,
} from "./api/api";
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
  const [version, bump] = useState(0),
    [detail, setDetail] = useState<Group>(),
    [bulk, setBulk] = useState<Batch[]>([]),
    [notice, say] = useState("");
  const date = new Date().toLocaleDateString("ru", {
    day: "numeric",
    month: "long",
    timeZone: "Europe/Moscow",
  });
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
  }, [version]);
  const [page, navigate] = useState(0),
    [id, target] = useState(0),
    [modal, open] = useState("");
  const [products, setProducts] = useState<Product[]>([]),
    [categories, setCategories] = useState<Category[]>([]);
  const [message, notify] = useState("Загрузка…"),
    [busy, lock] = useState(false);
  function refresh(saved = false, text = "") {
    say(text || (saved ? "Изменения сохранены" : ""));
    bump((v) => v + 1);
  }
  const [expiry, setExpiry] = useState<{ total: number; as_of_date: string }>();
  React.useEffect(() => {
    let active = true;
    notify("Загрузка…");
    request<Category[]>("/categories")
      .then((categories) => {
        if (active) {
          setCategories(categories);
          notify("");
        }
      })
      .catch((e) => {
        if (active) notify(e.message);
      });
    return () => {
      active = false;
    };
  }, [version]);
  React.useEffect(() => {
    let active = true;
    let pending = false;
    const controller = new AbortController();
    async function checkExpiry() {
      if (document.hidden || pending) return;
      pending = true;
      try {
        const summary = await request<{ total: number; as_of_date: string }>(
          "/fridge/products?expiry_status=expired&limit=1",
          undefined,
          "GET",
          controller.signal,
        );
        if (active) setExpiry(summary);
      } catch {
        // Keep the last known warning during a temporary connection failure.
      } finally {
        pending = false;
      }
    }
    void checkExpiry();
    const timer = window.setInterval(checkExpiry, 60_000);
    document.addEventListener("visibilitychange", checkExpiry);
    return () => {
      active = false;
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", checkExpiry);
    };
  }, [version]);
  async function show(productId?: number) {
    lock(true);
    say("");
    try {
      const result = await loadPages<Batch>(
        "/fridge?" +
          (productId ? "product_id=" + productId : "expiry_status=expired"),
      );
      if (!result.items.length) {
        refresh(false, "Остатки изменились");
        return;
      }
      if (productId) {
        const item = result.items[0];
        const known = products.find((p) => p.id === productId);
        const match =
          known ??
          (
            await request<{ items: Product[] }>(
              "/products?limit=20&q=" + encodeURIComponent(item.product_name),
            )
          ).items.find((p) => p.id === productId);
        const g = groupStock(
          result.items,
          result.date!,
          match ? [match] : [],
          categories,
        )[0];
        if (!known)
          setProducts((old) => [
            ...old,
            match ?? { id: g.id, name: g.name, unit: g.unit, category_id: 0 },
          ]);
        setDetail(g);
        open("Партии");
      } else {
        setBulk(result.items);
        open("Списать просроченное");
      }
    } catch (e) {
      say((e as Error).message);
    } finally {
      lock(false);
    }
  }
  const close = () => {
    open("");
    setDetail(undefined);
  };
  const actions = {
    busy,
    lock,
    done: (saved: boolean, text?: string) => {
      close();
      refresh(saved, text);
    },
  };
  function add(productId = 0) {
    setDetail(undefined);
    target(productId);
    open("Добавить продукты");
  }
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
        <Activity userId={profile.id} refresh={() => refresh()} />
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
              disabled={!!message || busy}
              className="primary"
              onClick={() => add()}
            >
              <Plus />
              Добавить продукты
            </button>
          </section>
          {notice && (
            <div className="costNote reportRows" role="status">
              {notice}
            </div>
          )}
          {message ? (
            <article>
              {message}
              {message !== "Загрузка…" && (
                <button onClick={() => refresh()}>Обновить</button>
              )}
            </article>
          ) : (
            <fieldset
              disabled={busy}
              style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}
            >
              <Stock
                version={version}
                asOfDate={expiry?.as_of_date}
                categories={categories}
                show={show}
              />
            </fieldset>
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
            {!message && expiry && expiry.total > 0 && (
              <div className="alert" role="status">
                <strong>
                  <CircleAlert />
                  Срок годности истёк
                </strong>
                Продуктов с просрочкой · {expiry.total}
                {
                  <button disabled={busy} onClick={() => show()}>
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
            <WriteOff bulk rows={bulk} back={close} {...actions} />
          ) : modal === "Добавить продукты" ? (
            <Purchase
              initialId={id}
              busy={busy}
              lock={lock}
              products={products}
              categories={categories}
              created={(p) =>
                setProducts([...products.filter((x) => x.id !== p.id), p])
              }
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
