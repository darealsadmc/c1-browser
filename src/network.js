// Saves requests, answers and WebSocket frames of a browser session. Captures and live sessions both use it.
const J = JSON.stringify;
export const NETWORK = { maxTotalBufferSize: 5e8, maxResourceBufferSize: 2e8, maxPostDataSize: 5e7 };

// `recorded(request)` says that our own recorder keeps this answer, so Chromium, which drops answers when a page moves on, is not asked for it.
// `known(request)` names the stored body of an answer that C1 gave itself, so it is not read back.
// `places` says whose each request is, see debugger-places.js.
// `lost(request, why)` hears about an answer that could not be kept. `track(what, promise)` waits for work that is still going on, `targetOf(session)` names the page or worker.
export function networkRecorder({ store, instance, cdp, places, targetOf, track, inflight = new Set(), lost = () => {}, recorded = () => false, known = () => null }) {
  const live = new Map(), sockets = new Map(), asked = new Map();
  // A worker's script or a frame from another site is asked for by the page, but its own session reports the answer. Ids are unique.
  const keyOf = (s, id) => live.get(`${s}:${id}`)?.hops.length ? `${s}:${id}` : asked.get(id) ?? `${s}:${id}`;
  const entry = key => { let r = live.get(key); if (!r) live.set(key, r = { hops: [], reqX: [], resX: [] }); return r; };
  const placeOf = where => J(places.of({}, where));
  function finishHead(r, i, res) {
    places.names({ headers: res.headers });
    store.update('requests', r.hops[i], { status: res.status, mime: res.mimeType, resp_headers: J(r.resX[i] ?? res.headers) });
  }
  function extraInfo(p, s, list, column) {
    places.names({ headers: p.headers });
    const r = entry(`${s}:${p.requestId}`), i = r[list].push(p.headers) - 1;
    if (r.hops[i]) store.update('requests', r.hops[i], { [column]: J(p.headers) });
  }
  function frame(p, s, direction) {
    const { opcode, payloadData } = p.response;
    const url = sockets.get(`${s}:${p.requestId}`);
    store.insert('frames', { instance, place: placeOf({ session: s, urls: [url] }), url, direction, opcode, body: store.put(Buffer.from(payloadData, opcode === 1 ? 'utf8' : 'base64')) });
  }
  const ofSocket = (p, s, found) => store.update('requests', live.get(`${s}:${p.requestId}`).hops[0], found);
  const on = {
    'Network.requestWillBeSent': (p, s) => {
      const key = `${s}:${p.requestId}`, r = entry(key), q = p.request;
      if (p.redirectResponse) finishHead(r, r.hops.length - 1, p.redirectResponse);
      places.names({ headers: q.headers, initiator: p.initiator });
      const place = placeOf({ frame: p.frameId, session: s, urls: [q.url, p.documentURL] });
      const id = store.insert('requests', { instance, place, target: targetOf(s), url: q.url + (q.urlFragment ?? ''), method: q.method, type: p.type, req_headers: J(r.reqX[r.hops.length] ?? q.headers), initiator: J(p.initiator) });
      r.hops.push(id); asked.set(p.requestId, key);
      // The browser's own question before a cross-site request. Its answer is only headers.
      r.headersOnly = p.initiator.type === 'preflight' || q.method === 'HEAD';
      // Worker blob: loads never report completion on the page session; their source is saved as a script instead.
      if (/^https?:/.test(q.url)) inflight.add(key);
      if (q.hasPostData) {
        const parts = q.postDataEntries;
        if (parts?.length && parts.every(e => e.bytes)) store.update('requests', id, { req_body: store.put(Buffer.concat(parts.map(e => Buffer.from(e.bytes, 'base64')))) });
        else track('request-body', cdp.send('Network.getRequestPostData', { requestId: p.requestId }, s)
          .then(x => store.update('requests', id, { req_body: store.put(Buffer.from(x.postData, x.base64Encoded ? 'base64' : 'utf8')) })));
      }
    },
    // ExtraInfo carries the real wire headers (cookies included) and may arrive before or after the main event.
    'Network.requestWillBeSentExtraInfo': (p, s) => extraInfo(p, s, 'reqX', 'req_headers'),
    'Network.responseReceivedExtraInfo': (p, s) => extraInfo(p, s, 'resX', 'resp_headers'),
    'Network.responseReceived': (p, s) => { const r = live.get(keyOf(s, p.requestId)); if (r?.hops.length) finishHead(r, r.hops.length - 1, p.response); },
    'Network.loadingFinished': (p, s) => {
      const key = keyOf(s, p.requestId), r = live.get(key), id = r?.hops.at(-1);
      inflight.delete(key);
      const body = known(p.requestId);
      if (id && body && !r.headersOnly) store.update('requests', id, { resp_body: body });
      else if (id && !r.headersOnly && !recorded(p.requestId)) track('response-body', cdp.send('Network.getResponseBody', { requestId: p.requestId }, s)
        .then(b => store.update('requests', id, { resp_body: store.put(Buffer.from(b.body, b.base64Encoded ? 'base64' : 'utf8')) }),
          e => { lost(p.requestId, e.message); throw new Error(`request ${id}: ${e.message}`); }));
    },
    'Network.loadingFailed': (p, s) => {
      const key = keyOf(s, p.requestId), id = live.get(key)?.hops.at(-1);
      inflight.delete(key);
      if (id) store.update('requests', id, { error: p.blockedReason ?? p.errorText });
    },
    // As one request, which is how the recording of the engine has it too.
    'Network.webSocketCreated': (p, s) => {
      sockets.set(`${s}:${p.requestId}`, p.url);
      const row = { instance, target: targetOf(s), url: p.url, method: 'WebSocket', type: 'WebSocket' };
      entry(`${s}:${p.requestId}`).hops.push(store.insert('requests', { ...row, initiator: J(p.initiator ?? { type: 'other' }) }));
    },
    'Network.webSocketWillSendHandshakeRequest': (p, s) => ofSocket(p, s, { req_headers: J(p.request.headers) }),
    'Network.webSocketHandshakeResponseReceived': (p, s) => ofSocket(p, s, { status: p.response.status, resp_headers: J(p.response.headers) }),
    'Network.webSocketFrameError': (p, s) => ofSocket(p, s, { error: p.errorMessage }),
    'Network.webSocketFrameSent': (p, s) => frame(p, s, 'sent'),
    'Network.webSocketFrameReceived': (p, s) => frame(p, s, 'received'),
  };
  return { on, idOf: (s, requestId) => live.get(`${s}:${requestId}`)?.hops.at(-1) };
}
