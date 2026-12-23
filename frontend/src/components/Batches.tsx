import { costs } from "./Lists";
import { useEffect, useState } from "react";
import { ChevronRight, Plus, Trash2 } from "lucide-react";
import {
  ApiError,
  Batch,
  BatchInfo,
  Reason,
  batchInfo,
  editBatch,
  deleteBatch,
  reasons,
  writeOff,
} from "../api/api";
import type { Group } from "../pages/Stock";
import "../styles/batches.css";

type Actions = {
  busy: boolean;
  lock: (value: boolean) => void;
  done: (saved: boolean, text?: string) => void;
};
function date(value: string | null) {
  return value ? value.split("-").reverse().join(".") : "Срок неизвестен";
}
const decimal = (s: string) => s.trim().replace(",", ".");
function valid(q: string, unit: string) {
  return (
    /^\d{1,11}(\.\d{1,3})?$/.test(q) &&
    Number(q) > 0 &&
    (unit !== "шт" || Number.isInteger(Number(q)))
  );
}
function useAction({ lock, done }: Actions) {
  const [error, set] = useState(""),
    [retry, reset] = useState(false);
  async function save(fn: () => Promise<unknown>) {
    lock(true);
    set("");
    try {
      const result = await fn();
      done(true, typeof result === "string" ? result : undefined);
    } catch (e) {
      const err = e as ApiError;
      set([err.message, ...Object.values(err.fields || {})].join(" "));
      reset([403, 404, 409].includes(err.status));
    } finally {
      lock(false);
    }
  }
  return {
    save,
    fail: set,
    feedback: (
      <div role="alert">
        {error}
        {retry && (
          <button type="button" onClick={() => done(false)}>
            Обновить холодильник
          </button>
        )}
      </div>
    ),
  };
}

export function Batches({
  group,
  add,
  ...actions
}: Actions & { group: Group; add: () => void }) {
  const [id, select] = useState(0),
    [writing, start] = useState(false);
  if (writing)
    return (
      <WriteOff {...actions} rows={group.parts} back={() => start(false)} />
    );
  if (id) return <Editor {...actions} id={id} back={() => select(0)} />;
  return (
    <div className="details">
      <sub>{group.category}</sub>
      <section>
        Общий остаток
        <strong>
          {group.qty} {group.unit}
        </strong>
      </section>
      <small>Партии продукта</small>
      {group.parts.map((b) => (
        <button
          className="batchRow"
          key={b.batch_id}
          onClick={() => select(b.batch_id)}
        >
          <span>
            {Number(b.remaining_qty)} {b.unit}
            <sub>Партия №{b.batch_id}</sub>
          </span>
          <span
            className={
              "pill " +
              (b.d < 0
                ? "red"
                : b.d <= 2
                  ? "yellow"
                  : b.expires_on
                    ? "green"
                    : "gray")
            }
          >
            {b.expires_on ? (b.d < 0 ? "Истёк " : "До ") : ""}
            {date(b.expires_on)}
          </span>
          <ChevronRight />
        </button>
      ))}
      <button className="primary" onClick={add}>
        <Plus />
        Добавить ещё
      </button>
      <button onClick={() => start(true)}>Списать</button>
    </div>
  );
}

export function Editor({
  id,
  back,
  ...actions
}: Actions & { id: number; back: () => void }) {
  const [batch, set] = useState<BatchInfo>(),
    [error, fail] = useState("");
  useEffect(() => {
    batchInfo(id)
      .then(set)
      .catch((e) => fail(e.message));
  }, [id]);
  if (!batch)
    return (
      <>
        {error || "Загрузка…"}
        <button onClick={() => (error ? actions.done(false) : back())}>
          {error ? "Обновить холодильник" : "Назад"}
        </button>
      </>
    );
  return <EditForm batch={batch} back={back} {...actions} />;
}
function EditForm({
  batch: b,
  back,
  ...actions
}: Actions & { batch: BatchInfo; back: () => void }) {
  const [qty, change] = useState(String(b.initial_qty)),
    [cost, price] = useState(String(b.total_cost ?? "")),
    [expiry, expires] = useState(b.expires_on || ""),
    [comment, note] = useState(b.comment || ""),
    [remove, confirm] = useState(false);
  const { save, fail, feedback } = useAction(actions);
  const used = +(Number(b.initial_qty) - Number(b.remaining_qty)).toFixed(3);
  function submit() {
    const q = decimal(qty),
      c = decimal(cost);
    if (!valid(q, b.unit) || Number(q) < used)
      return fail(
        "Проверьте количество. Оно должно быть положительным и не меньше уже использованного. Штуки указывайте целыми.",
      );
    if ((c || b.kind === "purchase") && !/^\d{1,12}(\.\d{1,2})?$/.test(c))
      return fail("Укажите общую стоимость с точностью до копеек.");
    save(() =>
      editBatch(b.batch_id, {
        product_id: b.product_id,
        initial_qty: q,
        total_cost: c || null,
        expires_on: expiry || null,
        comment: comment.trim() || null,
      }),
    );
  }
  return (
    <div className="batchForm">
      <fieldset disabled={actions.busy}>
        <strong>
          Партия №{b.batch_id} ·{" "}
          {new Date(b.received_at).toLocaleDateString("ru", {
            timeZone: "Europe/Moscow",
          })}
        </strong>
        {remove ? (
          <>
            <p>
              Удалить партию «{b.product_name}» целиком ({b.remaining_qty}{" "}
              {b.unit})? Это действие нельзя отменить.
            </p>
            <button
              className="primary danger"
              onClick={() => save(() => deleteBatch(b.batch_id))}
            >
              Подтвердить удаление
            </button>
            <button onClick={() => confirm(false)}>Отмена</button>
          </>
        ) : (
          <>
            <p>
              Осталось {b.remaining_qty} {b.unit} · Использовано {used} {b.unit}
            </p>
            <fieldset disabled={!b.can_edit}>
              <label>
                Исходное количество, {b.unit}
                <input
                  inputMode="decimal"
                  value={qty}
                  onChange={(e) => change(e.target.value)}
                />
              </label>
              <label>
                Стоимость всей партии, ₽
                <input
                  inputMode="decimal"
                  value={cost}
                  onChange={(e) => price(e.target.value)}
                />
              </label>
              <label>
                Годен до
                <input
                  type="date"
                  value={expiry}
                  onChange={(e) => expires(e.target.value)}
                />
              </label>
              <label>
                Комментарий
                <input
                  maxLength={300}
                  value={comment}
                  onChange={(e) => note(e.target.value)}
                />
              </label>
            </fieldset>
            {!b.can_edit ? (
              <p>Изменять партию может только её автор.</p>
            ) : (
              <>
                <button className="primary" onClick={submit}>
                  Сохранить изменения
                </button>
                {b.can_delete ? (
                  <button
                    className="remove"
                    onClick={() => {
                      fail("");
                      confirm(true);
                    }}
                  >
                    <Trash2 />
                    Удалить партию
                  </button>
                ) : (
                  <p>Использованную партию удалить нельзя.</p>
                )}
              </>
            )}
            <button onClick={back}>К списку партий</button>
          </>
        )}
        {feedback}
      </fieldset>
    </div>
  );
}
export function WriteOff({
  rows,
  back,
  bulk = false,
  ...actions
}: Actions & { rows: Batch[]; back: () => void; bulk?: boolean }) {
  const [list, set] = useState<Reason[]>([]),
    [reason, choose] = useState(0),
    [comment, note] = useState(""),
    [unknown, confirm] = useState(false);
  const [amounts, update] = useState<Record<number, string>>(() =>
    Object.fromEntries(
      rows
        .filter(() => bulk || rows.length === 1)
        .map((b) => [b.batch_id, String(b.remaining_qty)]),
    ),
  );
  const { save, fail, feedback } = useAction(actions);
  const [attempt, retry] = useState(0);
  const expired = "Истёк срок годности";
  useEffect(() => {
    reasons()
      .then((data) => {
        set(data);
        if (bulk) choose(data.find((r) => r.name === expired)?.id || 0);
      })
      .catch((e) => fail(e.message));
  }, [attempt]);
  const selected = rows.filter((b) => b.batch_id in amounts);
  const current = list.find((r) => r.id === reason);
  const needCheck =
    current && !current.is_loss && selected.some((b) => !b.expires_on);
  function submit() {
    if (!selected.length || !current)
      return fail("Выберите партии и причину списания.");
    if (needCheck && !unknown)
      return fail("Подтвердите неизвестный срок годности.");
    if (!current.is_loss && selected.some((b) => b.expiry_status === "expired"))
      return fail("Просроченный продукт нельзя списать как съеденный.");
    if (
      current.name === expired &&
      selected.some((b) => b.expiry_status !== "expired")
    )
      return fail(
        "Укажите другую причину или оставьте только просроченные партии.",
      );
    const items: Parameters<typeof writeOff>[1] = [];
    for (const b of selected) {
      const qty = decimal(amounts[b.batch_id]);
      if (!valid(qty, b.unit) || Number(qty) > Number(b.remaining_qty))
        return fail(
          "Партия №" +
            b.batch_id +
            ": укажите количество больше нуля в пределах остатка. " +
            (b.unit === "шт"
              ? "Штуки нельзя делить."
              : "Допустимо до трёх знаков после запятой."),
        );
      items.push({
        batch_id: b.batch_id,
        expected_product_id: b.product_id,
        qty,
        expected_remaining: String(b.remaining_qty),
        confirm_unknown: !b.expires_on && unknown,
      });
    }
    save(
      async () =>
        "Списание сохранено. " +
        costs(
          await writeOff(reason, items, comment),
          current.is_loss ? "loss" : "use",
        ),
    );
  }
  return (
    <div className="batchForm">
      <fieldset disabled={actions.busy}>
        <small>
          Выбрано партий · {selected.length} из {rows.length}
        </small>
        {rows.map((b) => {
          const id = b.batch_id,
            checked = id in amounts;
          return (
            <div key={id} className="usage">
              <label>
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() => {
                    const next = { ...amounts };
                    if (checked) delete next[id];
                    else next[id] = String(b.remaining_qty);
                    update(next);
                    confirm(false);
                    fail("");
                  }}
                />
                <div>
                  {b.product_name} · №{id}
                  <sub>
                    {date(b.expires_on)} · Остаток {b.remaining_qty} {b.unit}
                  </sub>
                </div>
              </label>
              {checked && (
                <label>
                  Списать, {b.unit}
                  <input
                    inputMode="decimal"
                    value={amounts[id]}
                    onChange={(e) =>
                      update({ ...amounts, [id]: e.target.value })
                    }
                  />
                </label>
              )}
            </div>
          );
        })}
        <label>
          Причина списания
          <select
            value={reason}
            onChange={(e) => {
              choose(+e.target.value);
              confirm(false);
              fail("");
            }}
          >
            <option value={0}>Выберите причину</option>
            {list.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>
        </label>
        {needCheck && (
          <label className="ack">
            <input
              type="checkbox"
              checked={unknown}
              onChange={(e) => confirm(e.target.checked)}
            />
            Подтверждаю списание с неизвестным сроком годности
          </label>
        )}
        <label>
          Комментарий
          <input
            maxLength={300}
            placeholder="Необязательно"
            value={comment}
            onChange={(e) => note(e.target.value)}
          />
        </label>
        {feedback}
        {!list.length ? (
          <button
            onClick={() => {
              fail("");
              retry(attempt + 1);
            }}
          >
            Загрузить причины повторно
          </button>
        ) : (
          <button
            className="primary"
            disabled={!selected.length || !reason}
            onClick={submit}
          >
            Подтвердить списание
          </button>
        )}
        <button onClick={back}>Отмена</button>
      </fieldset>
    </div>
  );
}
