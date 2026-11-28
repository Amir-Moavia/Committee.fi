import { describe, expect, it } from "vitest";
import {
  coverageDescription,
  formatCountdown,
  formatTokenAmount,
  shortAddress,
} from "./formatters";

describe("financial display formatters", () => {
  it("formats six-decimal token values without floating-point rounding", () => {
    expect(formatTokenAmount(123_456_789_012n)).toBe("123,456.789012");
    expect(formatTokenAmount(100_000_000n)).toBe("100");
    expect(formatTokenAmount(1n)).toBe("0.000001");
  });

  it("describes collateral coverage and deadlines", () => {
    expect(coverageDescription(150_000_000n, 100_000_000n)).toBe("1.50× contribution");
    expect(formatCountdown(10_000n, 9_940n)).toBe("1m 0s remaining");
    expect(formatCountdown(9_000n, 9_001n)).toBe("Deadline passed");
  });

  it("shortens addresses for display without changing their source value", () => {
    expect(shortAddress("0x1234567890abcdef1234567890abcdef12345678")).toBe("0x1234…5678");
    expect(shortAddress("short")).toBe("short");
  });
});
