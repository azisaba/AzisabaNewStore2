"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  addCartLine,
  CART_STORAGE_KEY,
  parseStoredCart,
  PLAYER_STORAGE_KEY,
  reconcileCart,
  removeCartLine,
  updateCartQuantity,
} from "@/lib/cart";
import { fetchPlayerStatus } from "@/lib/store-api";
import {
  isOnceProduct,
  type CartLine,
  type PlayerStatus,
  type ProductKind,
  type StoreProduct,
} from "@/lib/store-types";

type StoreContextValue = {
  catalog: StoreProduct[];
  catalogError: boolean;
  cart: CartLine[];
  cartCount: number;
  player: PlayerStatus | null;
  playerLoading: boolean;
  hydrated: boolean;
  playerDialogOpen: boolean;
  setPlayerDialogOpen: (open: boolean) => void;
  savePlayer: (player: PlayerStatus) => void;
  clearPlayer: () => void;
  refreshPlayer: () => Promise<void>;
  addToCart: (product: StoreProduct) => void;
  updateQuantity: (kind: ProductKind, id: number, quantity: number) => void;
  removeFromCart: (kind: ProductKind, id: number) => void;
  clearCart: () => void;
  findProduct: (
    line: Pick<CartLine, "kind" | "id">,
  ) => StoreProduct | undefined;
};

const StoreContext = createContext<StoreContextValue | null>(null);

export function StoreProvider({
  catalog,
  catalogError,
  children,
}: {
  catalog: StoreProduct[];
  catalogError: boolean;
  children: ReactNode;
}) {
  const [cart, setCart] = useState<CartLine[]>([]);
  const [player, setPlayer] = useState<PlayerStatus | null>(null);
  const playerRequest = useRef(0);
  const [playerLoading, setPlayerLoading] = useState(false);
  const [hydrated, setHydrated] = useState(false);
  const [playerDialogOpen, setPlayerDialogOpen] = useState(false);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      const storedCart = reconcileCart(
        parseStoredCart(localStorage.getItem(CART_STORAGE_KEY)),
        catalog,
      );
      setCart(storedCart);

      const minecraftId = localStorage.getItem(PLAYER_STORAGE_KEY);
      if (minecraftId) {
        setPlayer({
          minecraftId,
          highestSara: 0,
          gamingSara: false,
          purchasedItems: null,
        });
        setPlayerLoading(true);
        const request = ++playerRequest.current;
        fetchPlayerStatus(minecraftId)
          .then((status) => {
            if (request === playerRequest.current) setPlayer(status);
          })
          .catch(() => {
            if (request !== playerRequest.current) return;
            localStorage.removeItem(PLAYER_STORAGE_KEY);
            setPlayer(null);
          })
          .finally(() => {
            if (request === playerRequest.current) setPlayerLoading(false);
          });
      }

      if (
        new URLSearchParams(window.location.search).get("player") === "edit"
      ) {
        setPlayerDialogOpen(true);
        window.history.replaceState({}, "", window.location.pathname);
      }
      setHydrated(true);
    }, 0);

    return () => window.clearTimeout(timer);
  }, [catalog]);

  useEffect(() => {
    if (hydrated) localStorage.setItem(CART_STORAGE_KEY, JSON.stringify(cart));
  }, [cart, hydrated]);

  const savePlayer = useCallback(
    (nextPlayer: PlayerStatus) => {
      if (player?.minecraftId && player.minecraftId !== nextPlayer.minecraftId)
        setCart([]);
      localStorage.setItem(PLAYER_STORAGE_KEY, nextPlayer.minecraftId);
      playerRequest.current++;
      setPlayer(nextPlayer);
      setPlayerLoading(false);
    },
    [player],
  );

  const clearPlayer = useCallback(() => {
    playerRequest.current++;
    localStorage.removeItem(PLAYER_STORAGE_KEY);
    setPlayer(null);
    setPlayerLoading(false);
    setCart([]);
  }, []);

  const refreshPlayer = useCallback(async () => {
    if (!player) return;
    const request = ++playerRequest.current;
    setPlayerLoading(true);
    try {
      const status = await fetchPlayerStatus(player.minecraftId);
      if (request === playerRequest.current) setPlayer(status);
    } finally {
      if (request === playerRequest.current) setPlayerLoading(false);
    }
  }, [player]);

  const value = useMemo<StoreContextValue>(() => {
    const findProduct: StoreContextValue["findProduct"] = (line) =>
      catalog.find(
        (product) => product.kind === line.kind && product.id === line.id,
      );
    return {
      catalog,
      catalogError,
      cart,
      cartCount: cart.reduce((total, line) => total + line.quantity, 0),
      player,
      playerLoading,
      hydrated,
      playerDialogOpen,
      setPlayerDialogOpen,
      savePlayer,
      clearPlayer,
      refreshPlayer,
      addToCart: (product) => {
        if (
          isOnceProduct(product) &&
          (playerLoading ||
            !player?.purchasedItems ||
            player.purchasedItems.includes(product.id))
        )
          return;
        setCart((lines) => {
          if (
            isOnceProduct(product) &&
            lines.some(
              (line) => line.kind === product.kind && line.id === product.id,
            )
          )
            return lines;
          return addCartLine(lines, product.kind, product.id);
        });
      },
      updateQuantity: (kind, id, quantity) => {
        const product = findProduct({ kind, id });
        const nextQuantity =
          product && isOnceProduct(product) ? Math.min(quantity, 1) : quantity;
        setCart((lines) => updateCartQuantity(lines, kind, id, nextQuantity));
      },
      removeFromCart: (kind, id) =>
        setCart((lines) => removeCartLine(lines, kind, id)),
      clearCart: () => setCart([]),
      findProduct,
    };
  }, [
    catalog,
    catalogError,
    cart,
    player,
    playerLoading,
    hydrated,
    playerDialogOpen,
    savePlayer,
    clearPlayer,
    refreshPlayer,
  ]);

  return (
    <StoreContext.Provider value={value}>{children}</StoreContext.Provider>
  );
}

export function useStore() {
  const value = useContext(StoreContext);
  if (!value) throw new Error("useStore must be used within StoreProvider");
  return value;
}
