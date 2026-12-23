export function Brand() {
  return (
    <strong>
      <svg width="35" height="35" viewBox="0 0 36 36" fill="#dbfa89">
        <path d="M2 15h32v6q0 12-11 12H13Q2 33 2 21zm15-3Q5 13 5 2q12 0 12 10m2 0Q20 0 34 1 32 13 19 12" />
      </svg>
      FoodStock
    </strong>
  );
}
import React, { useEffect, useState } from "react";
import { Eye, EyeOff, LogOut, ArrowRight, ChevronDown } from "lucide-react";
import { ApiError, Profile, register, login, logout, me } from "../api/api";
import art from "../assets/burrito.webp";
import "../styles/session.css";

export function Account({
  profile,
  exit,
}: {
  profile: Profile;
  exit: () => void;
}) {
  const [show, toggle] = useState(false),
    [busy, lock] = useState(false),
    [error, fail] = useState(false);
  const initials = profile.display_name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((s) => s[0])
    .join("")
    .toUpperCase();
  return (
    <div
      className="account"
      onKeyDown={(e) => {
        if (e.key === "Escape") toggle(false);
      }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) toggle(false);
      }}
    >
      <button aria-expanded={show} onClick={() => toggle(!show)}>
        <span>{profile.display_name}</span>
        <i>{initials}</i>
        <ChevronDown />
      </button>
      {show && (
        <div>
          <strong>{profile.display_name}</strong>
          <button
            disabled={busy}
            onClick={async () => {
              lock(true);
              try {
                await logout();
                exit();
              } catch (e) {
                if (e instanceof ApiError && e.status === 401) exit();
                else fail(true);
              } finally {
                lock(false);
              }
            }}
          >
            <LogOut />
            Выйти
          </button>
          {error && "Не удалось выйти. Попробуйте ещё раз."}
        </div>
      )}
    </div>
  );
}
export function Session({
  children,
}: {
  children: (profile: Profile, exit: () => void) => React.ReactNode;
}) {
  const [profile, set] = useState<Profile | null>(),
    [failed, fail] = useState(false);
  function check() {
    fail(false);
    me()
      .then(set)
      .catch(() => fail(true));
  }
  useEffect(() => {
    check();
    const reset = () => set(null);
    window.addEventListener("session-ended", reset);
    return () => window.removeEventListener("session-ended", reset);
  }, []);
  if (profile) return children(profile, () => set(null));
  if (profile === undefined)
    return (
      <div className="checking">
        {failed ? (
          <button onClick={check}>
            Не удалось проверить сессию. Повторить
          </button>
        ) : (
          "Загрузка…"
        )}
      </div>
    );
  return <Auth enter={set} />;
}
function Auth({ enter }: { enter: (p: Profile) => void }) {
  const [signup, mode] = useState(false),
    [busy, lock] = useState(false),
    [visible, reveal] = useState(false);
  const [errors, report] = useState<Record<string, string>>({}),
    [notice, say] = useState("");
  const [values, update] = useState({
    login: "",
    display_name: "",
    password: "",
    confirm: "",
  });
  function switchMode(next: boolean) {
    mode(next);
    report({});
    say("");
    reveal(false);
    update({ ...values, password: "", confirm: "" });
  }
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    const input = { login: values.login.trim(), password: values.password },
      name = values.display_name.trim();
    const issues: Record<string, string> = {};
    if (!input.login) issues.login = "Введите логин";
    if (!input.password.trim()) issues.password = "Введите пароль";
    if (signup && !name) issues.display_name = "Введите имя";
    if (signup && [...input.password].length < 15)
      issues.password = "Введите не менее 15 символов";
    if ([...input.password].length > 128)
      issues.password = "Максимум 128 символов";
    if ([...input.login].length > 128) issues.login = "Максимум 128 символов";
    if (signup && [...name].length > 128)
      issues.display_name = "Максимум 128 символов";
    if (signup && values.confirm !== input.password)
      issues.confirm = "Пароли не совпадают";
    report(issues);
    say("");
    if (Object.keys(issues).length) return;
    lock(true);
    try {
      if (signup) {
        await register({ ...input, display_name: name });
        switchMode(false);
        say("Аккаунт создан. Введите пароль для входа.");
      } else enter(await login(input));
    } catch (e) {
      const err = e as ApiError;
      report(
        err.status === 401
          ? { general: "Неверный логин или пароль" }
          : err.status === 409
            ? { login: "Этот логин уже занят" }
            : { general: err.message, ...err.fields },
      );
    } finally {
      lock(false);
    }
  }
  function field(key: keyof typeof values, title: string) {
    const secret = key === "password" || key === "confirm";
    return (
      <div className="authField">
        <label htmlFor={key}>{title}</label>
        <div>
          <input
            id={key}
            name={key}
            autoComplete={
              secret
                ? signup
                  ? "new-password"
                  : "current-password"
                : key === "login"
                  ? "username"
                  : "name"
            }
            type={secret && !visible ? "password" : "text"}
            value={values[key]}
            onChange={(e) => {
              update({ ...values, [key]: e.target.value });
              report({ ...errors, [key]: "", general: "" });
            }}
          />
          {key === "password" && (
            <button
              type="button"
              aria-label={visible ? "Скрыть пароль" : "Показать пароль"}
              onClick={() => reveal(!visible)}
            >
              {visible ? <EyeOff /> : <Eye />}
            </button>
          )}
        </div>
        {errors[key] && <em>{errors[key]}</em>}
      </div>
    );
  }
  return (
    <div className="welcome">
      <div className="authCard">
        <div className="intro">
          <Brand />
          <img src={art} alt="" />
          <div>Общий холодильник</div>
        </div>
        <form onSubmit={submit}>
          <fieldset disabled={busy}>
            <h1>{signup ? "Регистрация" : "Вход"}</h1>
            {notice && <p role="status">{notice}</p>}
            {signup && field("display_name", "Имя")}
            {field("login", "Логин")}
            {field("password", signup ? "Пароль · от 15 символов" : "Пароль")}
            {signup && field("confirm", "Повторите пароль")}
            <em role="alert">{errors.general}</em>
            <button className="primary">
              {busy ? "Подождите…" : signup ? "Создать аккаунт" : "Войти"}
              <ArrowRight />
            </button>
            <button
              className="change"
              type="button"
              onClick={() => switchMode(!signup)}
            >
              {signup ? "Уже есть аккаунт? Войти" : "Зарегистрироваться"}
            </button>
          </fieldset>
        </form>
      </div>
    </div>
  );
}
