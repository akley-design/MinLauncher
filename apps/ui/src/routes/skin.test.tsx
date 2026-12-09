/**
 * The skin studio.
 *
 * The canvas is not available in the test environment, so the tests hold
 * the parts around it: the screen offers an instance, tells the player
 * when there is none, and shows the editor controls.
 */

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { InstanceList } from "../ipc/types";

import type { ReactNode } from "react";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, children }: { to: string; children: ReactNode }) => (
    <a href={`#${to}`}>{children}</a>
  ),
}));

const listInstances = vi.fn<() => Promise<InstanceList>>();
const readInstanceSkin = vi.fn<() => Promise<null>>();
const instanceSkinSupported = vi.fn<() => Promise<boolean>>();
const saveInstanceSkin = vi.fn<() => Promise<void>>();
const clearInstanceSkin = vi.fn<() => Promise<void>>();

vi.mock("../ipc/client", async () => {
  const actual = await vi.importActual<typeof import("../ipc/client")>("../ipc/client");
  return {
    ...actual,
    listInstances: () => listInstances(),
    readInstanceSkin: () => readInstanceSkin(),
    instanceSkinSupported: () => instanceSkinSupported(),
    saveInstanceSkin: () => saveInstanceSkin(),
    clearInstanceSkin: () => clearInstanceSkin(),
  };
});

import { SkinRoute } from "./skin";

function renderScreen() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return render(
    <QueryClientProvider client={client}>
      <SkinRoute />
    </QueryClientProvider>,
  );
}

describe("the skin studio", () => {
  beforeEach(() => {
    listInstances.mockReset();
    readInstanceSkin.mockReset();
    instanceSkinSupported.mockReset();
    saveInstanceSkin.mockReset();
    clearInstanceSkin.mockReset();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((() => null) as never);

    listInstances.mockResolvedValue({
      instances: [
        {
          id: "fabric-1",
          version_id: "fabric-loader-0.16.9-1.21.4",
          name: "Fabric",
          game_dir: "C:/instances/fabric-1",
          java_path: null,
          jvm_args: null,
          created_at: "2026-11-25T00:00:00Z",
        },
      ],
    });
    readInstanceSkin.mockResolvedValue(null);
    instanceSkinSupported.mockResolvedValue(true);
    saveInstanceSkin.mockResolvedValue(undefined);
    clearInstanceSkin.mockResolvedValue(undefined);
  });

  it("shows the editor for the first instance", async () => {
    renderScreen();

    expect(await screen.findByText("Текстура 64×64")).toBeInTheDocument();
    expect(screen.getByLabelText("Инстанс")).toHaveValue("fabric-1");
    const apply = await screen.findByRole("button", { name: "Применить" });
    await waitFor(() => expect(apply).toBeEnabled());
    expect(screen.getAllByRole("button", { name: "Кисть" }).length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "Голова" })).toBeInTheDocument();
  });

  it("explains that a skin needs an instance", async () => {
    listInstances.mockResolvedValue({ instances: [] });
    renderScreen();

    expect(await screen.findByText("Нет инстансов")).toBeInTheDocument();
  });
});
