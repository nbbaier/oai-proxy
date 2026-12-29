import { describe, expect, test } from "bun:test";
import { getModelTier } from "./models";

describe("getModelTier", () => {
	test("classifies premium models", () => {
		for (const model of [
			"gpt-5",
			"gpt-5-codex",
			"gpt-5-chat-latest",
			"gpt-4.1",
			"gpt-4o",
			"o1",
			"o3",
		]) {
			expect(getModelTier(model)).toBe("premium");
		}
	});

	test("classifies mini models whose names extend premium prefixes", () => {
		for (const model of [
			"gpt-5-mini",
			"gpt-5-nano",
			"gpt-4.1-mini",
			"gpt-4.1-nano",
			"gpt-4o-mini",
			"o1-mini",
			"o3-mini",
			"o4-mini",
			"codex-mini-latest",
		]) {
			expect(getModelTier(model)).toBe("mini");
		}
	});

	test("matches dated variants of each tier", () => {
		expect(getModelTier("gpt-4o-2024-08-06")).toBe("premium");
		expect(getModelTier("gpt-4o-mini-2024-07-18")).toBe("mini");
		expect(getModelTier("o3-mini-2025-01-31")).toBe("mini");
		expect(getModelTier("gpt-5-chat-latest-0903")).toBe("premium");
	});

	test("defaults unknown models to the stricter premium tier", () => {
		expect(getModelTier("claude-4-opus")).toBe("premium");
		expect(getModelTier("llama-4")).toBe("premium");
		expect(getModelTier("")).toBe("premium");
	});
});
