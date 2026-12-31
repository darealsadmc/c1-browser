// Saves requests, answers and WebSocket frames of a browser session. Captures and live sessions both use it.
import { RequestHeads } from './request-heads.js';

const J = JSON.stringify;
export const NETWORK = { maxTotalBufferSize: 5e8, maxResourceBufferSize: 2e8, maxPostDataSize: 5e7 };

// `recorded(request)` says that our own recorder keeps this answer, so Chromium, which drops answers when a page moves
// on, is not asked for it. `known(request)` names the stored body of an answer that C1 gave itself, so it is not read
// back. `places` says whose each request is, see debugger-places.js. `lost(request, why, row)` hears about an answer
// that could not be kept. When it gives true, somebody else sees to it. `track(what, promise)` waits for work that is
// still going on, `targetOf(session)` names the page or worker.
export function networkRecorder({
  store,
  instance,
  cdp,
  places,
  targetOf,
  track,
  inflight = new Set(),
  lost = () => {},
  recorded = () => false,
  known = () => null,
}) {
  const live = new Map(),
    sockets = new Map(),
    asked = new Map();
  // A worker's script or a frame from another site is asked for by the page, but its own session reports the answer.
  // Ids are unique.
  const keyOf = (s, id) => (live.get(`${s}:${id}`)?.hops.length ? `${s}:${id}` : (asked.get(id) ?? `${s}:${id}`));
  const entry = (key) => {
    let r = live.get(key);
    if (!r) live.set(key, (r = { hops: [], heads: new RequestHeads(), written: [] }));
    return r;
  };
  const placeOf = (where) => J(places.of({}, where));
  // When it was asked for, when its answer began and when all of it was there, only to be compared with others of the
  // same session: a replay gives the answers in this order. `null` for what no replay is asked for: a blob, a copy in
  // the memory of the page, and what a service worker answered.
  const cameWhole = (r, began) => {
    if (!r?.hops.length || !began) return;
    const moments = J(r.isOwn ? null : [r.asked, began, performance.now()]);
    store.update('requests', r.hops.at(-1), { moments });
  };
  // Headers that came can also change what belongs to the requests before.
  function writeHeads(r) {
    for (const [n, { sent, got }] of r.heads.all().entries()) {
      const heads = { req_headers: J(sent), ...(got && { resp_headers: J(got) }) };
      const text = J(heads);
      if (!r.hops[n] || r.written[n] === text) continue;
      r.written[n] = text;
      store.update('requests', r.hops[n], heads);
    }
  }
  function finishHead(r, res, isFromNetwork) {
    places.names({ headers: res.headers });
    store.update('requests', r.hops.at(-1), { status: res.status, mime: res.mimeType });
    r.heads.answer(res, isFromNetwork);
    writeHeads(r);
  }
  function extraInfo(p, s, add) {
    places.names({ headers: p.headers });
    const r = entry(`${s}:${p.requestId}`);
    add(r.heads);
    writeHeads(r);
  }
  function frame(p, s, direction) {
    const { opcode, payloadData } = p.response;
    const url = sockets.get(`${s}:${p.requestId}`);
    store.putFrames([
      {
        instance,
        place: placeOf({ session: s, urls: [url] }),
        url,
        direction,
        opcode,
        bytes: Buffer.from(payloadData, opcode === 1 ? 'utf8' : 'base64'),
      },
    ]);
  }
  async function readBody(requestId, s, id, r) {
    let why;
    const b = await cdp.send('Network.getResponseBody', { requestId }, s).catch((e) => {
      why = e.message;
    });
    if (b)
      store.update('requests', id, { resp_body: store.put(Buffer.from(b.body, b.base64Encoded ? 'base64' : 'utf8')) });
    // A service worker that hands an answer on to its page never has the bytes, and Chromium says that there are none.
    if (b && !b.body && r.came) why = 'the browser did not give its content';
    if (why && lost(requestId, why, id) !== true) throw new Error(`request ${id}: ${why}`);
  }
  const ofSocket = (p, s, found) => store.update('requests', live.get(`${s}:${p.requestId}`).hops[0], found);
  const on = {
    'Network.requestWillBeSent': (p, s) => {
      const key = `${s}:${p.requestId}`,
        r = entry(key),
        q = p.request;
      if (p.redirectResponse) {
        finishHead(r, p.redirectResponse, p.redirectHasExtraInfo);
        cameWhole(r, performance.now());
      }
      r.asked = performance.now();
      const isOfNetwork = /^https?:/.test(q.url);
      r.isOwn = !isOfNetwork;
      places.names({ headers: q.headers, initiator: p.initiator });
      const place = placeOf({ frame: p.frameId, session: s, urls: [q.url, p.documentURL] });
      const id = store.insert('requests', {
        instance,
        place,
        target: targetOf(s),
        url: q.url + (q.urlFragment ?? ''),
        method: q.method,
        type: p.type,
        initiator: J(p.initiator),
      });
      r.heads.ask(q.url, q.headers);
      r.hops.push(id);
      writeHeads(r);
      asked.set(p.requestId, key);
      // The browser's own question before a cross-site request. Its answer is only headers.
      r.headersOnly = p.initiator.type === 'preflight' || q.method === 'HEAD';
      // Worker blob: loads never report completion on the page session; their source is saved as a script instead.
      if (isOfNetwork) inflight.add(key);
      if (q.hasPostData) {
        const parts = q.postDataEntries;
        if (parts?.length && parts.every((e) => e.bytes))
          store.update('requests', id, {
            req_body: store.put(Buffer.concat(parts.map((e) => Buffer.from(e.bytes, 'base64')))),
          });
        else
          track(
            'request-body',
            cdp.send('Network.getRequestPostData', { requestId: p.requestId }, s).then((x) =>
              store.update('requests', id, {
                req_body: store.put(Buffer.from(x.postData, x.base64Encoded ? 'base64' : 'utf8')),
              }),
            ),
          );
      }
    },
    // ExtraInfo carries the real wire headers (cookies included) and may arrive before or after the main event.
    'Network.requestWillBeSentExtraInfo': (p, s) => extraInfo(p, s, (heads) => heads.addSent(p.headers)),
    'Network.responseReceivedExtraInfo': (p, s) => extraInfo(p, s, (heads) => heads.addGot(p.headers, p.statusCode)),
    'Network.responseReceived': (p, s) => {
      const r = live.get(keyOf(s, p.requestId));
      if (!r?.hops.length) return;
      r.began = performance.now();
      r.isOwn ||= p.response.fromServiceWorker;
      finishHead(r, p.response, p.hasExtraInfo);
    },
    'Network.requestServedFromCache': (p, s) => {
      entry(keyOf(s, p.requestId)).isOwn = true;
    },
    'Network.dataReceived': (p, s) => {
      const r = live.get(keyOf(s, p.requestId));
      if (r) r.came ||= p.dataLength + p.encodedDataLength > 0;
    },
    'Network.loadingFinished': (p, s) => {
      const key = keyOf(s, p.requestId),
        r = live.get(key),
        id = r?.hops.at(-1);
      inflight.delete(key);
      cameWhole(r, r?.began);
      const body = known(p.requestId);
      if (id && body && !r.headersOnly) store.update('requests', id, { resp_body: body });
      else if (id && !r.headersOnly && !recorded(p.requestId)) track('response-body', readBody(p.requestId, s, id, r));
    },
    'Network.loadingFailed': (p, s) => {
      const key = keyOf(s, p.requestId),
        id = live.get(key)?.hops.at(-1);
      inflight.delete(key);
      if (id) store.update('requests', id, { error: p.blockedReason ?? p.errorText });
    },
    // As one request, which is how the recording of the engine has it too.
    'Network.webSocketCreated': (p, s) => {
      sockets.set(`${s}:${p.requestId}`, p.url);
      const place = placeOf({ session: s, urls: [p.url] });
      const row = { instance, place, target: targetOf(s), url: p.url, method: 'WebSocket', type: 'WebSocket' };
      entry(`${s}:${p.requestId}`).hops.push(
        store.insert('requests', { ...row, initiator: J(p.initiator ?? { type: 'other' }) }),
      );
    },
    'Network.webSocketWillSendHandshakeRequest': (p, s) => ofSocket(p, s, { req_headers: J(p.request.headers) }),
    'Network.webSocketHandshakeResponseReceived': (p, s) =>
      ofSocket(p, s, { status: p.response.status, resp_headers: J(p.response.headers) }),
    'Network.webSocketFrameError': (p, s) => ofSocket(p, s, { error: p.errorMessage }),
    'Network.webSocketFrameSent': (p, s) => frame(p, s, 'sent'),
    'Network.webSocketFrameReceived': (p, s) => frame(p, s, 'received'),
  };
  return { on, idOf: (s, requestId) => live.get(`${s}:${requestId}`)?.hops.at(-1) };
}
