export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const uuid = '[0-9a-f-]{36}';
const allowed: Record<string, RegExp> = {
  GET: new RegExp(`^(?:info|inventory/items|batches(?:/${uuid}(?:/bom\\.csv)?)?)$`, 'i'),
  POST: new RegExp(`^(?:batches(?:/${uuid}/search)?|documents/${uuid}/retry|inventory/(?:sample|items(?:/${uuid}/(?:movements|quotes|plan))?))$`, 'i'),
  PUT: new RegExp(`^(?:documents/${uuid}/rows/[0-9]{1,6}/review|inventory/items/${uuid})$`, 'i'),
};

async function forward(request: Request, context: {params: Promise<{path: string[]}>}) {
  const {path} = await context.params;
  const endpoint = path.join('/');
  if (!allowed[request.method]?.test(endpoint)) {
    return Response.json({detail: 'Endpoint unavailable.'}, {status: 404});
  }
  const origin = process.env.ESTIMATOR_API_URL || 'http://127.0.0.1:8000';
  const headers = new Headers();
  for (const name of ['authorization', 'content-type']) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  try {
    const upstream = await fetch(new URL('/api/' + endpoint, origin), {
      method: request.method,
      headers,
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(55_000)]),
      ...(request.method !== 'GET' && request.body ? {body: request.body, duplex: 'half'} : {}),
    });
    const output = new Headers({'Cache-Control': 'no-store'});
    for (const name of ['content-type', 'content-disposition']) {
      const value = upstream.headers.get(name);
      if (value) output.set(name, value);
    }
    return new Response(upstream.body, {status: upstream.status, headers: output});
  } catch {
    return Response.json({detail: 'Estimator API unavailable. Start the backend or use the sample workspace.'}, {status: 503});
  }
}

export {forward as GET, forward as POST, forward as PUT};
