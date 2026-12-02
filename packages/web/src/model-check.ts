import { z } from 'zod';
import type { ModelConfig } from '@logic-index/core';

export const ModelCheckInput = z.object({
  kind: z.enum(['chat', 'embedding']),
  baseUrl: z.string().trim().max(2048),
  apiKey: z.string().trim().max(4096).optional(),
  chatModel: z.string().trim().max(512).optional(),
  embeddingModel: z.string().trim().max(512).optional(),
});

type Check = { status: 'ok' | 'error' | 'unverified'; message: string };
type Probe = { data: unknown } | { status: number; invalidModel?: boolean } | { error: string; connection?: true };

function endpoint(address: string) {
  try {
    const url = new URL(address);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) return;
    return url.href.replace(/\/+$/, '');
  } catch {
    return;
  }
}

async function probe(url: string, key: string, signal: AbortSignal, body?: object): Promise<Probe> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: body ? 'POST' : 'GET',
      redirect: 'manual',
      headers: {
        ...(key ? { Authorization: `Bearer ${key}` } : {}),
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body && JSON.stringify(body),
      signal,
    });
  } catch {
    return { error: signal.aborted ? '模型服务请求超时。' : '无法连接模型服务，请检查地址和网络。', connection: true };
  }
  if (!response.ok) {
    if (response.status === 400) {
      try {
        const payload = z.object({ error: z.object({ message: z.string() }) }).safeParse(await response.json());
        // Classify the provider message without returning its raw contents.
        const invalidModel = payload.success && /(?:model.{0,100}(?:not\s+(?:found|exist)|does not exist|invalid|unknown|unsupported)|(?:invalid|unknown|unsupported)\s+model)/i
          .test(payload.data.error.message);
        return { status: response.status, invalidModel };
      } catch {
        return { status: response.status };
      }
    }
    await response.body?.cancel();
    return { status: response.status };
  }
  try {
    return { data: await response.json() };
  } catch {
    return { error: signal.aborted ? '模型服务响应超时。' : '模型服务未返回有效 JSON。' };
  }
}

const check = (status: Check['status'], message: string): Check => ({ status, message });
const modelList = z.object({ data: z.array(z.object({ id: z.string() })) });
const chatResponse = z.object({ choices: z.tuple([z.object({ message: z.object({ content: z.string() }) })]).rest(z.unknown()) });
const chatPayload = z.object({ ok: z.literal(true) });
const embeddingResponse = z.object({ data: z.tuple([z.object({
  embedding: z.array(z.number()).min(1).refine(vector => vector.every(value => Number.isFinite(Math.fround(value)))),
})]).rest(z.unknown()) });

function describeFailure(result: Exclude<Probe, { data: unknown }>) {
  if ('error' in result) return result.error;
  const { status } = result;
  if (result.invalidModel) return '服务不识别此模型（HTTP 400）。请填写服务商文档中的 API 模型 ID，而非模型显示名称。';
  if (status === 401 || status === 403) return `服务拒绝访问（HTTP ${status}），请检查 API Key 和模型权限。`;
  if (status >= 300 && status < 400) return `服务地址发生重定向（HTTP ${status}），请填写最终 API 地址。`;
  if (status === 429) return '模型服务限流或额度不足（HTTP 429）。';
  if (status === 404) return '服务未找到此接口或模型（HTTP 404），请检查 API 地址和模型名称。';
  return `模型服务拒绝了校验请求（HTTP ${status}），请检查该接口和模型是否受支持。`;
}

export async function checkModels(input: z.infer<typeof ModelCheckInput>, saved: Pick<ModelConfig, 'baseUrl' | 'apiKey'>, cancelled: AbortSignal) {
  const base = endpoint(input.baseUrl);
  if (!base) return { baseUrl: check('error', '请输入有效的 HTTP 或 HTTPS API 地址。') };
  const savedAddress = endpoint(saved.baseUrl);
  const key = input.apiKey || (base === savedAddress ? saved.apiKey : '');
  if (!key && saved.apiKey && input.kind === 'chat') {
    return { apiKey: check('error', '服务地址已变更，请填写该服务的 API Key。') };
  }
  const signal = AbortSignal.any([cancelled, AbortSignal.timeout(15000)]);
  const checks: Partial<Record<'baseUrl' | 'apiKey' | 'chatModel' | 'embeddingModel', Check>> = {};
  const requests: { name: 'chatModel' | 'embeddingModel'; request: Promise<Probe> }[] = [];

  if (input.kind === 'chat' && input.chatModel) {
    if (!key) checks.apiKey = check('error', '校验对话模型需要 API Key。');
    else requests.push({
      name: 'chatModel',
      request: probe(base + '/chat/completions', key, signal, {
        model: input.chatModel,
        temperature: 0,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: 'Return only this JSON object: {"ok":true}' },
          { role: 'user', content: 'Connection check' },
        ],
      }),
    });
  }
  if (input.kind === 'embedding' && input.embeddingModel) requests.push({
    name: 'embeddingModel',
    request: probe(base + '/embeddings', key, signal, { model: input.embeddingModel, input: '连接校验' }),
  });

  if (!requests.length) {
    if (checks.apiKey) return checks;
    const result = await probe(base + '/models', key, signal);
    if ('data' in result && modelList.safeParse(result.data).success) {
      checks.baseUrl = check('ok', '连接成功，填写模型名称后可验证模型能力。');
    } else if ('data' in result || ('status' in result && [400, 404, 405, 501].includes(result.status))) {
      checks.baseUrl = check('unverified', '服务未提供兼容的模型列表。填写模型名称后可直接校验。');
    } else {
      checks['status' in result && [401, 403].includes(result.status) ? 'apiKey' : 'baseUrl'] =
        check('error', describeFailure(result));
    }
    return checks;
  }

  await Promise.all(requests.map(async ({ name, request }) => {
    const result = await request;
    if (!('data' in result)) {
      if ('error' in result && result.connection) checks.baseUrl = check('error', result.error);
      else if ('status' in result && result.status === 401) checks.apiKey = check('error', describeFailure(result));
      else checks[name] = check('error', describeFailure(result));
      return;
    }
    if (name === 'chatModel') {
      const response = chatResponse.safeParse(result.data);
      try {
        if (response.success && chatPayload.safeParse(JSON.parse(response.data.choices[0].message.content)).success) {
          checks.chatModel = check('ok', '对话模型可用，已验证 JSON 输出。');
          return;
        }
      } catch { /* Invalid JSON is reported next to the model field. */ }
      checks.chatModel = check('error', '该模型未返回应用需要的 JSON 对话结果。');
    } else {
      const response = embeddingResponse.safeParse(result.data);
      checks.embeddingModel = response.success
        ? check('ok', `向量模型可用，返回 ${response.data.data[0].embedding.length} 维向量。`)
        : check('error', '该模型未返回有效的文本向量。');
    }
  }));
  return checks;
}
