// Begins the conversation with the chat, once every view is there.
import { ask, dress, say } from './chat.js';

new ResizeObserver(() =>
  say({
    method: 'ui/notifications/size-changed',
    params: { width: innerWidth, height: Math.ceil(document.body.getBoundingClientRect().height) },
  }),
).observe(document.body);
const ME = { name: 'c1-browser', version: '0.1.0' };
// The extension's text calls this clientInfo, its own library appInfo.
ask('ui/initialize', {
  protocolVersion: '2026-01-26',
  appInfo: ME,
  clientInfo: ME,
  appCapabilities: { availableDisplayModes: ['inline'] },
}).then(({ hostContext }) => {
  dress(hostContext);
  say({ method: 'ui/notifications/initialized' });
});
