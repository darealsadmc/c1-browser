// Keeps our engine code and the Brave tree in step. The project is the master for our own files; edits to files that
// belong to Brave or Chromium are kept as patches.
//   node scripts/engine.js copy    our files -> Brave tree (only what changed, so little is rebuilt)
//   node scripts/engine.js save    edits to Brave's and Chromium's files -> engine/patches
//   node scripts/engine.js check   says whether both sides agree
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { copyInterface } from './interface.js';

const here = path.join(import.meta.dirname, '../engine'),
  src = path.join(process.env.C1_SRC ?? 'C:\\src\\c1', 'src'),
  brave = path.join(src, 'brave');
const SHARED = [
  'access_trace.h',
  'answer_tape.h',
  'answers.h',
  'api_calls.h',
  'causes.h',
  'console_calls.h',
  'cookie_recorder.h',
  'kept_sessions.h',
  'made_scripts.h',
  'record_format.h',
  'record_sites.h',
  'socket_tape.h',
  'tapes.h',
  'telemetry_ring.h',
  'turn_tape.h',
  'turns.h',
  'wasm_calls.h',
];
const HOOK_TEST = ['run.cc', 'host_inputs.h', 'page_functions.h']; // Of the test program for the V8 hook, not of the browser
// Files of Chromium's that we change. Brave changes many others itself, so ours are named rather than guessed.
const CHROMIUM = [
    'content/browser/webui/url_data_manager_backend.cc',
    'third_party/blink/renderer/modules/plugins/dom_plugin_array.cc',
    'third_party/blink/renderer/modules/plugins/dom_plugin.cc',
    'third_party/blink/renderer/modules/plugins/dom_mime_type_array.cc',
    'third_party/blink/renderer/core/workers/worker_thread.cc',
    'chrome/browser/ui/actions/chrome_action_id.h',
    'chrome/app/chrome_dll.rc',
    'chrome/app/chrome_version.rc.version',
    'chrome/renderer/loadtimes_bindings.cc',
    'sandbox/policy/win/sandbox_win.cc',
    'chrome/browser/ui/side_panel/side_panel_entry_id.h',
    'third_party/blink/renderer/core/loader/cookie_jar.cc',
    'third_party/blink/renderer/modules/cookie_store/cookie_store.cc',
    'third_party/blink/renderer/modules/crypto/subtle_crypto.cc',
    'third_party/blink/renderer/bindings/core/v8/v8_initializer.cc',
    'third_party/blink/renderer/bindings/core/v8/local_window_proxy.cc',
    ...[
      'v8_script_runner.cc',
      'js_based_event_listener.cc',
      'callback_invoke_helper.cc',
      'script_promise_resolver.cc',
    ].map((n) => `third_party/blink/renderer/bindings/core/v8/${n}`),
    'third_party/blink/renderer/bindings/core/v8/rejected_promises.cc',
    'third_party/blink/renderer/core/execution_context/execution_context.cc',
    'third_party/blink/renderer/core/frame/pausable_script_executor.cc',
    'third_party/blink/renderer/core/frame/web_local_frame_impl.cc',
    'third_party/blink/renderer/core/loader/image_loader.cc',
    'third_party/blink/renderer/core/loader/resource_load_observer_for_frame.cc',
    'third_party/blink/renderer/core/loader/resource_load_observer_for_worker.cc',
    'third_party/blink/renderer/modules/websockets/websocket_channel_impl.cc',
    'third_party/blink/renderer/core/workers/dedicated_worker.cc',
    'third_party/blink/renderer/core/workers/dedicated_worker_global_scope.cc',
    'third_party/blink/renderer/core/workers/worker_global_scope.cc',
    'third_party/blink/renderer/core/workers/dedicated_worker_messaging_proxy.cc',
    'third_party/blink/renderer/core/messaging/message_port.cc',
    'third_party/blink/renderer/core/frame/dom_window.cc',
    'third_party/blink/renderer/core/frame/local_dom_window.cc',
    'third_party/blink/renderer/core/frame/remote_dom_window.cc',
    'third_party/blink/renderer/core/frame/local_frame.cc',
    'third_party/blink/renderer/core/frame/remote_dom_window.h',
    ...['resource_load_observer.h', 'resource_loader.h', 'resource_loader.cc'].map(
      (n) => `third_party/blink/renderer/platform/loader/fetch/${n}`,
    ),
    'third_party/blink/renderer/core/loader/resource_load_observer_for_frame.h',
    'third_party/blink/renderer/core/loader/resource_load_observer_for_worker.h',
    ...[
      'loader/document_loader.cc',
      'probe/async_task_context.cc',
      'probe/core_probes.cc',
      'scheduler/dom_timer.cc',
      'loader/frame_loader.cc',
      'frame/remote_frame.cc',
      'loader/form_submission.h',
      'loader/form_submission.cc',
      'css/css_image_value.h',
      'css/css_image_value.cc',
      'css/css_font_face_src_value.h',
      'css/remote_font_face_source.h',
      'css/remote_font_face_source.cc',
      'css/font_face.cc',
      'loader/modulescript/module_tree_linker.cc',
      'dom/frame_request_callback_collection.cc',
      'dom/events/event_queue.cc',
      'html/parser/html_document_parser.h',
      'html/parser/html_document_parser.cc',
      'script/script_runner.cc',
      'script/html_parser_script_runner.h',
      'script/html_parser_script_runner.cc',
      'animation/animation_timeline.cc',
      'css/css_computed_style_declaration.cc',
      'svg/animation/smil_time_container.cc',
      'css/css_style_declaration.cc',
      'css/invalidation/pending_invalidations.cc',
      'css/resolver/element_style_resources.cc',
      'css/style_engine.cc',
      'dom/container_node.cc',
      'dom/document.cc',
      'dom/node.cc',
      'timing/performance.cc',
    ].map((n) => `third_party/blink/renderer/core/${n}`),
    'third_party/blink/renderer/modules/eventsource/event_source.h',
    'third_party/blink/renderer/modules/eventsource/event_source.cc',
    'content/browser/renderer_host/cookie_utils.cc',
    'services/network/restricted_cookie_manager.cc',
    'services/network/url_loader.cc',
    'services/network/websocket.h',
    'services/network/websocket.cc',
    'services/network/websocket_factory.cc',
    'net/base/upload_data_stream.cc',
    'services/network/BUILD.gn',
    ...['BUILD.gn', 'dom_websocket.cc', 'dom_websocket.h', 'websocket_channel_client.h', 'websocket_stream.cc'].map(
      (n) => `third_party/blink/renderer/modules/websockets/${n}`,
    ),
    'storage/browser/blob/blob_url_store_impl.h',
    'storage/browser/blob/blob_url_store_impl.cc',
    'third_party/blink/public/mojom/blob/blob_url_store.mojom',
    'third_party/blink/renderer/core/fileapi/public_url_manager.cc',
    'third_party/blink/renderer/core/fetch/body_stream_buffer.h',
    'third_party/blink/renderer/core/fetch/body_stream_buffer.cc',
    'third_party/blink/renderer/platform/heap/self_keep_alive_creation_key.h',
    'third_party/blink/renderer/modules/storage/storage_area.cc',
    'services/network/network_context.cc',
    'services/network/web_transport.h',
    'services/network/web_transport.cc',
    'third_party/blink/renderer/modules/webtransport/web_transport.cc',
    ...['rtc_data_channel.h', 'rtc_data_channel.cc', 'rtc_peer_connection.h', 'rtc_peer_connection.cc'].map(
      (n) => `third_party/blink/renderer/modules/peerconnection/${n}`,
    ),
    'third_party/blink/renderer/core/loader/frame_fetch_context.cc',
    'third_party/blink/renderer/core/loader/worker_fetch_context.cc',
    'third_party/blink/common/messaging/cloneable_message.cc',
    ...[
      'broadcastchannel/broadcast_channel.cc',
      'broadcastchannel/broadcast_channel.h',
      ...['', '_client', '_global_scope', '_container'].map((n) => `service_worker/service_worker${n}.cc`),
    ].map((n) => `third_party/blink/renderer/modules/${n}`),
  ],
  PERFETTO = ['src/tracing/internal/tracing_muxer_impl.cc'];
const V8 = [
  'src/builtins/builtins-console.cc',
  'src/compiler/js-call-reducer.cc',
  'src/debug/debug-stack-trace-iterator.cc',
  'src/builtins/builtins-json.cc',
  'src/builtins/accessors.cc',
  'src/builtins/builtins-date-gen.cc',
  'src/builtins/builtins-date.cc',
  'src/builtins/builtins-intl.cc',
  'src/debug/debug.cc',
  'src/numbers/math-random.cc',
  'src/objects/js-objects.cc',
  'src/runtime/runtime-date.cc',
  'src/parsing/pending-compilation-error-handler.cc',
  'src/api/api.cc',
  'src/api/api-arguments-inl.h',
  'src/builtins/js-to-wasm.tq',
  'src/builtins/wasm-to-js.tq',
  'src/runtime/runtime-wasm.cc',
  'src/runtime/runtime-test-wasm.cc',
  'src/heap/factory.cc',
  'src/execution/isolate.cc',
  'src/wasm/wasm-objects.cc',
  'src/wasm/wasm-import-wrapper-cache.cc',
  'src/wasm/module-instantiate.cc',
];

const tree = (dir, to) =>
  fs
    .readdirSync(path.join(here, dir), { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => {
      const from = path.join(e.parentPath, e.name);
      return [from, path.join(to, path.relative(path.join(here, dir), from))];
    });
const ours = tree('brave', brave)
  .concat(tree('v8-src', path.join(src, 'v8')))
  .concat([[path.join(here, '../launcher/c1.ico'), path.join(brave, 'app/theme/brave/win/c1.ico')]])
  .concat(SHARED.map((n) => [path.join(here, n), path.join(brave, 'components/c1', n)]))
  .concat(
    tree('v8', path.join(brave, 'components/c1/v8')).filter(([from]) => !HOOK_TEST.includes(path.basename(from))),
  );
const same = (a, b) => fs.existsSync(b) && fs.readFileSync(a).equals(fs.readFileSync(b));
const git = (cwd, ...args) =>
  execFileSync('git', ['-C', cwd, '-c', 'core.autocrlf=false', ...args], { encoding: 'utf8', maxBuffer: 1 << 28 });
const patches = () => ({
  'brave.patch': git(brave, 'diff', '--no-color'),
  'chromium.patch': git(src, 'diff', '--no-color', '--', ...CHROMIUM),
  'v8.patch': git(path.join(src, 'v8'), 'diff', '--no-color', '--', ...V8),
  'perfetto.patch': git(path.join(src, 'third_party/perfetto'), 'diff', '--no-color', '--', ...PERFETTO),
});

// One line of V8's build file that a release build needs. Brave changes other lines of that file,
// so `save` leaves this patch alone.
const RELEASE = path.join(here, 'patches/v8-release.patch');
function hasReleaseLine() {
  try {
    execFileSync(
      'git',
      ['-C', path.join(src, 'v8'), '-c', 'core.autocrlf=false', 'apply', '--reverse', '--check', RELEASE],
      { stdio: 'ignore' },
    );
    return true;
  } catch {
    return false;
  }
}

const what = process.argv[2];
if (what === 'copy') {
  const changed = ours.filter(([a, b]) => !same(a, b));
  // A copy keeps the time of the original on Windows. The build would skip it when that is older than what it built
  // last.
  const now = new Date();
  for (const [a, b] of changed) {
    fs.mkdirSync(path.dirname(b), { recursive: true });
    fs.copyFileSync(a, b);
    fs.utimesSync(b, now, now);
  }
  console.log(
    changed.length ? changed.map(([, b]) => `copied ${path.relative(src, b)}`).join('\n') : 'nothing to copy',
  );
  copyInterface(path.join(src, 'out/Component'));
} else if (what === 'save') {
  fs.mkdirSync(path.join(here, 'patches'), { recursive: true });
  for (const [name, text] of Object.entries(patches())) {
    fs.writeFileSync(path.join(here, 'patches', name), text);
    console.log(`${name}: ${text.split('\n').filter((l) => /^[+-](?![+-])/.test(l)).length} changed lines`);
  }
} else if (what === 'check') {
  const off = ours.filter(([a, b]) => !same(a, b)).map(([a]) => path.relative(here, a));
  for (const [name, text] of Object.entries(patches())) {
    const f = path.join(here, 'patches', name);
    if (!fs.existsSync(f) || fs.readFileSync(f, 'utf8') !== text) off.push(`patches/${name}`);
  }
  if (!hasReleaseLine()) off.push('patches/v8-release.patch, which is not in the tree');
  console.log(off.length ? `out of step: ${off.join(', ')}` : 'in step');
  process.exitCode = off.length ? 1 : 0;
} else throw new Error('usage: engine.js copy | save | check');
