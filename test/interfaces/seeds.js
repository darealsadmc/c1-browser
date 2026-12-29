// Objects of interfaces that nothing else leads to: an answer of a finished shader, a key, a channel, an entry of an
// observer. Runs in the page or worker of the test. Each of these gives one object, a list, or a promise of them; what
// is not there in this place, such as the DOM in a worker, only throws and is left out.
'use strict';

self.interfaceSeeds = function interfaceSeeds(keep, fresh) {
  const canvas = () => (self.document ? document.createElement('canvas') : new OffscreenCanvas(8, 8));
  const body = () => document.body;
  const once = (target, event, act) =>
    new Promise((ok) => {
      target.addEventListener(event, (e) => ok([e, target]), { once: true });
      act?.();
    });

  function webgl(kind) {
    const gl = canvas().getContext(kind);
    const program = gl.createProgram();
    const shader = (type, code) => {
      const made = gl.createShader(type);
      gl.shaderSource(made, code);
      gl.compileShader(made);
      gl.attachShader(program, made);
      return made;
    };
    const vertex = shader(gl.VERTEX_SHADER, 'attribute vec4 a; uniform vec4 u; void main() { gl_Position = a + u; }');
    shader(gl.FRAGMENT_SHADER, 'void main() { gl_FragColor = vec4(1.0); }');
    gl.linkProgram(program);
    gl.useProgram(program);
    const own = [vertex, program, gl.getUniformLocation(program, 'u'), gl.getActiveUniform(program, 0)];
    const precision = gl.getShaderPrecisionFormat(gl.VERTEX_SHADER, gl.HIGH_FLOAT);
    const made = [gl.createBuffer(), gl.createTexture(), gl.createFramebuffer(), gl.createRenderbuffer()];
    if (kind === 'webgl') return [...own, precision, ...made];
    const newer = [gl.createQuery(), gl.createSampler(), gl.createTransformFeedback(), gl.createVertexArray()];
    return [...own, precision, ...made, ...newer, gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)];
  }

  async function webgpu() {
    const adapter = await navigator.gpu.requestAdapter();
    const device = await adapter.requestDevice();
    const code = '@compute @workgroup_size(1) fn main() {}';
    const module = device.createShaderModule({ code });
    const layout = device.createBindGroupLayout({ entries: [] });
    const texture = device.createTexture({ size: [4, 4], format: 'rgba8unorm', usage: 16 });
    const encoder = device.createCommandEncoder();
    const view = texture.createView();
    const bundle = () => device.createRenderBundleEncoder({ colorFormats: ['rgba8unorm'] });
    [adapter, device, module, layout, texture, encoder, view, bundle(), bundle().finish()].forEach(keep);
    keep(device.createBuffer({ size: 16, usage: 8 }));
    keep(device.createSampler());
    keep(device.createQuerySet({ type: 'occlusion', count: 1 }));
    keep(device.createPipelineLayout({ bindGroupLayouts: [layout] }));
    keep(device.createBindGroup({ layout, entries: [] }));
    keep(device.createComputePipeline({ layout: 'auto', compute: { module } }));
    keep(encoder.beginRenderPass({ colorAttachments: [{ view, loadOp: 'clear', storeOp: 'store' }] }));
    keep(device.createCommandEncoder().beginComputePass());
    keep(await module.getCompilationInfo());
  }

  function rtc() {
    const peer = new RTCPeerConnection();
    const channel = peer.createDataChannel('c1');
    const { sender, receiver } = peer.addTransceiver('audio');
    const settled = peer.setLocalDescription().then(() => [peer.sctp, peer.sctp?.transport, sender.transport]);
    keep(peer);
    [channel, sender, receiver, sender.dtmf, receiver.track, ...peer.getTransceivers()].forEach(keep);
    keep(new RTCDataChannelEvent('datachannel', { channel }));
    keep(new RTCTrackEvent('track', { receiver, track: receiver.track, transceiver: peer.getTransceivers()[0] }));
    return settled;
  }

  function audio() {
    const context = new OfflineAudioContext(1, 128, 44100);
    const buffer = context.createBuffer(1, 128, 44100);
    [context, buffer, context.createIIRFilter([1], [1])].forEach(keep);
    keep(new OfflineAudioCompletionEvent('complete', { renderedBuffer: buffer }));
    return context.startRendering();
  }

  function readerOfBytes() {
    let request;
    const stream = new ReadableStream({
      type: 'bytes',
      pull(controller) {
        keep(controller);
        request = controller.byobRequest;
        keep(request);
        controller.enqueue(new Uint8Array(1));
      },
    });
    const reader = stream.getReader({ mode: 'byob' });
    keep(reader);
    return reader.read(new Uint8Array(4));
  }

  function elements() {
    const name = `c1-${Math.random().toString(36).slice(2)}`;
    customElements.define(name, class extends HTMLElement {});
    const own = document.createElement(name);
    const inside = own.attachInternals();
    const form = document.createElement('form');
    form.innerHTML = '<input type=radio name=r><input type=radio name=r>';
    const subject = body().appendChild(document.createElement('div'));
    const { firstChild } = Object.assign(subject, { textContent: 'text' });
    const at = { startContainer: firstChild, startOffset: 0, endContainer: firstChild, endOffset: 1 };
    subject.style.cssText = 'transition: opacity 1s; animation: c1 1s';
    [inside, inside.states, form.elements.r, subject.attachShadow({ mode: 'open' }), new StaticRange(at)].forEach(keep);
    keep(new Touch({ identifier: 1, target: subject }));
    keep(new ViewTimeline({ subject }));
    void getComputedStyle(subject).opacity; // So that the change below is one
    subject.style.opacity = 0.5;
    subject.getAnimations().forEach(keep);
    const track = document.createElement('video').addTextTrack('captions');
    track.mode = 'showing';
    track.addCue(new VTTCue(0, 1, 'c1'));
    return [track, track.cues, track.cues[0], document.caretPositionFromPoint(5, 5), document.all];
  }

  function observed() {
    const target = body().appendChild(document.createElement('div'));
    const seen = (Observer, options) =>
      new Promise((ok) => {
        const observer = new Observer((list) => ok([...list, list[0]?.contentBoxSize?.[0]]));
        observer.observe(target, options);
      });
    const all = [
      seen(MutationObserver, { attributes: true }),
      seen(IntersectionObserver),
      seen(ResizeObserver),
      new Promise((ok) => {
        requestIdleCallback(ok);
      }),
    ];
    target.title = 'c1';
    return all;
  }

  function measured() {
    performance.mark('c1');
    const told = new Promise((ok) => {
      const observer = new PerformanceObserver((list) => {
        keep(list);
        ok([...list.getEntries()]);
      });
      for (const type of PerformanceObserver.supportedEntryTypes) observer.observe({ type, buffered: true });
    });
    const entries = performance.getEntries();
    entries.forEach(keep);
    return [entries.find((e) => e.serverTiming?.length)?.serverTiming[0], told];
  }

  function streams() {
    const controllers = [];
    const start = (controller) => controllers.push(controller);
    keep(new ReadableStream({ start }));
    keep(new WritableStream({ start }));
    keep(new TransformStream({ start }));
    const limit = { highWaterMark: 1 };
    const packers = [new CompressionStream('gzip'), new DecompressionStream('gzip')];
    return [...controllers, ...packers, new ByteLengthQueuingStrategy(limit), new CountQueuingStrategy(limit)];
  }

  function media() {
    const picture = canvas();
    picture.getContext('2d');
    const frame = new VideoFrame(picture, { timestamp: 0 });
    const data = new Uint8Array(8);
    const sound = { format: 'u8', sampleRate: 8000, numberOfFrames: 8, numberOfChannels: 1, timestamp: 0, data };
    const chunk = { type: 'key', timestamp: 0, data };
    const to = { output() {}, error() {} };
    const coders = [new VideoDecoder(to), new VideoEncoder(to), new AudioDecoder(to), new AudioEncoder(to)];
    return [frame, new AudioData(sound), new EncodedVideoChunk(chunk), new EncodedAudioChunk(chunk), ...coders];
  }

  function tracks() {
    const picture = canvas();
    picture.getContext('2d');
    const stream = picture.captureStream();
    const [track] = stream.getTracks();
    const sound = new AudioContext();
    const heard = sound.createMediaStreamDestination().stream;
    [stream, track, heard.getTracks()[0], sound.createMediaStreamSource(heard)].forEach(keep);
    keep(new MediaStreamTrackEvent('addtrack', { track }));
    return [track.stats, new MediaStreamTrackProcessor({ track }), new MediaStreamTrackGenerator({ kind: 'video' })];
  }

  const px = new CSSUnitValue(1, 'px');
  const turn = new CSSUnitValue(1, 'deg');
  const typedStyle = [
    () => new CSSTranslate(px, px),
    () => new CSSScale(1, 1),
    () => new CSSRotate(turn),
    () => new CSSSkew(turn, turn),
    () => new CSSSkewX(turn),
    () => new CSSSkewY(turn),
    () => new CSSPerspective(px),
    () => new CSSTransformValue([new CSSScale(1, 1)]),
    () => new CSSPositionValue(px, px),
    () => new CSSMathMin(px),
    () => new CSSMathMax(px),
    () => new CSSMathProduct(px, 2),
    () => new CSSMathClamp(px, px, px),
    () => new CSSVariableReferenceValue('--c1'),
  ];

  async function files() {
    const folder = await navigator.storage.getDirectory();
    const file = await folder.getFileHandle(`c1 ${Math.random()}`, { create: true });
    keep(file);
    keep(await (self.document ? file.createWritable() : file.createSyncAccessHandle()));
  }

  async function picture() {
    const drawn = canvas();
    drawn.getContext('2d');
    const type = 'image/png';
    const blob = await (drawn.convertToBlob?.() ?? new Promise((ok) => drawn.toBlob(ok, type)));
    const decoder = new ImageDecoder({ type, data: await blob.arrayBuffer() });
    keep(decoder);
    await decoder.tracks.ready;
    return [decoder.tracks, decoder.tracks[0]];
  }

  function moves() {
    navigation.addEventListener('navigate', (e) => [e, e.destination].forEach(keep), { once: true });
    const changed = once(navigation, 'currententrychange');
    history.pushState(null, '', '#c1');
    return changed;
  }

  function films() {
    const source = new MediaSource();
    const video = document.createElement('video');
    const opened = once(source, 'sourceopen', () => (video.src = URL.createObjectURL(source)));
    return opened.then(() => source.addSourceBuffer('video/webm; codecs="vp8"'));
  }

  async function worklet() {
    const context = new OfflineAudioContext(1, 128, 44100);
    const code = 'registerProcessor("c1", class extends AudioWorkletProcessor { process() { return false; } });';
    await context.audioWorklet.addModule(URL.createObjectURL(new Blob([code], { type: 'text/javascript' })));
    const node = new AudioWorkletNode(context, 'c1');
    return [node, node.parameters];
  }

  // A transaction ends with the task that began it, so whoever uses it needs a new one.
  const database = () =>
    new Promise((ok) => {
      const request = indexedDB.open(`c1 ${Math.random()}`, 1);
      request.onupgradeneeded = () => {
        const store = request.result.createObjectStore('c1', { keyPath: 'id' });
        [request, request.result, store, store.createIndex('by', 'id'), request.transaction].forEach(keep);
        store.put({ id: 'one' });
        store.put({ id: 'two' });
      };
      request.onsuccess = () => {
        const begin = () => request.result.transaction('c1', 'readwrite');
        const store = () => begin().objectStore('c1');
        fresh.set('IDBTransaction', begin);
        fresh.set('IDBObjectStore', store);
        fresh.set('IDBIndex', () => store().index('by'));
        store().openCursor().onsuccess = ({ target: { result: cursor } }) => {
          if (!cursor) return;
          ok(cursor);
          if (cursor.key === 'one') {
            cursor.update({ id: 'one' });
            cursor.continue();
          } else cursor.delete();
        };
      };
    });
  fresh.set('XMLHttpRequest', () => {
    const request = new XMLHttpRequest();
    request.open('GET', '/c1.json');
    return request;
  });

  const key = { name: 'AES-GCM', length: 128 };
  const reason = { promise: Promise.resolve(), reason: 1 };
  return [
    () => webgl('webgl'),
    () => webgl('webgl2'),
    webgpu,
    rtc,
    audio,
    readerOfBytes,
    streams,
    elements,
    observed,
    measured,
    media,
    tracks,
    ...typedStyle,
    films,
    worklet,
    files,
    picture,
    moves,
    database,
    () => crypto.subtle.generateKey(key, true, ['encrypt']),
    () => navigator.permissions.query({ name: 'geolocation' }),
    () => navigator.connection,
    () => navigator.locks.request('c1', (lock) => keep(lock)),
    () => new ImageData(1, 1),
    () => canvas().getContext('2d').createLinearGradient(0, 0, 1, 1),
    () => canvas().getContext('2d').createPattern(canvas(), 'repeat'),
    () => RTCPeerConnection.generateCertificate({ name: 'ECDSA', namedCurve: 'P-256' }),
    () => new RTCIceCandidate({ candidate: '', sdpMid: '0' }),
    () => new RTCError({ errorDetail: 'data-channel-failure' }, 'c1'),
    () => new RTCErrorEvent('error', { error: new RTCError({ errorDetail: 'data-channel-failure' }, 'c1') }),
    () => new RTCPeerConnectionIceErrorEvent('icecandidateerror', { errorCode: 701 }),
    () => new PromiseRejectionEvent('unhandledrejection', reason),
    () => new FormDataEvent('formdata', { formData: new FormData() }),
    () => new BlobEvent('dataavailable', { data: new Blob(['c1']) }),
    () => new TaskPriorityChangeEvent('prioritychange', { previousPriority: 'user-visible' }),
    () => new ClipboardItem({ 'text/plain': 'c1' }),
    () => new SpeechSynthesisEvent('end', { utterance: new SpeechSynthesisUtterance('c1') }),
    () => CSS.highlights,
    () => trustedTypes.createPolicy(`c1${Math.random()}`, { createScriptURL: (x) => x }).createScriptURL('/c1.js'),
    () => {
      const video = document.createElement('video');
      return once(video, 'error', () => (video.src = 'data:video/mp4,c1')).then(() => video.error);
    },
  ];
};
