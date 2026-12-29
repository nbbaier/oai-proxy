import { describe, expect, test } from "bun:test";
import { extractStreamUsage } from "./stream-usage";

const SSE = [
	'data: {"id":"chatcmpl-x","object":"chat.completion.chunk","choices":[{"index":0,"delta":{"role":"assistant"}}]}',
	"",
	'data: {"id":"chatcmpl-x","object":"chat.completion.chunk","choices":[{"index":0,"delta":{"content":"Hi"}}]}',
	"",
	'data: {"id":"chatcmpl-x","object":"chat.completion.chunk","choices":[],"usage":{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15}}',
	"",
	"data: [DONE]",
	"",
].join("\n");

function streamFrom(parts: string[]): ReadableStream<Uint8Array> {
	return new ReadableStream<Uint8Array>({
		start(controller) {
			for (const part of parts) {
				controller.enqueue(new TextEncoder().encode(part));
			}
			controller.close();
		},
	});
}

describe("extractStreamUsage", () => {
	test("extracts usage from the final chunk", async () => {
		const usage = await extractStreamUsage(streamFrom([SSE]));
		expect(usage).toEqual({
			prompt_tokens: 10,
			completion_tokens: 5,
			total_tokens: 15,
		});
	});

	test("handles events split across chunk boundaries", async () => {
		const parts: string[] = [];
		for (let i = 0; i < SSE.length; i += 7) {
			parts.push(SSE.slice(i, i + 7));
		}
		const usage = await extractStreamUsage(streamFrom(parts));
		expect(usage?.total_tokens).toBe(15);
	});

	test("returns undefined when no usage chunk arrives", async () => {
		const sse = [
			'data: {"id":"chatcmpl-x","object":"chat.completion.chunk","choices":[{"index":0,"delta":{"content":"Hi"}}]}',
			"",
			"data: [DONE]",
			"",
		].join("\n");
		expect(await extractStreamUsage(streamFrom([sse]))).toBeUndefined();
	});

	test("ignores malformed events but still finds usage", async () => {
		const sse = [
			"data: {not json}",
			"",
			'data: {"id":"chatcmpl-x","object":"chat.completion.chunk","choices":[],"usage":{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15}}',
			"",
			"data: [DONE]",
			"",
		].join("\n");
		const usage = await extractStreamUsage(streamFrom([sse]));
		expect(usage?.total_tokens).toBe(15);
	});

	test("keeps the last usage when several chunks carry one", async () => {
		const sse = [
			'data: {"usage":{"prompt_tokens":3,"completion_tokens":1,"total_tokens":4}}',
			"",
			'data: {"usage":{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15}}',
			"",
			"data: [DONE]",
			"",
		].join("\n");
		const usage = await extractStreamUsage(streamFrom([sse]));
		expect(usage?.total_tokens).toBe(15);
	});
});
