import { beforeEach, describe, expect, test } from "bun:test";
import {
	addRequestHistory,
	checkAndResetDaily,
	getCurrentDate,
	getRequestHistory,
	getUsageRecord,
	incrementTokens,
	initDatabase,
} from "./database";

process.env.OPENAI_API_KEY = "test-key";
process.env.PREMIUM_TIER_LIMIT = "1000";
process.env.MINI_TIER_LIMIT = "10000";

describe("database", () => {
	beforeEach(() => {
		initDatabase(":memory:");
	});

	test("initializes usage records for both tiers with configured limits", () => {
		expect(getUsageRecord("premium")).toEqual({
			tier: "premium",
			date: getCurrentDate(),
			tokens_used: 0,
			limit: 1000,
		});
		expect(getUsageRecord("mini")).toEqual({
			tier: "mini",
			date: getCurrentDate(),
			tokens_used: 0,
			limit: 10000,
		});
	});

	test("getCurrentDate returns the UTC calendar date as YYYY-MM-DD", () => {
		expect(getCurrentDate()).toMatch(/^\d{4}-\d{2}-\d{2}$/);
		expect(getCurrentDate()).toBe(new Date().toISOString().slice(0, 10));
	});

	test("incrementTokens accumulates within one tier only", () => {
		incrementTokens("premium", 100);
		incrementTokens("premium", 50);
		expect(getUsageRecord("premium")?.tokens_used).toBe(150);
		expect(getUsageRecord("mini")?.tokens_used).toBe(0);
	});

	test("checkAndResetDaily is a no-op on the same UTC day", () => {
		expect(checkAndResetDaily()).toBe(false);
	});

	test("checkAndResetDaily resets counters when the stored date is stale", () => {
		const db = initDatabase(":memory:");
		incrementTokens("premium", 500);
		incrementTokens("mini", 7000);
		db.run("UPDATE config SET value = '2000-01-01' WHERE key = 'current_date'");

		expect(checkAndResetDaily()).toBe(true);
		expect(getUsageRecord("premium")).toEqual({
			tier: "premium",
			date: getCurrentDate(),
			tokens_used: 0,
			limit: 1000,
		});
		expect(getUsageRecord("mini")?.tokens_used).toBe(0);
		expect(checkAndResetDaily()).toBe(false);
	});

	test("getRequestHistory returns newest entries first", () => {
		addRequestHistory({
			timestamp: "2026-12-28T10:00:00.000Z",
			model: "gpt-4o",
			prompt_tokens: 10,
			completion_tokens: 5,
			total_tokens: 15,
			request_path: "/v1/chat/completions",
			status: 200,
			tier: "premium",
		});
		addRequestHistory({
			timestamp: "2026-12-28T11:00:00.000Z",
			model: "gpt-4o-mini",
			prompt_tokens: 20,
			completion_tokens: 10,
			total_tokens: 30,
			request_path: "/v1/chat/completions",
			status: 200,
			tier: "mini",
		});

		const history = getRequestHistory(10, 0);
		expect(history).toHaveLength(2);
		expect(history[0]?.timestamp).toBe("2026-12-28T11:00:00.000Z");
		expect(history[0]?.model).toBe("gpt-4o-mini");
	});
});
