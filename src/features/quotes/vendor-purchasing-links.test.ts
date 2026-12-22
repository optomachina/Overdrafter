import { describe, expect, it, vi } from "vitest";
import type { ClientQuoteSelectionOption } from "@/features/quotes/selection";
import { guardQuoteLink, resolveVendorPurchasingLink } from "@/features/quotes/vendor-purchasing-links";

function makeLinkInput(
  overrides: Partial<
    Pick<ClientQuoteSelectionOption, "quoteUrl" | "vendorKey" | "vendorLabel" | "validUntil" | "invalidatedAt" | "isSelectable">
  > = {},
) {
  return {
    isSelectable: true,
    vendorKey: "xometry" as const,
    vendorLabel: "Xometry",
    quoteUrl: "https://www.xometry.com/quoting/home/Q-123",
    ...overrides,
  };
}

describe("resolveVendorPurchasingLink", () => {
  it.each([
    ["xometry", "Xometry", "https://www.xometry.com/quoting/home/Q-123"],
    ["fictiv", "Fictiv", "https://app.fictiv.com/quotes/quote-123"],
    ["protolabs", "Protolabs", "https://ecommerce.protolabs.com/quotes/quote-123"],
    ["sendcutsend", "SendCutSend", "https://app.sendcutsend.com/quote/quote-123"],
    ["emachineshop", "eMachineShop", "https://www.emachineshop.com/quote/Q-123"],
  ] as const)("allows a matching %s HTTPS quote link", (vendorKey, vendorLabel, quoteUrl) => {
    expect(resolveVendorPurchasingLink(makeLinkInput({ vendorKey, vendorLabel, quoteUrl }))).toEqual({
      url: quoteUrl,
      vendorLabel,
    });
  });

  it("checks expiry again on activation if the browser timer was delayed", () => {
    const expires = Date.UTC(2027, 0, 1);
    const clock = vi.spyOn(Date, "now").mockReturnValue(expires);
    try {
      const activate = guardQuoteLink(makeLinkInput({ validUntil: new Date(expires).toISOString() }));
      const event = { preventDefault: vi.fn(), stopPropagation: vi.fn() };
      activate(event);
      expect(event.preventDefault).not.toHaveBeenCalled();
      clock.mockReturnValue(expires + 1);
      activate(event);
      expect(event.preventDefault).toHaveBeenCalledOnce();
      expect(event.stopPropagation).toHaveBeenCalledTimes(2);
    } finally {
      clock.mockRestore();
    }
  });

  it.each([
    ["a disabled offer", makeLinkInput({ isSelectable: false })],
    ["a withdrawn offer", makeLinkInput({ invalidatedAt: "2025-01-01T00:00:00Z" })],
    ["an expired offer", makeLinkInput({ validUntil: "2000-01-01T00:00:00Z" })],
    ["a malformed expiry", makeLinkInput({ validUntil: "not a timestamp" })],
    ["an unsupported vendor", makeLinkInput({ vendorKey: "partsbadger" })],
    ["a mismatched vendor domain", makeLinkInput({ quoteUrl: "https://example.com/quote/1" })],
    ["an insecure URL", makeLinkInput({ quoteUrl: "http://www.xometry.com/quote/1" })],
    ["a credential-bearing URL", makeLinkInput({ quoteUrl: "https://user:pass@www.xometry.com/quote/1" })],
    ["a simulated URL", makeLinkInput({ quoteUrl: "simulated://xometry/quote/1" })],
    ["a deceptive subdomain", makeLinkInput({ quoteUrl: "https://xometry.com.evil.test/quote/1" })],
  ])("rejects %s", (_label, input) => {
    expect(resolveVendorPurchasingLink(input)).toBeNull();
  });
});
