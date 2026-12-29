import type { OpenAIUsage } from "../types";

function parseUsageFromEvent(event: string): OpenAIUsage | undefined {
	for (const line of event.split("\n")) {
		if (!line.startsWith("data:")) continue;
		const data = line.slice(5).trim();
		if (!data || data === "[DONE]") continue;
		try {
			const parsed = JSON.parse(data) as { usage?: OpenAIUsage };
			if (parsed.usage && typeof parsed.usage.total_tokens === "number") {
				return parsed.usage;
			}
		} catch (_error) {}
	}
	return undefined;
}

export async function extractStreamUsage(
	body: ReadableStream<Uint8Array>,
): Promise<OpenAIUsage | undefined> {
	const reader = body.getReader();
	const decoder = new TextDecoder();
	let buffer = "";
	let usage: OpenAIUsage | undefined;

	let chunk = await reader.read();
	while (!chunk.done) {
		buffer += decoder.decode(chunk.value, { stream: true });
		let separator = buffer.indexOf("\n\n");
		while (separator !== -1) {
			const event = buffer.slice(0, separator);
			buffer = buffer.slice(separator + 2);
			usage = parseUsageFromEvent(event) ?? usage;
			separator = buffer.indexOf("\n\n");
		}
		chunk = await reader.read();
	}

	buffer += decoder.decode();
	if (buffer.trim()) {
		usage = parseUsageFromEvent(buffer) ?? usage;
	}

	return usage;
}
