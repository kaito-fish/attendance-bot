import { CONFIG } from './config.js';
import { dispatchNotifications } from './notify.js';
import { handleInteraction } from './interactions.js';

export default {
  // POST /interactions: Discordのボタン操作(欠席記録)を受け付ける Interactions Endpoint
  // それ以外は404(wrangler dev --test-scheduled でscheduledをローカル発火させるためにもfetchが必要)
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (request.method === 'POST' && pathname === '/interactions') {
      return handleInteraction(request, env);
    }
    return new Response('Not Found', { status: 404 });
  },
  async scheduled(event, env, ctx) {
    ctx.waitUntil(dispatchNotifications(CONFIG, env, new Date(event.scheduledTime)));
  },
};
