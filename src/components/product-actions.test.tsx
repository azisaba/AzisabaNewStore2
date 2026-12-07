import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { PLAYER_STORAGE_KEY } from "@/lib/cart";
import type { StoreProduct } from "@/lib/store-types";
import { ProductActions } from "./product-actions";
import { StoreProvider, useStore } from "./store-provider";

const product: StoreProduct = {
  kind: "product",
  id: 1,
  name: "購入制限つき商品",
  description: "",
  price: 500,
  image_url: "",
  hidden: false,
  tags: "",
  price_id: "price_test",
  once: true,
};

function CartCount() {
  const { cartCount } = useStore();
  return <output aria-label="カート内の商品数">{cartCount}</output>;
}

function renderProduct(purchasedItems: number[]) {
  localStorage.setItem(PLAYER_STORAGE_KEY, "TestPlayer");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url.endsWith("/highest_sara")) {
        return Response.json({ highest_sara: 0, gaming_sara: false });
      }
      if (url.endsWith("/players/TestPlayer/purchased_items")) {
        return Response.json({ purchased_items: purchasedItems });
      }
      throw new Error(`Unexpected request to ${url}`);
    }),
  );
  render(
    <StoreProvider catalog={[product]} catalogError={false}>
      <ProductActions product={product} />
      <CartCount />
    </StoreProvider>,
  );
}

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});

it("購入済みの商品はボタンが無効になる", async () => {
  renderProduct([product.id]);
  expect(
    await screen.findByRole("button", { name: "購入済み" }),
  ).toBeDisabled();
});

it("未購入の商品を1個追加するとボタンが無効になる", async () => {
  renderProduct([]);
  const button = await screen.findByRole("button", { name: "カートに追加" });
  await userEvent.setup().click(button);
  expect(
    screen.getByRole("button", { name: "カートに追加済み" }),
  ).toBeDisabled();
  expect(screen.getByLabelText("カート内の商品数")).toHaveTextContent("1");
});
