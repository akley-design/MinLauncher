import { useCallback, useEffect, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";

type BetaStatus =
  | "loading"
  | "signed_out"
  | "none"
  | "pending"
  | "approved"
  | "rejected"
  | "unavailable";
type Language = "ru" | "uk";

type Copy = {
  title: string;
  loading: string;
  signedOut: string;
  intro: string;
  request: string;
  requesting: string;
  commentLabel: string;
  commentPlaceholder: string;
  pending: string;
  approved: string;
  rejected: string;
  unavailable: string;
  notLinked: string;
  alreadyRequested: string;
  apiUnavailable: string;
  genericError: string;
  retry: string;
};

const COPY: Record<Language, Copy> = {
  ru: {
    title: "БЕТА-ДОСТУП",
    loading: "Проверяем заявку…",
    signedOut: "Войдите в аккаунт MinLauncher, чтобы запросить доступ.",
    intro:
      "Оставьте заявку — решение придёт вам в Telegram от бота вместе с установщиком.",
    request: "Запросить доступ к бета-версии",
    requesting: "Отправляем…",
    commentLabel: "Комментарий (необязательно)",
    commentPlaceholder: "Например, конфигурация ПК для тестов",
    pending: "Заявка на рассмотрении. Решение придёт в Telegram.",
    approved: "Доступ одобрен! Установщик уже отправлен вам в Telegram.",
    rejected: "К сожалению, в доступе отказано.",
    unavailable: "Статус заявки недоступен",
    notLinked:
      "Сначала привяжите Telegram в настройках аккаунта, затем вернитесь сюда.",
    alreadyRequested: "У вас уже есть заявка на рассмотрении.",
    apiUnavailable: "Не удалось связаться с сервисом заявок. Попробуйте позже.",
    genericError: "Не удалось отправить заявку. Попробуйте ещё раз.",
    retry: "Повторить",
  },
  uk: {
    title: "БЕТА-ДОСТУП",
    loading: "Перевіряємо заявку…",
    signedOut: "Увійдіть в акаунт MinLauncher, щоб запросити доступ.",
    intro:
      "Залиште заявку — рішення надійде вам у Telegram від бота разом із встановлювачем.",
    request: "Запросити доступ до бета-версії",
    requesting: "Надсилаємо…",
    commentLabel: "Коментар (необов’язково)",
    commentPlaceholder: "Наприклад, конфігурація ПК для тестів",
    pending: "Заявка на розгляді. Рішення надійде в Telegram.",
    approved: "Доступ схвалено! Встановлювач уже надіслано вам у Telegram.",
    rejected: "На жаль, у доступі відмовлено.",
    unavailable: "Статус заявки недоступний",
    notLinked:
      "Спочатку прив’яжіть Telegram у налаштуваннях акаунта, потім поверніться сюди.",
    alreadyRequested: "У вас уже є заявка на розгляді.",
    apiUnavailable:
      "Не вдалося зв’язатися із сервісом заявок. Спробуйте пізніше.",
    genericError: "Не вдалося надіслати заявку. Спробуйте ще раз.",
    retry: "Повторити",
  },
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function apiCode(data: unknown): string | null {
  return isRecord(data) && typeof data.error === "string" ? data.error : null;
}

export function BetaRequestCard({
  client,
  userId,
  signedIn,
  language,
}: {
  client: Pick<SupabaseClient, "functions"> | null;
  userId: string | null;
  signedIn: boolean;
  language?: Language;
}) {
  const detectedLanguage: Language =
    language ??
    (typeof navigator !== "undefined" &&
    navigator.language.toLowerCase().startsWith("uk")
      ? "uk"
      : "ru");
  const copy = COPY[detectedLanguage];
  const [status, setStatus] = useState<BetaStatus>(
    signedIn ? "loading" : "signed_out",
  );
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  const refreshStatus = useCallback(async () => {
    if (!client || !signedIn) {
      setStatus(signedIn ? "unavailable" : "signed_out");
      return;
    }
    setBusy(true);
    setMessage("");
    try {
      const { data, error: invokeError } = await client.functions.invoke(
        "beta-request",
        { body: { action: "status" } },
      );
      if (invokeError || !isRecord(data) || typeof data.status !== "string") {
        throw new Error("status_unavailable");
      }
      if (
        data.status !== "none" &&
        data.status !== "pending" &&
        data.status !== "approved" &&
        data.status !== "rejected"
      ) {
        throw new Error("status_unavailable");
      }
      setStatus(data.status);
    } catch {
      setStatus((current) =>
        current === "pending" ||
        current === "approved" ||
        current === "rejected"
          ? current
          : "unavailable",
      );
      setMessage(copy.apiUnavailable);
    } finally {
      setBusy(false);
    }
  }, [client, signedIn, copy.apiUnavailable]);

  useEffect(() => {
    setMessage("");
    setComment("");
    setStatus(signedIn ? "loading" : "signed_out");
    if (signedIn) void refreshStatus();
  }, [userId, signedIn, refreshStatus]);

  async function submitRequest() {
    if (!client || !signedIn) return;
    setBusy(true);
    setMessage("");
    try {
      const { data, error: invokeError } = await client.functions.invoke(
        "beta-request",
        { body: { action: "create", comment: comment.trim() } },
      );
      if (invokeError || !isRecord(data)) {
        const code = apiCode(data);
        if (code === "telegram_not_linked") {
          setMessage(copy.notLinked);
          return;
        }
        if (code === "already_requested") {
          setMessage(copy.alreadyRequested);
          await refreshStatus();
          return;
        }
        throw new Error(code ?? "request_failed");
      }
      if (data.status !== "pending") throw new Error("invalid_response");
      setStatus("pending");
    } catch {
      setMessage(copy.genericError);
    } finally {
      setBusy(false);
    }
  }

  const statusText = {
    loading: copy.loading,
    signed_out: copy.signedOut,
    none: copy.intro,
    pending: copy.pending,
    approved: copy.approved,
    rejected: copy.rejected,
    unavailable: copy.unavailable,
  }[status];

  return (
    <section
      className="field field--email beta-request-card"
      aria-labelledby="beta-request-title"
    >
      <span id="beta-request-title">{copy.title}</span>
      <p className="beta-request-card__status" role="status" aria-live="polite">
        {statusText}
      </p>
      {!signedIn ? null : status === "none" ? (
        <>
          <label>
            {copy.commentLabel}
            <input
              type="text"
              value={comment}
              maxLength={500}
              placeholder={copy.commentPlaceholder}
              onChange={(event) => setComment(event.target.value)}
            />
          </label>
          <div className="beta-request-card__actions">
            <button
              className="button button--primary"
              type="button"
              disabled={busy}
              onClick={() => void submitRequest()}
            >
              {busy ? copy.requesting : copy.request}
            </button>
          </div>
        </>
      ) : status === "unavailable" ? (
        <button
          className="button button--ghost"
          type="button"
          disabled={busy}
          onClick={() => void refreshStatus()}
        >
          {copy.retry}
        </button>
      ) : null}
      {message ? (
        <small className="form-message form-message--error" role="alert">
          {message}
        </small>
      ) : null}
    </section>
  );
}
