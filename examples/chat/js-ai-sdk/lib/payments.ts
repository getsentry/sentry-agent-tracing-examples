import * as Sentry from "@sentry/nextjs"; // sentry-manual: fake-payment-span

// Fake AcmePay gateway client. It simulates the outbound payment call with
// jittered latency inside a span shaped like a real HTTP request, so refunds
// show a gateway hop alongside real SQLite queries in the trace.
export function issueRefund({
  chargeId,
  amount,
  currencyCode,
}: {
  chargeId: string;
  amount: string;
  currencyCode: string;
}): Promise<{ refundId: string; amount: string; currencyCode: string }> {
  // sentry-manual: fake-payment-span
  return Sentry.startSpan(
    {
      name: "POST https://api.acmepay.test/v1/refunds",
      op: "http.client",
      attributes: {
        "http.request.method": "POST",
        "url.full": "https://api.acmepay.test/v1/refunds",
        // Sentry's HTTP insights group outbound calls by domain.
        "server.address": "api.acmepay.test",
      },
    },
    async () => {
      await new Promise((resolve) =>
        setTimeout(resolve, 120 + Math.random() * 180),
      );
      // A response attribute, so it is set once the response exists rather
      // than guessed when the span opens.
      Sentry.getActiveSpan()?.setAttribute("http.response.status_code", 201);
      return {
        refundId: `re_${chargeId.slice(3)}`,
        amount,
        currencyCode,
      };
    },
  );
  // sentry-manual-end
}
