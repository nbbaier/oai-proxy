import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { getUsageRecord, incrementTokens, initDatabase } from "./database";
import { proxyRequest } from "./proxy";

process.env.OPENAI_API_KEY = "test-key";
process.env.PREMIUM_TIER_LIMIT = "1000";
process.env.MINI_TIER_LIMIT = "10000";

const app = new Hono();
app.all("/v1/*", proxyRequest);

const originalFetch = global.fetch;
let upstreamCalls: Array<{ url: string; init: RequestInit }> = [];

function stubFetch(response: Response): void {
	upstreamCalls = [];
	global.fetch = (async (
		input: string | URL | Request,
		init?: RequestInit,
	): Promise<Response> => {
		upstreamCalls.push({ url: String(input), init: init ?? {} });
		return response;
	}) as typeof fetch;
}

function openAiResponse(usage: {
	prompt_tokens: number;
	completion_tokens: number;
	total_tokens: number;
}): Response {
	return new Response(
		JSON.stringify({
			id: "chatcmpl-test",
			object: "chat.completion",
			created: 0,
			model: "gpt-4o",
			usage,
			choices: [
				{
					index: 0,
					message: { role: "assistant", content: "hi" },
					finish_reason: "stop",
				},
			],
		}),
		{ status: 200, headers: { "Content-Type": "application/json" } },
	);
}

function chatRequest(model: string, extra: Record<string, unknown> = {}) {
	return app.request("/v1/chat/completions", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({
			model,
			messages: [{ role: "user", content: "hi" }],
			...extra,
		}),
	});
}

async function waitFor(condition: () => boolean, timeoutMs = 1000) {
	const deadline = Date.now() + timeoutMs;
	while (!condition()) {
		if (Date.now() > deadline) {
			throw new Error("condition not met within timeout");
		}
		await Bun.sleep(10);
	}
}

function sseResponse(sse: string): Response {
	return new Response(sse, {
		status: 200,
		headers: { "Content-Type": "text/event-stream" },
	});
}

const STREAM_SSE = [
	'data: {"id":"chatcmpl-test","object":"chat.completion.chunk","choices":[{"index":0,"delta":{"content":"Hi"}}]}',
	"",
	'data: {"id":"chatcmpl-test","object":"chat.completion.chunk","choices":[],"usage":{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15}}',
	"",
	"data: [DONE]",
	"",
].join("\n");

describe("proxyRequest", () => {
	beforeEach(() => {
		initDatabase(":memory:");
	});

	afterEach(() => {
		global.fetch = originalFetch;
	});

	test("tracks non-streaming usage in the model's tier", async () => {
		stubFetch(
			openAiResponse({
				prompt_tokens: 100,
				completion_tokens: 50,
				total_tokens: 150,
			}),
		);

		const res = await chatRequest("gpt-4o");

		expect(res.status).toBe(200);
		expect(getUsageRecord("premium")?.tokens_used).toBe(150);
		expect(upstreamCalls).toHaveLength(1);
		expect(upstreamCalls[0]?.url).toBe(
			"https://api.openai.com/v1/chat/completions",
		);
		const headers = upstreamCalls[0]?.init.headers as Record<string, string>;
		expect(headers.Authorization).toBe("Bearer test-key");
	});

	test("tracks mini models in the mini tier", async () => {
		stubFetch(
			openAiResponse({
				prompt_tokens: 100,
				completion_tokens: 50,
				total_tokens: 150,
			}),
		);

		await chatRequest("gpt-4o-mini");

		expect(getUsageRecord("premium")?.tokens_used).toBe(0);
		expect(getUsageRecord("mini")?.tokens_used).toBe(150);
	});

	test("blocks with 429 before forwarding when the tier is at its limit", async () => {
		stubFetch(
			openAiResponse({
				prompt_tokens: 1,
				completion_tokens: 1,
				total_tokens: 2,
			}),
		);
		incrementTokens("premium", 1000);

		const res = await chatRequest("gpt-4o");
		const body = (await res.json()) as { error?: { code?: string } };

		expect(res.status).toBe(429);
		expect(body.error?.code).toBe("daily_token_limit_exceeded");
		expect(upstreamCalls).toHaveLength(0);
		expect(getUsageRecord("premium")?.tokens_used).toBe(1000);
	});

	test("checks the limit before forwarding, without reserving tokens", async () => {
		stubFetch(
			openAiResponse({
				prompt_tokens: 100,
				completion_tokens: 50,
				total_tokens: 150,
			}),
		);
		incrementTokens("premium", 900);

		const res = await chatRequest("gpt-4o");

		expect(res.status).toBe(200);
		expect(getUsageRecord("premium")?.tokens_used).toBe(1050);
	});

	test("counts unknown models against premium", async () => {
		stubFetch(
			openAiResponse({
				prompt_tokens: 100,
				completion_tokens: 50,
				total_tokens: 150,
			}),
		);

		await chatRequest("claude-4-opus");

		expect(getUsageRecord("premium")?.tokens_used).toBe(150);
	});

	test("counts streaming usage without altering the client stream", async () => {
		stubFetch(sseResponse(STREAM_SSE));

		const res = await chatRequest("gpt-4o", { stream: true });

		expect(res.status).toBe(200);
		expect(res.headers.get("Content-Type")).toContain("text/event-stream");
		expect(await res.text()).toBe(STREAM_SSE);

		const forwarded = JSON.parse(upstreamCalls[0]?.init.body as string) as {
			stream_options?: { include_usage?: boolean };
		};
		expect(forwarded.stream_options).toEqual({ include_usage: true });

		await waitFor(() => getUsageRecord("premium")?.tokens_used === 15);
		expect(getUsageRecord("mini")?.tokens_used).toBe(0);
	});

	test("preserves client-provided stream_options", async () => {
		stubFetch(sseResponse("data: [DONE]\n\n"));

		await chatRequest("gpt-4o", {
			stream: true,
			stream_options: { include_usage: false },
		});

		const forwarded = JSON.parse(upstreamCalls[0]?.init.body as string) as {
			stream_options?: { include_usage?: boolean };
		};
		expect(forwarded.stream_options).toEqual({ include_usage: false });
	});

	test("does not inject stream_options outside chat completions", async () => {
		stubFetch(sseResponse("data: [DONE]\n\n"));

		await app.request("/v1/completions", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ model: "gpt-4o", stream: true, prompt: "hi" }),
		});

		const forwarded = JSON.parse(upstreamCalls[0]?.init.body as string) as {
			stream_options?: unknown;
		};
		expect(forwarded.stream_options).toBeUndefined();
	});

	test("leaves usage uncounted when a stream ends without a usage chunk", async () => {
		stubFetch(
			sseResponse(
				'data: {"id":"chatcmpl-test","object":"chat.completion.chunk","choices":[{"index":0,"delta":{"content":"Hi"}}]}\n\ndata: [DONE]\n\n',
			),
		);

		const res = await chatRequest("gpt-4o", { stream: true });

		expect(res.status).toBe(200);
		expect(await res.text()).toContain("[DONE]");
		await Bun.sleep(50);
		expect(getUsageRecord("premium")?.tokens_used).toBe(0);
	});

	test("rejects an unparseable body with 400", async () => {
		const res = await app.request("/v1/chat/completions", {
			method: "POST",
			body: "not json",
		});
		const body = (await res.json()) as { error?: { type?: string } };

		expect(res.status).toBe(400);
		expect(body.error?.type).toBe("invalid_request_error");
	});

	test("rejects a request without a model with 400", async () => {
		const res = await app.request("/v1/chat/completions", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ messages: [{ role: "user", content: "hi" }] }),
		});
		const body = (await res.json()) as { error?: { type?: string } };

		expect(res.status).toBe(400);
		expect(body.error?.type).toBe("invalid_request_error");
	});
});
