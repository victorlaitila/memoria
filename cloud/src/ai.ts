export type Ai = { run(model: string, input: object): Promise<unknown> };
type Output = {
  choices?: { message?: { content?: string | null } }[];
  usage?: { prompt_tokens: number; completion_tokens: number; neurons?: number };
};

/** One answer from a Cloudflare model. */
export async function answerOf(ai: Ai, model: string, system: string, question: string) {
  const { choices, usage } = (await ai.run(model, {
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: question },
    ],
    max_tokens: 4000,
    temperature: 0,
    // The verdict on every line replaces long thinking, which often took more than 25 seconds.
    ...(model.includes('gpt-oss') ? { reasoning_effort: 'low' } : { chat_template_kwargs: { enable_thinking: false } }),
  })) as Output;
  return { text: choices?.[0]?.message?.content ?? '', usage };
}
