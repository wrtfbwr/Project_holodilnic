import {
  Costs,
  costs,
  money,
  useList,
  ProductSearch,
  nextDay,
  isCalendarDate,
} from "../components/Lists";
import { Editor } from "../components/Batches";
import { useEffect, useState } from "react";
import {
  ShoppingBasket,
  ChefHat,
  PackageMinus,
  ChevronRight,
  RotateCcw,
  X,
  RefreshCw,
} from "lucide-react";
import { Product, EntryBatch, request, ApiError } from "../api/api";
import "../styles/activity.css";

type User = { user_id: number; display_name: string | null };
type EventBase = User &
  Costs & { cancelled_at: string | null; can_cancel: boolean };
type Cooking = EventBase & {
  cooking_id: number;
  recipe_name: string;
  servings: number;
  cooked_at: string;
};
type WriteOff = EventBase & {
  is_loss: boolean;
  write_off_id: number;
  created_at: string;
  reason_name: string;
  comment: string | null;
  items: {
    batch_id: number;
    product_name: string;
    qty: string;
    unit: string;
  }[];
};
type Operation = Cooking | WriteOff;
const isCook = (e: Operation): e is Cooking => "cooking_id" in e;
const path = (e: Operation) =>
  isCook(e) ? "/cookings/" + e.cooking_id : "/write-offs/" + e.write_off_id;
const timestamp = (e: Operation) => (isCook(e) ? e.cooked_at : e.created_at);
const name = (e: User) => e.display_name || "Участник №" + e.user_id;
const zone = { timeZone: "Europe/Moscow" };
const day = (stamp: string) =>
  new Date(stamp).toLocaleDateString("sv-SE", zone);
const clock = (stamp: string) =>
  new Date(stamp).toLocaleTimeString("ru", {
    ...zone,
    hour: "2-digit",
    minute: "2-digit",
  });
const format = (iso: string) => iso.split("-").reverse().join(".");
const title = (e: Operation) =>
  isCook(e) ? e.recipe_name : e.items.map((x) => x.product_name).join(", ");

type Entry = User & {
  entry_id: number;
  received_at: string;
  total_cost: string | null;
  items: EntryBatch[];
};
export function Activity({
  refresh,
  userId,
}: {
  refresh: () => void;
  userId: number;
}) {
  const [tab, choose] = useState(0),
    [from, start] = useState(""),
    [to, end] = useState(""),
    [user, filter] = useState(""),
    [state, status] = useState(""),
    [product, set] = useState<Product>(),
    [version, reload] = useState(0),
    [notice, say] = useState("");
  const [selected, select] = useState<Operation | null>(null),
    [entry, setEntry] = useState<Entry>(),
    [batch, edit] = useState(0),
    [busy, lock] = useState(false);
  const [reason, why] = useState(""),
    [loss, lossOnly] = useState(""),
    [recipe, pick] = useState(""),
    [q, search] = useState("");
  const [purchaseOrder, orderPurchases] = useState("desc");
  const recipes = useList<{ id: number; name: string }>(
    tab === 1 ? "/cookings/recipes" : "",
    { q },
    version,
    10,
  );
  const [reasons, store] = useState<{ id: number; name: string }[]>([]);
  useEffect(() => {
    if (tab === 2)
      request<typeof reasons>("/write-off-reasons")
        .then(store)
        .catch(() => store([]));
  }, [tab, version]);
  const invalid =
    (from !== "" && !isCalendarDate(from)) ||
    (to !== "" && !isCalendarDate(to)) ||
    (!!(from && to) && to < from) ||
    to > "9999-12-30";
  const list = useList<Operation | Entry>(
    invalid ? "" : ["/entries", "/cookings", "/write-offs"][tab],
    {
      date_from: from,
      date_to: to && !invalid ? nextDay(to) : "",
      user_id: user,
      kind: !tab ? "purchase" : "",
      order: !tab ? purchaseOrder : "",
      cancelled: tab ? state : "",
      recipe_id: tab === 1 ? recipe : "",
      reason_id: tab === 2 ? reason : "",
      is_loss: tab === 2 ? loss : "",
      product_id: tab !== 1 ? product?.id : undefined,
    },
    version,
  );
  function show(next?: Entry) {
    edit(0);
    setEntry(next);
  }
  function sync(msg: string) {
    select(null);
    show(undefined);
    reload((v) => v + 1);
    say(msg);
    refresh();
  }
  return (
    <main className="activity">
      <section>
        <h1>История</h1>
        <button className="primary" onClick={() => sync("")}>
          <RefreshCw />
          Обновить
        </button>
      </section>
      <article>
        <div className="filters">
          {["Покупки", "Приготовления", "Списания"].map((t, i) => (
            <button
              key={i}
              className={tab === i ? "primary" : ""}
              onClick={() => {
                choose(i);
                say("");
              }}
            >
              {t}
            </button>
          ))}
        </div>
        <div className="period">
          <label>
            С
            <input
              type="date"
              value={from}
              onChange={(e) => start(e.target.value)}
            />
          </label>
          <label>
            По
            <input
              type="date"
              value={to}
              onChange={(e) => end(e.target.value)}
            />
          </label>
          <label>
            Участник
            <select value={user} onChange={(e) => filter(e.target.value)}>
              <option value="">Все участники</option>
              <option value={userId}>Только я</option>
            </select>
          </label>
          {!!tab && (
            <label>
              Состояние
              <select value={state} onChange={(e) => status(e.target.value)}>
                <option value="">Все</option>
                <option value="false">Действующие</option>
                <option value="true">Отменённые</option>
              </select>
            </label>
          )}
          <button
            onClick={() => {
              start("");
              end("");
              status("");
              why("");
              lossOnly("");
              pick("");
              search("");
              filter("");
                orderPurchases("desc");
              set(undefined);
            }}
          >
            Сбросить
          </button>
        </div>
        {tab !== 1 && (
          <div className="extraFilters">
            <ProductSearch value={product} choose={set} />
            {tab === 0 && (
              <select
                aria-label="Порядок покупок"
                value={purchaseOrder}
                onChange={(e) => orderPurchases(e.target.value)}
              >
                <option value="desc">Сначала новые</option>
                <option value="asc">Сначала старые</option>
              </select>
            )}
          </div>
        )}
        {tab === 2 && (
          <div className="extraFilters">
            <select
              aria-label="Причина"
              value={reason}
              onChange={(e) => why(e.target.value)}
            >
              <option value="">Все причины</option>
              {reasons.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </select>
            <select
              aria-label="Потери"
              value={loss}
              onChange={(e) => lossOnly(e.target.value)}
            >
              <option value="">Все списания</option>
              <option value="true">Потери</option>
              <option value="false">Употребление</option>
            </select>
          </div>
        )}
        {tab === 1 && (
          <div className="extraFilters">
            <input
              placeholder="Найти рецепт"
              value={q}
              onChange={(e) => {
                search(e.target.value);
                pick("");
              }}
            />
            {recipes.pending || (
              <select
                aria-label="Рецепт"
                value={recipe}
                onChange={(e) => pick(e.target.value)}
              >
                <option value="">Все рецепты</option>
                {recipes.items.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
            )}
            <div onClick={() => pick("")}>{recipes.pager}</div>
          </div>
        )}
        {notice && <p role="status">{notice}</p>}
        {invalid ? (
          <p role="alert">Проверьте даты</p>
        ) : (
          list.pending ||
          (!list.total ? (
            <div className="empty">Нет операций</div>
          ) : (
            list.items.map((e) => {
              const purchase = "entry_id" in e,
                stamp = purchase ? e.received_at : timestamp(e);
              return (
                <button
                  key={purchase ? e.entry_id : path(e)}
                  className="eventRow"
                  onClick={() => (purchase ? show(e) : select(e))}
                >
                  <i>
                    {purchase ? (
                      <ShoppingBasket />
                    ) : isCook(e) ? (
                      <ChefHat />
                    ) : (
                      <PackageMinus />
                    )}
                  </i>
                  <div>
                    {purchase ? "Покупка №" + e.entry_id : title(e)}
                    <sub>
                      {purchase
                        ? money(e.total_cost)
                        : isCook(e)
                          ? e.servings + " порц."
                          : e.reason_name}
                    </sub>
                  </div>
                  <span>
                    {name(e)}
                    <sub>
                      {format(day(stamp))} · {clock(stamp)}
                    </sub>
                  </span>
                  {!purchase && e.cancelled_at && (
                    <span className="pill gray">Отменено</span>
                  )}
                  <ChevronRight />
                </button>
              );
            })
          ))
        )}
        {list.pager}
      </article>
      {selected && (
        <OperationDialog
          event={selected}
          close={() => select(null)}
          update={sync}
        />
      )}
      {entry && (
        <dialog
          className="operation"
          ref={(el) => {
            if (el && !el.open) el.showModal();
          }}
          onCancel={(e) => (busy ? e.preventDefault() : show(undefined))}
        >
          <button
            disabled={busy}
            className="close"
            onClick={() => show(undefined)}
          >
            <X />
          </button>
          <h2>Покупка №{entry.entry_id}</h2>
          {batch ? (
            <Editor
              key={batch}
              id={batch}
              back={() => edit(0)}
              busy={busy}
              lock={lock}
              done={(ok) => sync(ok ? "Изменения сохранены" : "")}
            />
          ) : (
            <>
              <p>
                {name(entry)} · {format(day(entry.received_at))} ·{" "}
                {clock(entry.received_at)} МСК
              </p>
              {entry.items.map((i) => (
                <button
                  key={i.batch_id}
                  className="eventRow"
                  onClick={() => edit(i.batch_id)}
                >
                  <div>
                    {i.product_name} · {Number(i.initial_qty)} {i.unit}
                    <sub>
                      {i.expires_on
                        ? "До " + format(i.expires_on)
                        : "Срок неизвестен"}
                    </sub>
                  </div>
                  <span>{money(i.total_cost)}</span>
                  <ChevronRight />
                </button>
              ))}
              <section>
                Итого<b>{money(entry.total_cost)}</b>
              </section>
            </>
          )}
        </dialog>
      )}
    </main>
  );
}
function OperationDialog({
  event: e,
  close,
  update,
}: {
  event: Operation;
  close: () => void;
  update: (message: string) => void;
}) {
  const [confirm, ask] = useState(false),
    [busy, lock] = useState(false),
    [error, fail] = useState("");
  const stamp = timestamp(e);
  async function cancel() {
    if (busy) return;
    lock(true);
    try {
      await request<void>(path(e) + "/cancel", undefined, "POST");
      update("Операция отменена. Продукты возвращены в исходные партии.");
    } catch (err) {
      const problem = err as ApiError;
      fail(problem.message);
      lock(false);
    }
  }
  return (
    <dialog
      className="operation"
      ref={(el) => {
        if (el && !el.open) el.showModal();
      }}
      onCancel={(ev) => (busy ? ev.preventDefault() : close())}
    >
      <button
        disabled={busy}
        className="close"
        aria-label="Закрыть"
        onClick={close}
      >
        <X />
      </button>
      <small>
        {isCook(e)
          ? "Приготовление №" + e.cooking_id
          : "Списание №" + e.write_off_id}
      </small>
      <h2>{isCook(e) ? e.recipe_name : e.reason_name}</h2>
      <p>
        {name(e)} · {format(day(stamp))}, {clock(stamp)} МСК
      </p>
      {isCook(e) ? (
        <section>
          Порции<b>{e.servings}</b>
        </section>
      ) : (
        <>
          {e.items.map((item) => (
            <section key={item.batch_id}>
              <div>
                {item.product_name}
                <sub>Партия №{item.batch_id}</sub>
              </div>
              <b>
                {Number(item.qty)} {item.unit}
              </b>
            </section>
          ))}
          {e.comment && <p>{e.comment}</p>}
        </>
      )}
      {!e.cancelled_at && (
        <p className="costNote">
          {costs(e, isCook(e) ? "cook" : e.is_loss ? "loss" : "use")}
        </p>
      )}
      {e.cancelled_at ? (
        <p>
          Отменено {format(day(e.cancelled_at))}, {clock(e.cancelled_at)} МСК
        </p>
      ) : !e.can_cancel ? (
        <p>Отменить операцию может только её автор.</p>
      ) : error ? (
        <>
          <p role="alert">{error}</p>
          <button onClick={() => update("")}>Обновить историю</button>
        </>
      ) : confirm ? (
        <>
          <p>
            Вернуть продукты в исходные партии? Даты годности останутся
            прежними.
          </p>
          <button className="primary" disabled={busy} onClick={cancel}>
            Подтвердить отмену
          </button>
          <button className="next" disabled={busy} onClick={() => ask(false)}>
            Назад
          </button>
        </>
      ) : (
        <button className="primary" onClick={() => ask(true)}>
          <RotateCcw />
          {isCook(e) ? "Отменить приготовление" : "Отменить списание"}
        </button>
      )}
    </dialog>
  );
}
