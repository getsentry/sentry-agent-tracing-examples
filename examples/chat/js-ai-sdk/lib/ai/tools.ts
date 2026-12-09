import * as Sentry from "@sentry/nextjs"; // sentry-manual: refund-log
import { tool } from "ai";
import * as db from "lib/db";
import { issueRefund } from "lib/payments";
import type { InferUITools, UIDataTypes, UIMessage } from "ai";
import type { OrderStatus, Product } from "lib/commerce/types";
import { z } from "zod";

// Compact product shape returned by tools: enough for the chat's product
// cards without flooding the model context (or the recorded tool spans)
// with variant data.
export type ProductCard = {
  handle: string;
  title: string;
  description: string;
  price: string;
  currencyCode: string;
  image: string;
  sizes?: string[];
};

export type AccountInfo = {
  customer:
    | {
        name: string;
        email: string;
        memberSince: string;
        loyaltyTier: string;
        loyaltyPoints: number;
      }
    | undefined;
  orders: {
    id: string;
    createdAt: string;
    status: OrderStatus;
    total: string;
    currencyCode: string;
    items: {
      title: string;
      variant: string;
      quantity: number;
      productHandle: string;
    }[];
  }[];
};

const toCard = (product: Product): ProductCard => ({
  handle: product.handle,
  title: product.title,
  description: product.description,
  price: product.priceRange.minVariantPrice.amount,
  currencyCode: product.priceRange.minVariantPrice.currencyCode,
  image: product.featuredImage.url,
  sizes: product.options.find((option) => option.name === "Size")?.values,
});

// Built per request rather than once at module scope: every tool that touches
// account data is scoped to the shopper the request resolved to, and the
// conversation id is carried in so domain logs can be joined to the chat.
export function createTools(customerId: string, conversationId?: string) {
  return {
    searchProducts: tool({
      description:
        "Search the Acme Store catalog. Search by product-type keywords " +
        '(e.g. "hoodie", "mug", "stickers") and/or filter by collection. ' +
        "Results render as product cards in the chat.",
      inputSchema: z.object({
        query: z
          .string()
          .optional()
          .describe("Keywords matched against title, description, and tags"),
        collection: z
          .enum(["apparel", "accessories", "desk"])
          .optional()
          .describe("Limit results to one collection"),
      }),
      execute: async ({ query, collection }) => {
        const term = query?.toLowerCase().trim();
        const products = collection
          ? (await db.selectProductsByCollection(collection)).filter(
              (product) =>
                !term ||
                product.title.toLowerCase().includes(term) ||
                product.description.toLowerCase().includes(term) ||
                product.tags.some((tag) => tag.includes(term)),
            )
          : await db.selectProducts({ search: term });

        return { products: products.slice(0, 6).map(toCard) };
      },
    }),

    getProduct: tool({
      description:
        "Get one product by its handle, e.g. after a search turned it up. " +
        "Renders as a product card in the chat.",
      inputSchema: z.object({
        handle: z.string().describe('The product handle, e.g. "acme-hoodie"'),
      }),
      execute: async ({ handle }) => {
        const product = await db.selectProduct(handle);
        return { product: product ? toCard(product) : null };
      },
    }),

    getAccountInfo: tool({
      description:
        "Get the signed-in customer's profile, loyalty status, and recent " +
        "orders. Use for questions about the customer's account, orders, " +
        "deliveries, or points. Renders as an account card in the chat.",
      inputSchema: z.object({}),
      execute: async (): Promise<AccountInfo> => {
        const [customer, orders] = await Promise.all([
          db.selectCustomer(customerId),
          db.selectOrders(customerId, 5),
        ]);

        return {
          customer: customer && {
            name: `${customer.firstName} ${customer.lastName}`,
            email: customer.email,
            memberSince: customer.memberSince,
            loyaltyTier: customer.loyalty.tier,
            loyaltyPoints: customer.loyalty.points,
          },
          orders: orders.map((order) => ({
            id: order.id,
            createdAt: order.createdAt,
            status: order.status,
            total: order.total.amount,
            currencyCode: order.total.currencyCode,
            items: order.lines.map((line) => ({
              title: line.title,
              variant: line.variantTitle,
              quantity: line.quantity,
              productHandle: line.productHandle,
            })),
          })),
        };
      },
    }),

    refundOrder: tool({
      description:
        "Refund one of the signed-in customer's orders in full. Use when the " +
        "customer asks to refund or return an order. Confirm which order " +
        "(getAccountInfo lists recent orders with their ids) before calling.",
      inputSchema: z.object({
        orderId: z.string().describe('The order id, e.g. "1036"'),
      }),
      execute: async ({ orderId }) => {
        const order = await db.selectOrder(customerId, orderId);
        if (!order) {
          return {
            refunded: false as const,
            reason: `No order ${orderId} found on this account`,
          };
        }

        // selectPayment throws for orders that predate the payments launch —
        // the demo's planted failure. Nothing catches it here on purpose: the
        // AI SDK turns the rejection into a tool-error result, and Sentry's
        // VercelAI integration captures that with mechanism
        // `auto.vercelai.channel`, so a manual capture would double the issue.
        const payment = await db.selectPayment(orderId);
        const refund = await issueRefund({
          chargeId: payment.chargeId,
          amount: order.total.amount,
          currencyCode: order.total.currencyCode,
        });

        // sentry-manual: refund-log
        Sentry.logger.info("commerce.refund.issued", {
          "commerce.order_id": orderId,
          "commerce.refund_id": refund.refundId,
          "commerce.amount": order.total.amount,
          "commerce.currency": order.total.currencyCode,
          "gen_ai.conversation.id": conversationId, // sentry-manual: conversation-on-logs
        });

        return {
          refunded: true as const,
          refundId: refund.refundId,
          orderId,
          amount: order.total.amount,
          currencyCode: order.total.currencyCode,
        };
      },
    }),
  };
}

// Typed UI messages so the chat panel gets typed `tool-*` parts.
export type AssistantUIMessage = UIMessage<
  unknown,
  UIDataTypes,
  InferUITools<ReturnType<typeof createTools>>
>;
