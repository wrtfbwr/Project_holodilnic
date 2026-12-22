import React, { useEffect, useState } from "react";
import {
  ChefHat,
  PackageMinus,
  ChevronRight,
  RotateCcw,
  X,
  RefreshCw,
} from "lucide-react";
import { pages, request, ApiError } from "../api/api";
import "../styles/activity.css";

type User = { user_id: number; display_name: string | null };
type EventBase = User & { cancelled_at: string | null; can_cancel: boolean };
type Cooking = EventBase & {
  cooking_id: number;
  recipe_name: string;
  servings: number;
  cooked_at: string;
};
type WriteOff = EventBase & {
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
const perPage = 15;
export function Activity({ refresh }: { refresh: () => void }) {
  const [events, setEvents] = useState<Operation[]>([]);

  const [version, reload] = useState(0),
    [loading, load] = useState(true),
    [error, fail] = useState(""),
    [notice, say] = useState("");
  const [tab, choose] = useState(0),
    [state, status] = useState(""),
    [user, filter] = useState(""),
    [from, start] = useState(""),
    [to, end] = useState("");
  const [limit, more] = useState(perPage),
    [selected, select] = useState<Operation | null>(null);

  useEffect(() => {
    let active = true;
    load(true);
    fail("");
    const get = async () => {
      const [cook, write] = await Promise.all([
        pages<Cooking>("/cookings"),
        pages<WriteOff>("/write-offs"),
      ]);
      if (active)
        setEvents(
          [...cook.items, ...write.items].sort(
            (a, b) => Date.parse(timestamp(b)) - Date.parse(timestamp(a)),
          ),
        );
    };
    get()
      .catch((e) => {
        if (active) fail(e.message);
      })
      .finally(() => {
        if (active) load(false);
      });
    return () => {
      active = false;
    };
  }, [version]);
  const people = new Map(
    events.map((e) => [String(e.user_id), name(e)] as const),
  );
  const match = (e: User, d: string) =>
    (!user || user === String(e.user_id)) &&
    (!from || d >= from) &&
    (!to || d <= to);
  const rows = events.filter(
    (e) =>
      match(e, day(timestamp(e))) &&
      (!tab || (tab === 1 ? isCook(e) : !isCook(e))) &&
      (!state || Boolean(e.cancelled_at) === (state === "cancelled")),
  );

  const count = rows.length;
  function reset() {
    start("");
    end("");
    status("");
    filter("");
    more(perPage);
  }
  function sync() {
    reload((v) => v + 1);
    refresh();
  }
  return (
    <main className="activity">
      <section>
        <div>
          <h1>История</h1>Общий холодильник · Московское время
        </div>
        <button
          className="primary"
          disabled={loading}
          onClick={() => {
            say("");
            sync();
          }}
        >
          <RefreshCw />
          Обновить
        </button>
      </section>
      <article>
        <div className="filters">
          {["Все операции", "Приготовления", "Списания"].map((t, i) => (
            <button
              key={i}
              className={tab === i ? "primary" : ""}
              onClick={() => {
                choose(i);
                more(perPage);
                say("");
              }}
            >
              {t}
            </button>
          ))}
        </div>
        <div className="period" onChange={() => more(perPage)}>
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
              {Array.from(people, ([id, n]) => (
                <option key={id} value={id}>
                  {n}
                </option>
              ))}
            </select>
          </label>

          <label>
            Состояние
            <select value={state} onChange={(e) => status(e.target.value)}>
              <option value="">Все</option>
              <option value="active">Действующие</option>
              <option value="cancelled">Отменённые</option>
            </select>
          </label>

          <button onClick={reset}>Сбросить</button>
        </div>
        {notice && <p role="status">{notice}</p>}
        {loading ? (
          <p>Загрузка…</p>
        ) : error ? (
          <p role="alert">{error} · Повторите загрузку кнопкой «Обновить».</p>
        ) : from && to && to < from ? (
          <p role="alert">Конец периода раньше начала</p>
        ) : !count ? (
          <div className="empty">За выбранный период записей нет</div>
        ) : (
          <>
            {rows.slice(0, limit).map((e, i) => {
              const stamp = timestamp(e),
                date = day(stamp);
              return (
                <React.Fragment key={path(e)}>
                  {(!i || date !== day(timestamp(rows[i - 1]))) && (
                    <h3>{format(date)}</h3>
                  )}
                  <button className="eventRow" onClick={() => select(e)}>
                    <i>{isCook(e) ? <ChefHat /> : <PackageMinus />}</i>
                    <div>
                      {title(e)}
                      <sub>
                        {isCook(e)
                          ? "Приготовление · " + e.servings + " порц."
                          : "Списание · " + e.reason_name}
                      </sub>
                    </div>
                    <span>
                      {name(e)}
                      <sub>{clock(stamp)}</sub>
                    </span>
                    {e.cancelled_at && (
                      <span className="pill gray">Отменено</span>
                    )}
                    <ChevronRight />
                  </button>
                </React.Fragment>
              );
            })}
            {limit < count && (
              <button className="next" onClick={() => more(limit + perPage)}>
                Показать ещё · {count - limit}
              </button>
            )}
          </>
        )}
      </article>
      {selected && (
        <OperationDialog
          event={selected}
          close={() => select(null)}
          update={(message) => {
            select(null);
            say(message);
            sync();
          }}
        />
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
      await request(path(e) + "/cancel");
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
