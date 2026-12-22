export type Category = { id: number; name: string };
export type Product = Category & { category_id: number; unit: string };
export type Item = {
  product_id: number;
  qty: string;
  total_cost: string;
  expires_on: string | null;
  comment?: string;
};
export type Batch = {
  batch_id: number;
  product_id: number;
  product_name: string;
  remaining_qty: string;
  unit: string;
  expires_on: string | null;
  expiry_status: "expired" | "valid" | "unknown";
};
type Page<T> = {
  items: T[];
  limit: number;
  offset: number;
  total: number;
  as_of_date?: string;
};
export class ApiError extends Error {
  constructor(
    message: string,
    public fields: Record<string, string> = {},
    public status = 0,
  ) {
    super(message);
  }
}
export async function request<T>(
  path: string,
  body?: unknown,
  method = "POST",
): Promise<T> {
  const res = await fetch(path, {
    credentials: "include",
    ...(path === "/auth/logout" || path.endsWith("/cancel")
      ? { method: "POST" }
      : body
        ? {
            method,
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          }
        : method === "DELETE"
          ? { method }
          : {}),
  }).catch(() => {
    throw new ApiError(
      "Нет связи с сервером. Проверьте подключение и повторите попытку.",
    );
  });
  if (res.status === 401 && !path.startsWith("/auth/"))
    window.dispatchEvent(new Event("session-ended"));
  if (res.status === 204) return undefined as T;
  const json = await res.json().catch(() => null);
  if (res.ok && json === null)
    throw new ApiError(
      "Сервер вернул некорректный ответ. Проверьте подключение к API.",
    );
  if (!res.ok)
    throw new ApiError(
      res.status === 401
        ? "Войдите в аккаунт для продолжения"
        : json?.message || "Ошибка сервера " + res.status,
      json?.fields,
      res.status,
    );
  return json;
}
export async function pages<T>(path: string) {
  const items: T[] = [];
  for (;;) {
    const page = await request<Page<T>>(
      path +
        (path.includes("?") ? "&" : "?") +
        "limit=100&offset=" +
        items.length,
    );
    items.push(...page.items);
    if (items.length >= page.total) return { items, date: page.as_of_date };
    if (!page.items.length) throw new Error("Не удалось загрузить все записи");
  }
}
export const normalize = (text: string) =>
  text.trim().toLowerCase().replaceAll("ё", "е").replace(/\s+/g, " ");
export async function catalog() {
  const [list, categories] = await Promise.all([
    pages<Product>("/products"),
    request<Category[]>("/categories"),
  ]);
  return { products: list.items, categories };
}
export async function createProduct(input: Omit<Product, "id">) {
  return request<Product>("/products", input);
}
export async function purchase(items: Item[]) {
  return request<{ entry_id: number }>("/entries", {
    kind: "purchase",
    items,
  });
}
export const fridge = () => pages<Batch>("/fridge");
export type Profile = { id: number; display_name: string };
type Credentials = { login: string; password: string };
export const register = (input: Credentials & { display_name: string }) =>
  request<Profile>("/auth/register", input);
export const login = (input: Credentials) =>
  request<Profile>("/auth/login", input);
export async function me(): Promise<Profile | null> {
  try {
    return await request<Profile>("/auth/me");
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) return null;
    throw e;
  }
}
export async function logout() {
  await request("/auth/logout");
}
export type BatchInfo = Omit<Batch, "expiry_status"> & {
  initial_qty: string;
  total_cost: string | null;
  comment: string | null;
  kind: string;
  received_at: string;
  can_edit: boolean;
  can_delete: boolean;
};
export type Reason = { id: number; name: string; is_loss: boolean };
export const batchInfo = (id: number) => request<BatchInfo>("/batches/" + id);
export const editBatch = (
  id: number,
  body: Pick<
    BatchInfo,
    "product_id" | "initial_qty" | "total_cost" | "expires_on" | "comment"
  >,
) => request<BatchInfo>("/batches/" + id, body, "PUT");
export const deleteBatch = (id: number) =>
  request<void>("/batches/" + id, undefined, "DELETE");
export const reasons = () => request<Reason[]>("/write-off-reasons");
export const writeOff = (
  reason_id: number,
  items: {
    batch_id: number;
    qty: string;
    expected_remaining: string;
    confirm_unknown: boolean;
  }[],
  comment: string,
) =>
  request<{ write_off_id: number }>("/write-offs", {
    reason_id,
    items,
    comment: comment.trim() || null,
  });
