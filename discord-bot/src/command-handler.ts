import { callStoreAdminApi, sha256 } from "./store-api";
import type {
  Env,
  Interaction,
  InteractionOption,
  StoreProduct,
  StoreReply,
} from "./types";

export function parseAllowedUserIds(value: string): Set<string> {
  const parsed = JSON.parse(value) as unknown;
  if (
    !Array.isArray(parsed) ||
    parsed.some((id) => typeof id !== "string" || !/^\d{5,32}$/.test(id))
  ) {
    throw new Error("DISCORD_ALLOWED_USER_IDS must be a JSON string array");
  }
  return new Set(parsed);
}

function values(
  options: InteractionOption[] = [],
): Record<string, string | number | boolean> {
  return Object.fromEntries(
    options
      .filter((option) => option.value !== undefined)
      .map((option) => [option.name, option.value!]),
  );
}

export function parseStoreCommand(interaction: Interaction): {
  action: "list" | "create" | "update" | "delete";
  payload: Record<string, unknown>;
} {
  const group = interaction.data?.options?.[0];
  const command = group?.options?.[0];
  if (interaction.data?.name !== "store" || !group || !command)
    throw new Error("unknown_command");
  if (group.name !== "product" && group.name !== "sara")
    throw new Error("unknown_product_kind");
  if (!["list", "create", "update", "delete"].includes(command.name))
    throw new Error("unknown_action");
  return {
    action: command.name as "list" | "create" | "update" | "delete",
    payload: { kind: group.name, ...values(command.options) },
  };
}

export async function buildStoreModal(
  interaction: Interaction,
  env: Env,
): Promise<Record<string, unknown> | null> {
  const { action, payload } = parseStoreCommand(interaction);
  if (action !== "create" && action !== "update") return null;
  const kind = payload.kind as "product" | "sara";
  const id = action === "update" ? String(payload.id) : "0";
  const price = payload.price === undefined ? "-" : String(payload.price);
  const hidden =
    payload.hidden === undefined ? "-" : payload.hidden ? "1" : "0";
  const modalId = ["store", kind, action, id, price, hidden];
  if (kind === "product" && typeof payload.once === "boolean")
    modalId.push(payload.once ? "1" : "0");
  const required = action === "create";
  let product: StoreProduct | undefined;
  if (action === "update") {
    const actor = interaction.member?.user?.id ?? interaction.user?.id;
    if (!actor) throw new Error("user_not_found");
    const result = await callStoreAdminApi<{ products: StoreProduct[] }>(
      env,
      "list",
      { actor_user_id: actor, kind, include_hidden: true },
      AbortSignal.timeout(2000),
    );
    product = result.products.find(
      (item) => item.id === payload.id && item.kind === kind,
    );
    if (!product) throw new Error("product_not_found");
  }

  const fields = await Promise.all([
    textInput("name", "商品名", 1, required, 128, product?.name),
    textInput(
      "description",
      "商品説明（複数行対応）",
      2,
      required,
      4000,
      product?.description,
    ),
    textInput(
      "image_url",
      "商品画像URL",
      1,
      required,
      1000,
      product?.image_url,
    ),
    ...(kind === "product"
      ? [
          textInput(
            "tags",
            "空白区切りのタグ",
            1,
            required,
            1000,
            product?.tags,
          ),
        ]
      : []),
    textInput(
      "stripe_id",
      kind === "product" ? "Stripe Price ID" : "Stripe Product ID",
      1,
      required,
      128,
      product?.stripe_id,
    ),
  ]);
  return {
    type: 9,
    data: {
      custom_id: modalId.join("|"),
      title: action === "create" ? "商品を追加" : `商品 #${id} を更新`,
      components: fields,
    },
  };
}

export async function executeStoreModal(
  interaction: Interaction,
  env: Env,
): Promise<string> {
  const userId = interaction.member?.user?.id ?? interaction.user?.id;
  if (!userId) throw new Error("user_not_found");
  const [prefix, kind, action, id, price, hidden, once] =
    interaction.data?.custom_id?.split("|") ?? [];
  if (
    prefix !== "store" ||
    (kind !== "product" && kind !== "sara") ||
    (action !== "create" && action !== "update")
  ) {
    throw new Error("invalid_modal");
  }
  const payload: Record<string, unknown> = { actor_user_id: userId, kind };
  for (const row of interaction.data?.components ?? []) {
    for (const input of row.component
      ? [row.component]
      : (row.components ?? [])) {
      const [field, initialHash] = input.custom_id?.split("|") ?? [];
      const value = input.value?.trim();
      if (
        !value ||
        !["name", "description", "image_url", "tags", "stripe_id"].includes(
          field,
        )
      )
        continue;
      if (initialHash && initialHash === (await hashInput(value))) continue;
      payload[field] = value;
    }
  }
  if (action === "update") payload.id = Number(id);
  if (price !== "-") payload.price = Number(price);
  if (hidden !== "-") payload.hidden = hidden === "1";
  if (kind === "product" && (once === "0" || once === "1"))
    payload.once = once === "1";
  const result = await callStoreAdminApi<{ product: StoreProduct }>(
    env,
    action,
    payload,
  );
  const onceStatus =
    typeof payload.once === "boolean" && result.product.once !== payload.once
      ? "\n購入制限の反映をAPI応答で確認できませんでした。"
      : result.product.once === true
        ? " [1人1個まで]"
        : "";
  return `${action === "create" ? "追加" : "更新"}しました: #${result.product.id} ${result.product.name}（¥${result.product.price.toLocaleString("ja-JP")}）${onceStatus}`;
}

function hashInput(value: string): Promise<string> {
  return sha256(value.replace(/\r\n/g, "\n").trim());
}

async function textInput(
  customId: string,
  label: string,
  style: 1 | 2,
  required: boolean,
  maxLength: number,
  current?: string,
): Promise<Record<string, unknown>> {
  // Keep unchanged fields out of updates without storing modal state.
  const value = current?.slice(0, maxLength);
  const fieldId = value ? `${customId}|${await hashInput(value)}` : customId;
  return {
    type: 18,
    label,
    component: {
      type: 4,
      custom_id: fieldId,
      style,
      required,
      max_length: maxLength,
      ...(value ? { value } : {}),
    },
  };
}

export async function executeStoreCommand(
  interaction: Interaction,
  env: Env,
): Promise<string | StoreReply> {
  const userId = interaction.member?.user?.id ?? interaction.user?.id;
  if (!userId) throw new Error("user_not_found");
  if (interaction.type === 3) {
    const match = /^store-list\|(product|sara)\|([01])\|(\d+)$/.exec(
      interaction.data?.custom_id ?? "",
    );
    if (!match || !Number.isSafeInteger(Number(match[3])))
      throw new Error("invalid_request");
    const [, kind, hidden, page] = match;
    return listStoreProducts(env, userId, kind, hidden === "1", Number(page));
  }

  const { action, payload } = parseStoreCommand(interaction);
  if (action === "list") {
    return listStoreProducts(
      env,
      userId,
      String(payload.kind),
      payload.include_hidden === true,
      0,
    );
  }

  const result = await callStoreAdminApi<{ product: StoreProduct }>(
    env,
    action,
    { actor_user_id: userId, ...payload },
  );
  const labels = { create: "追加", update: "更新", delete: "削除" } as const;
  return `${labels[action]}しました: #${result.product.id} ${result.product.name}（¥${result.product.price.toLocaleString("ja-JP")}）`;
}

async function listStoreProducts(
  env: Env,
  userId: string,
  kind: string,
  includeHidden: boolean,
  requestedPage: number,
): Promise<StoreReply> {
  const { products } = await callStoreAdminApi<{ products: StoreProduct[] }>(
    env,
    "list",
    { actor_user_id: userId, kind, include_hidden: includeHidden },
  );
  if (!products.length)
    return { content: "該当する商品はありません。", components: [] };

  // Reserve space for the page number and keep each product on one page.
  const bodyLimit = 1900;
  const pages: string[] = [""];
  let pageSize = 0;
  for (const product of products) {
    const hidden = product.hidden ? "[非表示] " : "";
    const once =
      product.kind === "product" && product.once ? "[1人1個まで] " : "";
    const row =
      `#${product.id} ${hidden}${once}${product.name} — ¥${product.price.toLocaleString("ja-JP")} — ${product.stripe_id}`.replace(
        /[\r\n]+/g,
        " ",
      );
    const line =
      row.length > bodyLimit ? `${row.slice(0, bodyLimit - 1)}…` : row;
    const current = pages[pages.length - 1];
    if (
      pageSize === 10 ||
      (current && current.length + line.length + 1 > bodyLimit)
    ) {
      pages.push(line);
      pageSize = 1;
    } else {
      pages[pages.length - 1] = current ? `${current}\n${line}` : line;
      pageSize++;
    }
  }

  const page = Math.min(requestedPage, pages.length - 1);
  const prefix = `store-list|${kind}|${includeHidden ? "1" : "0"}`;
  return {
    content: `${pages[page]}\n\n${page + 1} / ${pages.length} ページ（全${products.length}件）`,
    components:
      pages.length > 1
        ? [
            {
              type: 1,
              components: [
                {
                  type: 2,
                  style: 2,
                  custom_id: `${prefix}|${Math.max(0, page - 1)}`,
                  label: "前へ",
                  disabled: page === 0,
                },
                {
                  type: 2,
                  style: 2,
                  custom_id: `${prefix}|${page + 1}`,
                  label: "次へ",
                  disabled: page === pages.length - 1,
                },
              ],
            },
          ]
        : [],
  };
}
