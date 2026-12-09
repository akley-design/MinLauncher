// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, describe, expect, it, vi } from "vitest";

import { BetaRequestCard } from "./beta-request";

function makeClient(invoke: ReturnType<typeof vi.fn>) {
  return { functions: { invoke } } as unknown as SupabaseClient;
}

async function settle() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Beta access request card", () => {
  it("asks the signed-out visitor to sign in without calling the API", () => {
    const invoke = vi.fn();

    render(
      <BetaRequestCard
        client={makeClient(invoke)}
        userId={null}
        signedIn={false}
      />,
    );

    expect(screen.getByText(/войдите в аккаунт MinLauncher/i)).toBeTruthy();
    expect(invoke).not.toHaveBeenCalled();
  });

  it("shows the request form when there is no request yet", async () => {
    const invoke = vi.fn(async () => ({
      data: { status: "none" },
      error: null,
    }));

    render(
      <BetaRequestCard client={makeClient(invoke)} userId="user-1" signedIn />,
    );
    await settle();

    expect(
      screen.getByRole("button", { name: /запросить доступ к бета-версии/i }),
    ).toBeTruthy();
  });

  it("submits a request and shows the pending state", async () => {
    const invoke = vi.fn(
      async (_name: string, { body }: { body: { action: string } }) => {
        if (body.action === "status")
          return { data: { status: "none" }, error: null };
        return { data: { status: "pending", id: "request-1" }, error: null };
      },
    );

    render(
      <BetaRequestCard client={makeClient(invoke)} userId="user-1" signedIn />,
    );
    await settle();

    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: /запросить доступ/i }),
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(invoke).toHaveBeenCalledWith(
      "beta-request",
      expect.objectContaining({
        body: expect.objectContaining({ action: "create" }),
      }),
    );
    expect(screen.getByText(/заявка на рассмотрении/i)).toBeTruthy();
  });

  it("explains that telegram must be linked first", async () => {
    const invoke = vi.fn(
      async (_name: string, { body }: { body: { action: string } }) => {
        if (body.action === "status")
          return { data: { status: "none" }, error: null };
        return { data: { error: "telegram_not_linked" }, error: {} };
      },
    );

    render(
      <BetaRequestCard client={makeClient(invoke)} userId="user-1" signedIn />,
    );
    await settle();

    await act(async () => {
      fireEvent.click(
        screen.getByRole("button", { name: /запросить доступ/i }),
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(screen.getByText(/привяжите Telegram/i)).toBeTruthy();
  });

  it("shows the approved state without a form", async () => {
    const invoke = vi.fn(async () => ({
      data: { status: "approved", id: "request-1" },
      error: null,
    }));

    render(
      <BetaRequestCard client={makeClient(invoke)} userId="user-1" signedIn />,
    );
    await settle();

    expect(screen.getByText(/доступ одобрен/i)).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: /запросить доступ/i }),
    ).toBeNull();
  });
});
