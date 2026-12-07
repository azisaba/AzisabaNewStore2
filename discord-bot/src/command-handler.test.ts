import { describe, expect, it, vi } from "vitest";

import {
  buildStoreModal,
  executeStoreModal,
  executeStoreCommand,
  parseAllowedUserIds,
  parseStoreCommand,
} from "./command-handler";
import { callStoreAdminApi } from "./store-api";
import type { Env, Interaction } from "./types";

describe("parseAllowedUserIds", () => {
  it("accepts exact Discord user ids", () => {
    expect([
      ...parseAllowedUserIds('["123456789012345678","987654321098765432"]'),
    ]).toEqual(["123456789012345678", "987654321098765432"]);
  });

  it("rejects non-array and non-numeric values", () => {
    expect(() => parseAllowedUserIds('"123"')).toThrow();
    expect(() => parseAllowedUserIds('["admin"]')).toThrow();
  });
});

describe("parseStoreCommand", () => {
  it("maps a product update command to an API payload", () => {
    const interaction = {
      data: {
        name: "store",
        options: [
          {
            name: "product",
            type: 2,
            options: [
              {
                name: "update",
                type: 1,
                options: [
                  { name: "id", type: 4, value: 5 },
                  { name: "hidden", type: 5, value: true },
                  { name: "once", type: 5, value: true },
                ],
              },
            ],
          },
        ],
      },
    } as Interaction;
    expect(parseStoreCommand(interaction)).toEqual({
      action: "update",
      payload: { kind: "product", id: 5, hidden: true, once: true },
    });
  });

  it("opens create in a modal with a multiline description", async () => {
    const interaction = {
      data: {
        name: "store",
        options: [
          {
            name: "product",
            type: 2,
            options: [
              {
                name: "create",
                type: 1,
                options: [
                  { name: "price", type: 4, value: 500 },
                  { name: "hidden", type: 5, value: true },
                  { name: "once", type: 5, value: true },
                ],
              },
            ],
          },
        ],
      },
    } as Interaction;
    const modal = (await buildStoreModal(interaction, {} as Env)) as {
      type: number;
      data: {
        custom_id: string;
        components: Array<{
          component: { custom_id: string; style: number };
        }>;
      };
    };
    expect(modal.type).toBe(9);
    expect(modal.data.custom_id).toBe("store|product|create|0|500|1|1");
    expect(
      modal.data.components
        .map((row) => row.component)
        .find((component) => component.custom_id === "description")?.style,
    ).toBe(2);
  });
});

vi.mock("./store-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./store-api")>()),
  callStoreAdminApi: vi.fn(),
}));

it.each([
  ["|1", { once: true }],
  ["|0", { once: false }],
  ["", {}],
])(
  "通常商品の更新Modalは指定された once だけをAPIに渡す (%s)",
  async (suffix, expected) => {
    const env = {} as Env;
    vi.mocked(callStoreAdminApi).mockResolvedValue({
      product: { id: 5, name: "商品", price: 500, ...expected },
    });
    await executeStoreModal(
      {
        user: { id: "12345" },
        data: { custom_id: `store|product|update|5|-|-${suffix}` },
      } as Interaction,
      env,
    );
    expect(callStoreAdminApi).toHaveBeenLastCalledWith(env, "update", {
      actor_user_id: "12345",
      kind: "product",
      id: 5,
      ...expected,
    });
  },
);

it.each(["product", "sara"])(
  "prefills the %s update modal and only sends changed fields",
  async (kind) => {
    const env = {} as Env;
    const product = {
      kind,
      id: 5,
      name: "商品名",
      description: "1行目\n2行目",
      image_url: "https://example.com/product.png",
      stripe_id: "stripe_1",
      tags: "a b",
      hidden: true,
      price: 500,
    };
    const api = vi.mocked(callStoreAdminApi);
    api
      .mockResolvedValueOnce({ products: [product] })
      .mockResolvedValueOnce({ product });
    const user = { id: "12345" };
    const modal = (await buildStoreModal(
      {
        user,
        data: {
          name: "store",
          options: [
            {
              name: kind,
              type: 2,
              options: [
                {
                  name: "update",
                  type: 1,
                  options: [{ name: "id", type: 4, value: 5 }],
                },
              ],
            },
          ],
        },
      } as Interaction,
      env,
    )) as {
      data: {
        custom_id: string;
        components: NonNullable<NonNullable<Interaction["data"]>["components"]>;
      };
    };
    expect(api).toHaveBeenLastCalledWith(
      env,
      "list",
      { actor_user_id: user.id, kind, include_hidden: true },
      expect.any(AbortSignal),
    );
    const values = modal.data.components.map((row) => row.component?.value);
    expect(values).toEqual([
      product.name,
      product.description,
      product.image_url,
      ...(kind === "product" ? [product.tags] : []),
      product.stripe_id,
    ]);
    await executeStoreModal(
      {
        user,
        data: {
          ...modal.data,
          components: modal.data.components.map((row) => ({
            component: {
              ...row.component,
              value:
                row.component?.value === product.name
                  ? "新しい名前"
                  : row.component?.value?.replaceAll("\n", "\r\n"),
            },
          })),
        },
      } as Interaction,
      env,
    );
    expect(api).toHaveBeenLastCalledWith(env, "update", {
      actor_user_id: user.id,
      kind,
      id: 5,
      name: "新しい名前",
    });
  },
);

it("paginates the list and keeps hidden products enabled on navigation", async () => {
  const env = {} as Env;
  const products = Array.from({ length: 12 }, (_, index) => ({
    id: index + 1,
    kind: "product",
    name: "商品",
    price: 500,
    hidden: index === 11,
    once: index === 11,
    stripe_id: "price_test",
  }));
  const api = vi.mocked(callStoreAdminApi);
  api.mockResolvedValue({ products });
  const user = { id: "12345" };
  const first = await executeStoreCommand(
    {
      type: 2,
      user,
      data: {
        name: "store",
        options: [
          {
            name: "product",
            type: 2,
            options: [
              {
                name: "list",
                type: 1,
                options: [{ name: "include_hidden", type: 5, value: true }],
              },
            ],
          },
        ],
      },
    } as Interaction,
    env,
  );
  if (typeof first === "string") throw new Error("Expected a product page");
  expect(first.content).toContain("1 / 2 ページ（全12件）");
  expect(first.content).toContain("#10 ");
  expect(first.content).not.toContain("#11 ");
  const [previous, next] = first.components![0].components;
  expect(previous.disabled).toBe(true);
  expect(next.disabled).toBe(false);

  const second = await executeStoreCommand(
    { type: 3, user, data: { custom_id: next.custom_id } } as Interaction,
    env,
  );
  if (typeof second === "string") throw new Error("Expected a product page");
  expect(second.content).toContain("#12 [非表示] [1人1個まで]");
  expect(second.content).toContain("2 / 2 ページ（全12件）");
  expect(
    second.components![0].components.map((button) => button.disabled),
  ).toEqual([false, true]);
  expect(api).toHaveBeenLastCalledWith(env, "list", {
    actor_user_id: user.id,
    kind: "product",
    include_hidden: true,
  });
});

it("starts a new Sara page when a product row would exceed the message limit", async () => {
  vi.mocked(callStoreAdminApi).mockResolvedValue({
    products: Array.from({ length: 10 }, (_, index) => ({
      id: index + 1,
      kind: "sara",
      name: "名".repeat(128),
      price: 500,
      stripe_id: "p".repeat(128),
    })),
  });
  const result = await executeStoreCommand(
    {
      type: 3,
      user: { id: "12345" },
      data: { custom_id: "store-list|sara|0|99" },
    } as Interaction,
    {} as Env,
  );
  if (typeof result === "string") throw new Error("Expected a product page");
  expect(result.content.length).toBeLessThanOrEqual(2000);
  expect(result.content).toContain("#10 ");
  expect(result.content).toContain("2 / 2 ページ");
});
