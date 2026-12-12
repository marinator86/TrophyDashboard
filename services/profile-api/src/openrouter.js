const endpoint = 'https://openrouter.ai/api/v1/chat/completions';

export async function mapProfileLabels(apiKey, fields, labels, send = fetch) {
  const schema = {
    type: 'object',
    properties: Object.fromEntries(fields.map(field => [field, { type: ['integer', 'null'] }])),
    required: fields,
    additionalProperties: false,
  };
  try {
    const response = await send(endpoint, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(6000),
      headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'openrouter/free',
        provider: { require_parameters: true },
        max_tokens: 300,
        messages: [
          { role: 'system', content: 'Map profile statistic fields to exact semantic matches in the label list. Return only the matching label index or null for each field. Never reuse a label index or guess.' },
          { role: 'user', content: JSON.stringify({ fields, labels }) },
        ],
        response_format: {
          type: 'json_schema',
          json_schema: { name: 'profile_fields', strict: true, schema },
        },
      }),
    });
    if (!response.ok) return null;
    const { choices } = await response.json();
    const mapping = JSON.parse(choices?.[0]?.message?.content);
    if (!mapping || typeof mapping !== 'object' || Array.isArray(mapping) ||
        Object.keys(mapping).length !== fields.length) return null;

    const used = new Set();
    for (const field of fields) {
      if (!Object.hasOwn(mapping, field)) return null;
      const index = mapping[field];
      if (index === null) continue;
      if (!Number.isInteger(index) || index < 0 || index >= labels.length || used.has(index)) return null;
      used.add(index);
    }
    return mapping;
  } catch {
    return null;
  }
}
